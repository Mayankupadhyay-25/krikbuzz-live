# Krikbuzz Live

> **Submission Summary**
> Krikbuzz Live is a full-stack real-time cricket match centre featuring a persistent PostgreSQL-backed T20 simulator, native WebSocket live streaming with race-free sequence replay, and transactional over predictions with live cycle leaderboards.
> Built with React, TypeScript, Tailwind CSS, Express, native `ws`, Neon PostgreSQL, and Google Gemini, it delivers grounded cricket Q&A, AI-moderated fan chat, and asynchronous ball-by-ball commentary without blocking live match ticks.
> Locally verified on Neon and Gemini (`78/78` backend tests, `0`-warning frontend build, and a 50-client WebSocket load test delivering `500/500` balls at `6 ms` maximum post-commit latency with zero missing, duplicate, or out-of-order events).

---

## Key Features

- **Persistent Cricket Simulator & Continuous Lifecycle**: Pure T20 rules engine persisted atomically in PostgreSQL (`matches`, `match_cycles`, `innings`, `overs`, `balls`) with server-restart recovery and automatic cycle rollover under match ID `demo`.
- **Native WebSocket Live Streaming & Ordered Replay**: Subscribes via `/ws?matchId=demo&since=0`, combining single-query MVCC high-water-mark replay, live buffering, automatic gap recovery, heartbeat cleanup, and exponential-backoff client reconnection.
- **Over Predictions & Live Leaderboard**: Transactional `SELECT ... FOR UPDATE` prediction locking before an over's first delivery, automatic over/innings settlement (`10` pts exact, `3` pts adjacent, `0` pts otherwise), unplayed-over cancellation, and deterministic cycle rankings.
- **Authenticated Fan Chat & AI Moderation**: JWT + `bcrypt` fan authentication, strict `5`-messages-per-`10`-seconds sliding-window rate limiting, and fail-closed Gemini moderation rejecting abuse (`422`) and failing safely on AI outages (`503`).
- **Asynchronous AI Ball Commentary & Grounded Cricket Q&A**: Bounded async worker (`commentary_status` persistence + `commentary_update` events + `[Auto-summary - AI unavailable]` deterministic fallback) and deterministic-context `POST /api/matches/:id/ask` Q&A refusing unsupported queries and prompt injection.
- **Mobile-First Match Centre UI**: Dark-navy responsive React dashboard with **Live**, **Scorecard**, **Predictions**, **Chat**, and **AI** tabs.

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 19, TypeScript, Vite 8, Tailwind CSS v4, React Router DOM 7, Lucide React, `oxlint` |
| **Backend** | Node.js 22, Express 5, TypeScript, Zod, Helmet, CORS, `bcrypt`, `jsonwebtoken`, native `ws` |
| **Database** | PostgreSQL (Neon serverless pooled + unpooled connections, `pg`, raw SQL migrations) |
| **AI** | Google Gemini REST API (`gemini-3.1-flash-lite`) |
| **Testing** | Vitest, Supertest, custom 50-client `ws` load test (`src/scripts/loadTest.ts`) |

---

## Local Setup

### Prerequisites
- **Node.js** `>= 22.0.0` (verified with `v22.18.0`) and **npm**
- **PostgreSQL** database (e.g., Neon pooled `DATABASE_URL` and direct `DATABASE_URL_UNPOOLED`)
- **Google Gemini API key** (`GEMINI_API_KEY`) for AI chat moderation, commentary, and Q&A

### 1. Install Dependencies & Configure Environment

#### Windows (PowerShell 5.1)
```powershell
cd backend
npm ci
Copy-Item .env.example .env

cd ..\frontend
npm ci
Copy-Item .env.example .env
```

#### Linux / macOS (Bash)
```bash
cd backend && npm ci && cp .env.example .env
cd ../frontend && npm ci && cp .env.example .env
```

Populate `backend/.env` with your PostgreSQL connection strings, a secure `JWT_SECRET` (e.g. `node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"`), and your `GEMINI_API_KEY`. **Never commit `.env` files or secrets.**

### 2. Environment Variable Reference

#### Backend (`backend/.env` — see [backend/.env.example](backend/.env.example))
| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `PORT` | No | `4000` | HTTP and WebSocket server port |
| `NODE_ENV` | No | `development` | `development`, `test`, or `production` |
| `DATABASE_URL` | Runtime | — | Pooled PostgreSQL connection string (`?sslmode=require`) |
| `DATABASE_URL_UNPOOLED` | Migrations | — | Direct PostgreSQL connection string for `db:migrate` |
| `JWT_SECRET` | Auth | — | Secret key for `HS256` JWT signing |
| `JWT_EXPIRES_IN` | No | `24h` | Access token lifetime |
| `GEMINI_API_KEY` | AI features | — | Google Gemini API key (sent via `x-goog-api-key`) |
| `GEMINI_MODEL` | No | `gemini-3.1-flash-lite` | Gemini model ID |
| `FRONTEND_URL` | No | `http://localhost:5174` | Allowed CORS origin (wildcards rejected) |
| `SIMULATOR_INTERVAL_MS` | No | `2500` | Milliseconds between simulated deliveries (`100..300000`) |

#### Frontend (`frontend/.env` — see [frontend/.env.example](frontend/.env.example))
| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `VITE_API_URL` | Yes | `http://localhost:4000` | Backend REST base URL |
| `VITE_WS_URL` | Yes | `ws://localhost:4000/ws` | Backend native WebSocket URL |

### 3. Database Migrations & Admin Provisioning

