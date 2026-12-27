# Krikbuzz Live — Architecture

## 1. System Architecture (Implemented)

Krikbuzz Live uses a decoupled client-server architecture designed around PostgreSQL durability and low-latency native WebSocket broadcasting:

```text
+-----------------------------------+        HTTPS REST + WSS         +----------------------------------------+
|  Frontend SPA (React 19 + Vite)   | <-----------------------------> |  Backend Server (Node.js 22 + Express 5) |
|  - Scoreboard, Scorecard, Tabs    |                                 |  - REST API (/api/*)                   |
|  - AuthContext + localStorage JWT |                                 |  - Native WebSocketServer (/ws)        |
|  - useMatchSocket (replay/backoff)|                                 |  - SimulatorScheduler (2500ms interval)|
+-----------------------------------+                                 |  - CommentaryService (bounded queue)   |
                                                                      +--------------------+-------------------+
                                                                                           |
                                                        +----------------------------------+----------------------------------+
                                                        |                                                                     |
                                                        v                                                                     v
                                       +--------------------------------+                                   +-----------------------------------+
                                       | PostgreSQL (Neon ap-southeast) |                                   | Google Gemini REST API            |
                                       | - Pooled runtime queries       |                                   | - gemini-3.1-flash-lite           |
                                       | - Unpooled SQL migrations      |                                   | - Moderation, Commentary, Q&A     |
                                       +--------------------------------+                                   +-----------------------------------+
```

- **Single HTTP + WS Port**: `server.ts` creates one `node:http` server serving Express routes and handling HTTP `Upgrade` requests on `/ws`. Tests import `createApp()` from `app.ts` without starting simulator timers, commentary workers, or WebSocket listeners.
- **Graceful Shutdown**: On `SIGINT` or `SIGTERM`, `server.ts` stops `simulatorScheduler`, drains active `commentaryService` tasks, closes `wsServer`, closes the HTTP server, and closes the `pg` connection pool cleanly.

---

## 2. Database Design (Implemented Schema)

PostgreSQL migrations live in [backend/migrations/](backend/migrations/) (`001_initial_schema.sql`, `002_seed_demo.sql`, `003_simulator_state_fields.sql`, `004_prediction_cancellation.sql`) and execute transactionally under a PostgreSQL advisory lock (`MIGRATION_ADVISORY_LOCK_ID`) with SHA-256 checksum validation via `src/scripts/migrate.ts` (`db:migrate` / `db:migrate:prod`).

### Core Tables & Relationships
- **`users`**: UUID primary key, normalized unique email, `bcrypt` password hash, server-enforced `role` (`'fan' | 'admin'`, defaulting to `'fan'`).
- **`matches`**: Text primary key (`'demo'`), `current_cycle_id`, and `last_sequence_number` (`INTEGER`, monotonically increasing across all cycles).
- **`match_cycles`**: Per-run cycle history (`UNIQUE (match_id, cycle_number)`), preserving all past balls, predictions, and chat messages when a new cycle begins.
- **`players`**: Per-match squad rosters (`11` players per team for `India` and `Australia` in `demo`), with batting order and role hints.
- **`innings` & `overs`**: Active/completed innings state (`total_runs`, `wickets`, `legal_balls`, `striker_id`, `non_striker_id`, `next_batsman_order`, `is_free_hit`, `target_runs`) and 1-based overs (`status` in `'pending' | 'in_progress' | 'completed'`, `bowler_id`).
- **`balls`**: Delivery ledger enforcing `UNIQUE (match_id, sequence_number)`, `total_runs = bat_runs + extra_runs`, legal delivery invariants (`wide`/`no_ball` -> `is_legal_delivery = FALSE`), wicket invariants (`is_bowler_wicket = FALSE` on `run_out`), score snapshots, `ai_commentary`, and `commentary_status` (`'pending' | 'processing' | 'completed' | 'failed'`), indexed by `idx_balls_pending_commentary`.
- **`predictions`**: Fan over predictions enforcing `UNIQUE (user_id, over_id)`, bucket check (`'0-5' | '6-10' | '11+'`), point check (`0 | 3 | 10`), `status` (`'pending' | 'settled' | 'cancelled'`), and partial leaderboard index `idx_predictions_cycle_user_points`.
- **`chat_messages`**: Moderated persisted messages (`1..500` trimmed chars) indexed by `(match_id, created_at DESC, id DESC)` and `(user_id, created_at DESC)`.
- **`innings_summaries`**: Schema table provisioned for future innings summary features (`pending | processing | completed | failed`).

