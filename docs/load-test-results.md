# WebSocket Load & Reconnection Test Results

## 1. Local Neon-Connected Test Environment

- **Test Run Timestamp (UTC)**: `2026-12-27T13:17:45.149Z`
- **Host Environment**: Windows (`Node.js v22.18.0`), local compiled backend (`node dist/server.js` on `http://localhost:4000` / `ws://localhost:4000`)
- **Database**: Neon PostgreSQL (`neondb`, Singapore `ap-southeast-1`)
- **Simulator Cadence**: `SIMULATOR_INTERVAL_MS=2500`
- **Load Test Runner**: `backend/src/scripts/loadTest.ts` (`npm run test:load -- --json`)

> [!NOTE]
> These metrics reflect the **local compiled backend connected to Neon PostgreSQL**. Deployed production results should be recorded separately after cloud deployment by running `npm run test:load` against the deployed origin.

## 2. Measurement Methodology

- **Client synchronization**: All 50 WebSocket clients connect simultaneously to `/ws?matchId=demo&since=<baselineSeq>` (where `baselineSeq = 52` from `GET /api/matches/demo`). Once all 50 sockets are open and caught up to any in-flight open-time high-water mark (`seq 53`), the test fixes a fresh contiguous 10-ball live measurement window (`seq 54..63`).
- **Post-commit broadcast latency**: In `simulator.service.ts`, `event.timestamp` is stamped immediately *after* the PostgreSQL transaction commits and right before `ballEventPublisher.publish(committedEvent)` runs. Each WebSocket client records `receivedAtMs = Date.now()` inside `ws.on('message')` and computes `Math.max(0, receivedAtMs - Date.parse(event.timestamp))`. This isolates post-commit server publication-to-client broadcast latency and excludes PostgreSQL `COMMIT` network RTT and historical replay latency.

## 3. Observed Results (50 Concurrent Clients)

### Live Broadcast Window (`seq 54..63`)
- **Concurrent clients**: `50`
- **Measured live deliveries**: `10`
- **Total expected messages**: `500`
- **Total received messages**: `500`
- **Identical sequences across all 50 clients**: `true` (`[54, 55, 56, 57, 58, 59, 60, 61, 62, 63]`)
- **Missing deliveries**: `0`
- **Duplicate deliveries**: `0`
- **Out-of-order deliveries**: `0`

### Post-Commit Broadcast Latency Statistics (`n = 500`)
| Metric | Measured Latency |
| --- | --- |
| Minimum | `0 ms` |
| Average | `2.76 ms` |
| p50 | `2 ms` |
| p95 | `6 ms` |
| p99 | `7 ms` |
| Maximum | `7 ms` |

## 4. Reconnection Stress Test (10 Disconnected / 40 Staying)