```powershell
# From backend/
npm run db:migrate

# Create an admin user interactively (masked password prompt)
npm run admin:create

# Or via temporary local environment variables (PowerShell)
$env:ADMIN_EMAIL="admin@example.com"; $env:ADMIN_NAME="Match Admin"; $env:ADMIN_PASSWORD="StrongPassword123!"; npm run admin:create
```

```bash
# Linux / macOS non-interactive admin creation
ADMIN_EMAIL="admin@example.com" ADMIN_NAME="Match Admin" ADMIN_PASSWORD="StrongPassword123!" npm run admin:create
```

### 4. Run Locally

```bash
# Terminal 1 (backend/)
npm run dev       # or: npm run build && npm start

# Terminal 2 (frontend/)
npm run dev       # starts Vite on http://localhost:5174
```

---

## API Endpoints & WebSocket Protocol

### REST API
| Method | Endpoint | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Health check returning `{"status":"ok"}` |
| `POST` | `/api/auth/signup` | Public | Fan registration (`{ email, password, name }`), HTTP `201` |
| `POST` | `/api/auth/login` | Public | User login (`{ email, password }`), HTTP `200` |
| `GET` | `/api/auth/me` | Bearer | Current authenticated user profile from PostgreSQL |
| `GET` | `/api/matches` | Public | List matches (`demo` included) with live summary |
| `GET` | `/api/matches/:id` | Public | Full match detail, active players, scorecard & recent result |
| `GET` | `/api/matches/:id/balls?since=0` | Public | Ordered ball replay (`sequence_number > since`) across cycles |
| `POST` | `/api/matches/:id/simulate` | Admin | Manually simulate one atomic delivery |
| `POST` | `/api/matches/:id/predictions` | Fan | Submit over prediction (`{ innings, over, bucket }`), locks on ball 1 |
| `GET` | `/api/matches/:id/predictions/me` | Bearer | Current-cycle predictions, open/locked overs & settled points |
| `GET` | `/api/matches/:id/leaderboard` | Public | Current-cycle fan rankings |
| `POST` | `/api/matches/:id/chat` | Fan | Send AI-moderated message (`1..500` chars, `5` msgs/`10s`) |
| `GET` | `/api/matches/:id/chat?limit=50` | Public | Latest persisted match chat messages (chronological) |
| `POST` | `/api/matches/:id/ask` | Public | Grounded Gemini match Q&A (`{ question }` -> `{ answer }`) |

### WebSocket Protocol (`/ws?matchId=<id>&since=<seq>`)
- **Initial handshake**: Public read-only subscription validated against `matchId` and non-negative integer `since` (default `0`). Replays all persisted balls with `seq > since` through a consistent PostgreSQL high-water mark while buffering concurrent live events.
- **Event `type` values**:
  - `ball` — Committed delivery (`seq`, `cycle`, `innings`, `delivery`, `score`, `matchCompleted`, `matchResult`, `timestamp`)
  - `commentary_update` — Asynchronous commentary persistence result (`matchId`, `seq`, `ballId`, `commentary`, `commentaryStatus`, `isFallback`, `timestamp`)
  - `prediction_settlement` — Over settlement / cancelled unplayed-over predictions
  - `leaderboard_update` — Updated cycle leaderboard rankings
  - `cycle_reset` — Automatic rollover to a new match cycle (global `seq` stays monotonic)
  - `chat` — Moderated & persisted fan chat broadcast

---

## Testing & Load Verification

```bash
# Backend checks (from backend/)
npm run typecheck
npm run build
npm test              # 17 test files, 78 tests passing

# Frontend checks (from frontend/)
npm run lint          # 0 warnings, 0 errors
npm run typecheck
npm run build

# 50-client WebSocket load & reconnect test (run against started backend on port 4000)
cd backend
npm run test:load
# Or against a deployed HTTPS backend:
npm run test:load -- --url https://your-backend.onrender.com --matchId demo --clients 50 --deliveries 10 --timeout-ms 120000
```

### Verified Local Neon Load-Test Metrics
- **50 concurrent WebSocket clients × 10 live deliveries (`500/500` received)** with zero missing, duplicate, or out-of-order deliveries.
- **Post-commit broadcast latency**: `max = 6 ms`, `p99 = 6 ms`, `p95 = 5 ms`, `avg = 2.51 ms` (Phase 9 final regression with AI commentary active; Phase 4 baseline: `max = 7 ms`).
- **Reconnect test**: `10/10` disconnected clients recovered all missed deliveries cleanly and resumed live streaming while `40/40` connected clients streamed uninterrupted.
- Full methodology and logs are in [docs/load-test-results.md](docs/load-test-results.md).

---

## Deployment Configuration

- **Backend (Render)**: Configured in [render.yaml](render.yaml) (`rootDir: backend`, build `npm ci && npm run build`, start `npm run db:migrate:prod && npm start`, health check `/api/health`, Node `22.18.0`). Configure `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `JWT_SECRET`, `GEMINI_API_KEY`, and `FRONTEND_URL` (`https://<your-vercel-domain>`) in Render environment settings.
- **Frontend (Vercel)**: Set Root Directory to `frontend`, Build Command `npm run build`, Output Directory `dist`. [frontend/vercel.json](frontend/vercel.json) rewrites all routes to `/index.html` for React Router SPA navigation. Configure `VITE_API_URL=https://<your-render-service>.onrender.com` and `VITE_WS_URL=wss://<your-render-service>.onrender.com/ws`.

### Live Deployment URLs (Placeholders)
- **Frontend (Vercel)**: `https://<your-krikbuzz-live-frontend>.vercel.app` *(pending deployment)*
- **Backend (Render)**: `https://<your-krikbuzz-live-backend>.onrender.com` *(pending deployment)*