---

## 3. Simulator Persistence & Transaction Locking (Implemented)

- **Pure Cricket Engine (`src/simulator/`)**: Computes weighted delivery outcomes, strike rotation on odd completed runs and over ends, free hits after no-balls, T20 bowler limits (`max 4` overs, no consecutive overs), wicket replacements, 20-over / 10-wicket innings transitions, target calculation (`firstInningsRuns + 1`), immediate chase completion, and ties/wins.
- **Atomic Ball Transactions (`simulator.repository.ts` & `simulator.service.ts`)**:
  1. `simulateNextBall(matchId)` acquires `FOR UPDATE` locks in strict top-down hierarchy (`matches` -> `match_cycles` -> `innings` -> target `overs`) inside `withTransaction`.
  2. Reconstructs full engine state directly from PostgreSQL (enabling seamless restart recovery without resetting live matches), applies `simulateNextDelivery`, allocates `sequence_number = last_sequence_number + 1`, inserts the `balls` row, updates `overs` / `innings`, pre-creates upcoming pending over rows idempotently (`ON CONFLICT DO UPDATE`), settles completed/partial overs, cancels remaining future predictions on innings end, and starts the next cycle immediately when a match completes.
  3. Commits first, then publishes `ball` (and optional `prediction_settlement`, `leaderboard_update`, `cycle_reset`) events through `ballEventPublisher`. Rollbacks leave zero sequence gaps or partial state.
- **Non-Overlapping Scheduler (`scheduler.ts`)**: Fires immediately on server boot and every `SIMULATOR_INTERVAL_MS` (`2500ms`), skipping overlapping ticks if a prior transaction is still in flight.

---

## 4. WebSocket Replay, Ordering & Deduplication (Implemented)

### Server (`src/websocket/wsServer.ts`)
- Attaches a native `WebSocketServer` (`noServer: true`) on `/ws?matchId=<id>&since=<seq>`.
- Validates `matchId` against PostgreSQL and `since` as a non-negative safe integer (default `0`).
- **Race-Free Replay**: Registers the client in `'buffering'` mode *before* querying PostgreSQL, executes a single MVCC-consistent SQL CTE (`getReplaySnapshot`) returning `highWaterMark = matches.last_sequence_number` and all balls in `(since, highWaterMark]`, streams history in ascending sequence order, drains buffered live events sequentially while deduplicating via `lastDeliveredSeq`, and switches synchronously to `'live'` mode (or triggers `recoverFromLiveGap` if any sequence gap appears).
- **Non-Ball Isolation & Backpressure**: Non-ball live events (`commentary_update`, `prediction_settlement`, `leaderboard_update`, `cycle_reset`, `chat`) are broadcast only to `'live'` subscribers and never modify `lastDeliveredSeq` or replay buffers. Bounded `maxBufferSize` (`1000`) and `maxBufferedBytes` (`1 MB`) plus 30s ping/pong heartbeats prevent slow clients from blocking the simulator or healthy clients.

### Client (`frontend/src/hooks/useMatchSocket.ts` & `useLiveMatch.ts`)
- Loads initial `GET /api/matches/:id` + `GET /api/matches/:id/balls?since=0` with `AbortController` and request-generation checks, then connects WebSocket with `since = max(lastSequenceNumber, maxBallSeq)`.
- Deduplicates incoming balls using both monotonic `lastSeqRef` and a bounded `Set<number>` (`1500` entries), triggers HTTP replay recovery on sequence gaps or reconnects, and reconnects with bounded exponential backoff (`1s`–`15s` + jitter).
- Fans out `MatchLiveEvent` notifications via `subscribeMatchEvents` so simultaneous back-to-back events (`ball`, `prediction_settlement`, `leaderboard_update`, `chat`, `commentary_update`) never overwrite each other in React state.

---

## 5. Prediction Settlement & Leaderboard (Implemented)