- **Disconnected clients**: `10` (closed cleanly after recording each client's `lastReceivedSeq`)
- **Missed deliveries generated while disconnected**: `>= 3` (`reconnectMissedDeliveries = 3`)
- **Reconnected via `/ws?matchId=demo&since=<lastReceivedSeq>`**: `10 / 10`
- **Recovered missing count**: `0`
- **Recovered duplicate count**: `0`
- **Recovered out-of-order count**: `0`
- **Clients that resumed live streaming (`catchupTargetSeq + 1`)**: `10 / 10`
- **Remaining 40 staying clients**:
  - **Uninterrupted**: `true`
  - **Missing**: `0`
  - **Duplicate**: `0`
  - **Out-of-order**: `0`

## 5. Requirement Verification Summary

| Requirement | Result | Evidence |
| --- | --- | --- |
| 50 simultaneous WebSocket clients connect and stay subscribed | **PASS** | `50 / 50` connected (`500 / 500` messages) |
| All clients receive identical consecutive sequences | **PASS** | `identicalAcrossClients = true`, `seq 54..63` |
| Zero missing, duplicate, or out-of-order live deliveries | **PASS** | `missing = 0`, `duplicate = 0`, `outOfOrder = 0` |
| Every live delivery reaches all 50 clients within `1000 ms` | **PASS** | `max = 7 ms` (`p95 = 6 ms`, `p99 = 7 ms`) |
| 10 disconnected clients recover `>= 3` missed deliveries cleanly and resume live | **PASS** | `0` missing/duplicate/out-of-order; `10 / 10` resumed |
| Remaining 40 clients receive uninterrupted live deliveries | **PASS** | `stayingClientsUninterrupted = true` (`0` gaps/dups) |

## 6. Optimization Note from Initial Run

- An initial 50-client run prior to optimization passed delivery integrity (`500/500`, `0` missing/duplicate/out-of-order, `p50: 3 ms`) but failed the `1000 ms` max latency check (`p95: 3544 ms`, `max: 4185 ms`) because 50 simultaneous connections each opened a 4-round-trip `REPEATABLE READ` transaction (`BEGIN`, `SELECT`, `SELECT`, `COMMIT`) across a 10-connection pool (`max: 10`), keeping trailing clients in `buffering` mode past the first live tick.
- Replacing the 4-round-trip replay transaction with a single MVCC-consistent SQL `SELECT` CTE in `match.repository.ts` and increasing `DATABASE_POOL_DEFAULTS.max` to `20` in `database.ts` reduced `max` live delivery latency from `4185 ms` to `7 ms`.

## 7. Phase 9 Final Regression Run (With Asynchronous AI Commentary Enabled)

- **Test Run Timestamp (UTC)**: `2026-12-27T16:39:57.157Z`
- **Host Environment**: Windows (`Node.js v22.18.0`), full compiled backend (`node dist/server.js` on `http://localhost:4000` / `ws://localhost:4000`) with Neon PostgreSQL (`ap-southeast-1`), continuous simulator (`SIMULATOR_INTERVAL_MS=2500`), and asynchronous Gemini AI commentary (`gemini-3.1-flash-lite`) active.
- **Load Test Runner**: `backend/src/scripts/loadTest.ts` (`npm run test:load -- --json`)

### Live Broadcast Window (`seq 178..187`, baseline `176`)
- **Concurrent clients**: `50`
- **Measured live deliveries**: `10`
- **Total expected / received messages**: `500 / 500`
- **Identical sequences across all 50 clients**: `true`
- **Missing / duplicate / out-of-order deliveries**: `0 / 0 / 0`
- **Post-commit broadcast latency (`n = 500`)**:
  - Minimum: `0 ms`
  - Average: `2.51 ms`
  - p50: `2 ms`
  - p95: `5 ms`
  - p99: `6 ms`
  - Maximum: `6 ms` (`allWithinThreshold = true` under `1000 ms`)

### Reconnection Stress Test (10 Disconnected / 40 Staying)
- **Disconnected / staying clients**: `10 / 40` (`missedDeliveriesTarget = 3`)
- **Recovered missing / duplicate / out-of-order**: `0 / 0 / 0`
- **Resumed live streaming**: `10 / 10`
- **Staying clients uninterrupted**: `true` (`0` missing, `0` duplicate, `0` out-of-order)
- **Overall Result**: **PASS** (`passed = true`; async Gemini commentary processing did not block or delay live ball broadcasts; during this continuous burst (`seq 178..187`) alongside startup backlog recovery, Gemini free-tier rate/latency limits triggered the deterministic `[Auto-summary - AI unavailable]` fallback (`commentary_status = 'failed'`), while a direct Gemini API probe confirmed `HTTP 200` availability).

## 8. Future Deployed-Server Verification

- **Status**: Pending deployment (not yet run against a cloud-hosted backend).
- Once deployed, run against the production URL and record the observed remote metrics separately (note that remote measurements include internet/TLS transit plus any NTP clock skew between client and server).

## 9. Reproduction Instructions

1. Build and start the backend (`backend/`):
   ```powershell
   npm run build
   npm start
   ```
2. In a second terminal (`backend/`), run the load test against local or deployed targets:
   ```powershell
   # Local compiled backend
   npm run test:load

   # Custom target / deployed backend
   npm run test:load -- --url https://your-deployed-backend.example --matchId demo --clients 50 --deliveries 10 --timeout-ms 120000
   ```