- **Locking Race Prevention**: `POST /api/matches/:id/predictions` locks `matches -> match_cycles -> innings -> overs` in the exact same order as `simulateNextBall`, rejecting any over whose status is not `'pending'` or already has deliveries (including wides and no-balls) with HTTP `409`, and enforcing `UNIQUE (user_id, over_id)`.
- **Scoring & Idempotent Settlement**:
  - Actual over runs (including extras) map to `'0-5'`, `'6-10'`, or `'11+'`.
  - Exact bucket: `10` pts; adjacent bucket (`0-5`/`6-10` or `6-10`/`11+`): `3` pts; opposite: `0` pts.
  - Updates `WHERE status = 'pending' AND settled_at IS NULL` inside the simulator's over-completion or innings-completion transaction (covering partially played final overs), and cancels predictions on future unplayed overs when an innings finishes.
- **Leaderboard (`GET /api/matches/:id/leaderboard`)**: Aggregates settled current-cycle predictions ordered deterministically by `totalPoints DESC`, `correctPredictions DESC`, `settledPredictions DESC`, `userId ASC`, excluding private user fields.

---

## 6. AI Grounding, Moderation & Asynchronous Commentary (Implemented)

- **Shared Gemini Client (`gemini.service.ts`)**: Native `fetch` client targeting `generativelanguage.googleapis.com/v1beta` (`x-goog-api-key` header), configurable `AbortController` timeout, Zod schema validation, and secret-safe `GeminiServiceError` classification (`CONFIG_ERROR | TIMEOUT | QUOTA_EXCEEDED | UNAVAILABLE | MALFORMED_RESPONSE`).
- **AI Chat Moderation (`chatModeration.service.ts`)**: Strips `</?untrusted_fan_message>` delimiter escape attempts, classifies `{ allowed, reason }`, rejects abusive/harassing/injection messages with HTTP `422` before database persistence, and fails closed with HTTP `503` on Gemini errors or timeouts (never bypassing moderation). Preserves the `5`-messages/`10`-second sliding-window per-user rate limit.
- **Grounded Match Q&A (`matchQa.service.ts`, `POST /api/matches/:id/ask`)**: Fetches authoritative current-cycle `MatchDetail` from PostgreSQL, deterministically calculates top scorers (with ties), leading wicket-takers, chase `runsNeeded`, `ballsRemaining`, and `requiredRunRate`, wraps facts in `<authoritative_match_facts>` and user input in `<untrusted_question>` (stripping injected tags), refuses unsupported/off-topic questions instead of guessing, rate-limits (`10` req/`60s`), and fails closed (`503`) if Gemini is unavailable.
- **Asynchronous Ball Commentary (`commentary.service.ts`)**: Subscribes to committed `ball` events on a bounded queue (`maxQueueSize = 50`, `concurrency = 2`, `timeoutMs = 8_000`), claims `balls` rows atomically (`pending -> processing`), writes grounded Gemini commentary (`completed`) or clearly labeled deterministic fallback (`[Auto-summary - AI unavailable]`, `commentary_status = 'failed'`), broadcasts `commentary_update`, and recovers interrupted pending/processing rows on server restart.

---

## 7. Authentication & Role Enforcement (Implemented)

- `POST /api/auth/signup` (rate limit `10`/15m per IP) normalizes email, enforces `bcrypt` work factor `12` (`<= 72` UTF-8 bytes), rejects client-supplied roles, and assigns `'fan'` exclusively.
- `POST /api/auth/login` (rate limit `20`/15m per IP) performs constant-cost password verification on unknown emails and returns `HS256` JWTs (`sub = user.id`).
- `requireAuth` validates signature/expiration and reloads the authoritative user and `role` from PostgreSQL on every request (`401` on deleted/missing accounts; `403` on `fan` access to `admin` endpoints). Admins are provisioned locally only via `npm run admin:create`.

---

## 8. Actual Load-Test Verification Results

Verified locally against Neon PostgreSQL (`ap-southeast-1`) using `backend/src/scripts/loadTest.ts` (full details in [docs/load-test-results.md](docs/load-test-results.md)):

| Run | Clients | Live Balls | Received | Missing / Dup / Out-of-Order | Min / Avg / p95 / Max Latency | Reconnect (`10` clients) |
| --- | --- | --- | --- | --- | --- | --- |
| **Phase 4 Baseline** (`seq 54..63`) | `50` | `10` | `500 / 500` | `0 / 0 / 0` | `0 / 2.76 / 6 / 7 ms` | `10/10` resumed (`0` gaps) |
| **Phase 9 Final w/ AI Commentary** (`seq 178..187`) | `50` | `10` | `500 / 500` | `0 / 0 / 0` | `0 / 2.51 / 5 / 6 ms` | `10/10` resumed (`0` gaps) |

---

## 9. Known Limitations (Honest Assessment)

- **Gemini Free-Tier Quota & Latency**: Under sustained `2500ms` delivery bursts plus startup pending-ball recovery (`startupRecoveryLimit = 20`), Gemini free-tier RPM limits or upstream tail latency (`thinking: true` default on `gemini-3.1-flash-lite`) can trigger `429`/timeout errors. Commentary falls back cleanly to `[Auto-summary - AI unavailable]` (`commentary_status = 'failed'`) without slowing ball broadcasts, while chat moderation and `/ask` fail closed with HTTP `503`.
- **Single-Instance Rate Limiting**: Auth, chat (`5`/`10s`), and `/ask` (`10`/`60s`) rate limiters store counters in process memory, and Express `trust proxy` is set to `false` by default (preventing spoofed `X-Forwarded-For` headers, though multi-instance deployments or reverse proxies require verified proxy-hop configuration).
- **Unverified Continuous Cloud Hosting**: Automated backend/frontend builds and local Neon-connected 50-client load tests are verified; long-duration hosted execution on Render Free tier (which sleeps on inactivity) and cloud `wss://` load testing remain to be measured after deployment.

---

## 10. Proposed Scaling Strategy for 100,000 Concurrent Users

> [!IMPORTANT]
> **Proposed Future Architecture — Not Yet Implemented**: The design below describes how Krikbuzz Live would scale beyond the current single-instance implementation to 100,000 concurrent WebSocket users. None of the infrastructure components below (Redis, multiple WS gateway replicas, read replicas, or distributed workers) are present in the current codebase.

1. **Horizontal WebSocket Gateway Fanout (`5–10` Stateless Nodes + Redis Pub/Sub)**:
   - One Node.js process comfortably handles ~10k–25k mostly-idle WebSocket subscribers depending on kernel `ulimit -n` and memory. Supporting `100,000` concurrent sockets requires multiple stateless WebSocket gateway instances behind an L4/L7 load balancer supporting WebSocket upgrades.
   - Replace the in-process `BallEventPublisher` with a **Redis Pub/Sub / Streams** topic per `matchId`: the single authoritative simulator/API writer commits to PostgreSQL and publishes committed `ball`, `commentary_update`, `prediction_settlement`, `leaderboard_update`, and `chat` events once to Redis; every gateway node fans out to its local connected subscribers.
2. **Offloading Replay & Hot Reads from Primary PostgreSQL**:
   - At `100,000` concurrent reconnects (e.g., mobile network drops), `GET /api/matches/:id/balls` and `getReplaySnapshot` would overwhelm a single Postgres primary. Cache recent hot balls (e.g. latest `200` sequences per match) in **Redis Streams/Sorted Sets** and route cold historical replay, match details, leaderboards, and chat history to **PostgreSQL Read Replicas**.
3. **Single-Writer Match Serialization**:
   - Partition simulation and transactional prediction writes by `matchId` (or dedicated match worker ownership / Postgres `FOR UPDATE` primary routing) so write locks stay isolated to the primary DB without cross-match contention.
4. **Distributed Rate Limiting & Proxy Trust**:
   - Replace in-memory `SlidingWindowRateLimiter` maps with atomic **Redis Lua / sliding-window sorted sets** shared across all API replicas, and configure Express `trust proxy` explicitly to the CDN/load balancer's exact hop count.
5. **Decoupled AI Worker Pool & Paid Tier Quotas**:
   - Move `commentaryService` into a separate worker fleet consuming committed ball jobs from **Redis / BullMQ** with paid Gemini API tier quotas (or batch/coalesced fallback on spikes) so zero AI traffic or memory pressure shares the WebSocket event loop.
