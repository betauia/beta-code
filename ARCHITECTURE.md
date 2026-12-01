# Server Communication Guide
 
How every piece of Beta-Code talks to every other piece.
 
---
 
## Architecture Overview
 
```
Browser
  │
  │  HTTP (port 4321)
  ▼
Astro Frontend ──────────► PostgreSQL (port 5432)
  │                            ▲
  │  Redis (port 6379)         │
  │  BullMQ job queue          │
  ▼                            │
Runner Worker ─────────────────┘
  │
  │  docker run (no network)
  ▼
Docker Sandbox (cpp-sandbox:latest)
```
 
There are **5 components**: the browser, the Astro frontend (which serves both the UI and the API), PostgreSQL, Redis, and the Runner Worker. The Docker sandbox is spawned on-demand by the worker and has no network access.
 
---
 
## Communication Channels
 
| From | To | Protocol | Purpose |
|------|----|----------|---------|
| Browser | Astro Frontend | HTTP REST | Page loads, API calls |
| Astro Frontend | PostgreSQL | TCP (pg driver) | User data, auth |
| Astro Frontend | Redis | TCP (ioredis) | Submit jobs to queue |
| Runner Worker | Redis | TCP (BullMQ) | Pick up jobs from queue |
| Runner Worker | PostgreSQL | *(none currently)* | Worker doesn't write to DB |
| Runner Worker | Docker | Child process (`docker run`) | Execute sandboxed code |
| Runner Worker | File System | Node.js fs | Read tests, write temp files, read results |
 
---
 
## How a Code Submission Flows
 
This is the most important flow in the system. Follow the numbers:
 
```
 ┌──────────┐   1. POST /api/problems/submit   ┌──────────────┐
 │  Browser  │ ──────────────────────────────► │  Astro API   │
 │           │ ◄────────────────────────────── │              │
 └──────────┘   2. { jobId: "abc123" }         └──────┬───────┘
      │                                                │
      │  5. Poll GET /api/problems/status?jobId=abc123 │ 3. Queue.add("submissions", { code, problemId })
      │     until state != "active"                    │
      │                                                ▼
      │                                         ┌────────────┐
      │                                         │   Redis     │
      │                                         │  (BullMQ)   │
      │                                         └──────┬─────┘
      │                                                │
      │                                                │ 4. Worker picks up job
      │                                                ▼
      │                                         ┌────────────────┐
      │                                         │  Runner Worker  │
      │                                         │                 │
      │                                         │  a. mkdtemp()   │
      │                                         │  b. Write main.cpp + test inputs
      │                                         │  c. docker run cpp-sandbox
      │                                         │  d. Read results.json
      │                                         │  e. Return { verdict, tests }
      │                                         └────────────────┘
      │
      │  6. { state: "completed", result: { verdict, tests } }
      ▼
 User sees pass/fail
```
 
### Step-by-step
 
1. **Browser sends code** - `POST /api/problems/submit` with `{ code, problemId }`
2. **API queues the job** - Uses BullMQ to add a job to the `"submissions"` Redis queue. Returns the `jobId` immediately.
3. **Job sits in Redis** - Waiting for a worker to pick it up.
4. **Worker processes the job**:
   - Creates a temp directory
   - Writes `main.cpp` (the user's code) and test input files
   - Runs `docker run --rm --network=none cpp-sandbox:latest` with the temp dir mounted
   - The sandbox compiles with `g++ -std=c++20`, runs each test with a 2-second timeout
   - Sandbox writes `results.json` to the mounted volume
   - Worker reads `results.json` and returns it as the job result
5. **Browser polls for status** - `GET /api/problems/status?jobId=abc123` in a loop
6. **Result delivered** - Once the job completes, the status endpoint returns the result
 
---
 
## API Endpoints Reference
 
### Authentication
 
| Method | Path | Body | Response | Side Effects |
|--------|------|------|----------|-------------|
| `POST` | `/api/user/signup` | `{ username, password }` | `{ success, user }` | Creates user in PostgreSQL, sets `session_id` cookie |
| `POST` | `/api/user/login` | `{ username, password }` | `{ success, user }` | Validates credentials, sets `session_id` cookie |
| `POST` | `/api/user/logout` | *(none)* | `{ success }` | Destroys session, clears cookie |
| `POST` | `/api/user/change-password` | `{ current, password }` | `{ success }` | Checks the current password, logs out other devices, issues a fresh cookie. Not for the admin account |
| `GET` | `/api/user/me` | *(none)* | `{ user }` or 401 | Reads session cookie |
 
### Problems / Submissions
 
| Method | Path | Body / Query | Response | Notes |
|--------|------|-------------|----------|-------|
| `POST` | `/api/problems/submit` | `{ code, problemId }` | `{ jobId }` | Records the submission in Postgres, then adds the job to the Redis queue. Rate limited, 100 KB max |
| `GET` | `/api/leaderboard` | *(none)* | `{ frozen, over, end, standings }` | Public. Polled by the leaderboard page every 10 s. During the last 15 minutes players get no standings (admins do) |
| `GET` | `/api/completions` | *(none)* | solves for the score graph | Public; empty while frozen |
| `GET` | `/api/problems/status` | `?jobId=<id>` | `{ state, result?, error? }` | Poll until `state` is `"completed"` or `"failed"`. Only the submitter (or an admin) can read a job. On completion the verdict is stored, and **Accepted awards the task** (also done by a Redis queue listener if the browser never polls) |
| `GET` | `/api/problems/data` | `?problemId=<id>` | Binary file download | Returns the problem's data file |
| `POST` | `/api/problems/complete-task` | `{ problemId }` | `{ success }` | Does not award anything itself: returns 403 unless the player has an Accepted submission for the task |
 
### Admin (requires `is_admin = true`)
 
| Method | Path | Body | Response |
|--------|------|------|----------|
| `GET` | `/api/admin/user` | *(none)* | `{ users: [...] }` |
| `POST` | `/api/admin/update-tasks` | `{ userId, problemId, action }` | `{ success }` |
| `POST` | `/api/admin/delete-user` | `{ userId }` | `{ success }` |
| `POST` | `/api/admin/reset-password` | `{ userId, password }` | `{ success }` |
| `GET` | `/api/admin/export` | `?type=leaderboard\|submissions` | CSV download |
| `GET` | `/api/admin/submission` | `?id=<n>` | `{ code, ... }` |
| `GET` | `/api/admin/audit` | *(none)* | audit entries |
 
`action` is either `"add"` or `"remove"`.
 
---
 
## Session / Auth Model
 
Sessions are stored in **Redis** (`sess:<id>` keys that expire after 24 hours).
 
```
Browser                          Astro Server + Redis
   │                                    │
   │  POST /api/user/login              │
   │  { username, password }            │
   │ ──────────────────────────────►    │
   │                                    │  1. Verify password against DB
   │                                    │  2. Generate session ID (crypto.randomBytes)
   │                                    │  3. Store { sessionId → userId } in Redis
   │  Set-Cookie: session_id=<id>       │
   │ ◄────────────────────────────────  │
   │                                    │
   │  GET /api/user/me                  │
   │  Cookie: session_id=<id>           │
   │ ──────────────────────────────►    │
   │                                    │  4. Look up userId from sessionId
   │                                    │  5. Query PostgreSQL for user data
   │  { user: { id, username, ... } }   │
   │ ◄────────────────────────────────  │
```
 
**Important for server work:**
- Sessions expire after **24 hours**
- Sessions survive an Astro restart (Redis runs with AOF persistence and a volume)
- The cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` when `NODE_ENV=production`
- Login is rate limited: 5 failures per IP + username locks it for 15 minutes (counters in Redis)
 
---
 
## Security Layers

- `src/middleware.ts` runs on every request: CSRF check (cross-origin non-GET requests are rejected, see `lib/security.ts`), security headers (CSP, `X-Frame-Options`, HSTS in production), error alerts, and the admin audit log (every non-GET `/api/admin/*` call that succeeds).
- Rate limits (Redis): login lockout (5 failures / 15 min per IP + username, and 20 per username across all IPs), signup 10/hour per IP and 300/hour overall, submit 10/minute per user, and submissions are refused while more than 300 jobs are waiting. Astro trusts `X-Forwarded-For` for the client IP, so in production the app must only be reachable through the reverse proxy (see the Production section of the README).
- Points are awarded only on the server, from the runner's own Accepted verdict (`lib/submissions.ts`). The browser cannot claim a task.
- Sandbox (`runner/sandbox.js`, the single definition used by the worker and by `runner/sandbox-check.js`): no network, 1 CPU, 256 MB with no swap, 64 PIDs, 20 CPU-seconds hard cap, read-only root filesystem, 64 open files, 20 MB max file size, all capabilities dropped, no-new-privileges, no setuid binaries in the image, compile timeout 20 s, 2 s per test, and the container is killed if the whole job exceeds 30 s. `npm run sandbox:check` verifies all of this on a given machine.
- Environment: a production build never reads `.env` (see `astro.config.mjs`), and the runtime environment always wins, so secrets are not baked into the build and containers can be configured freely.

---

## Database Schema
 
Tables in PostgreSQL (`beta_code` database), created by the ordered migrations in `lib/migrate.ts` (applied once, tracked in `schema_migrations`; add a new entry to change the schema, never edit an old one). Tables: `users`, `user_code_saves`, `task_completions`, `settings`, `audit_log`, `submissions`, `tasks`, `tests`. Also `submissions` (every attempt, with verdict) and `tasks` / `tests` (cascade delete). The first start imports the old `frontend/src/data/tasks-store.json` and `tests-store.json` once (those files are no longer read and can be deleted; stale rows from an older version are kept in `tasks_legacy_backup`). Main table:
 
```sql
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  username      VARCHAR(50) UNIQUE NOT NULL,
  password_hash VARCHAR(200) NOT NULL,
  salt          VARCHAR(32) NOT NULL,
  completed_tasks TEXT[] DEFAULT '{}',
  is_admin      BOOLEAN DEFAULT FALSE,
  created_at    TIMESTAMP DEFAULT NOW()
);
```
 
- Passwords are hashed with scrypt (`scrypt$<hex>`) using a random salt and compared in constant time. Old SHA-256 hashes are upgraded on next login
- Competition start/end are stored in the `settings` table (key/value), not a file
- `completed_tasks` is a PostgreSQL text array of problem IDs (e.g. `{"problem1","problem3"}`)
- Admin account is created from `ADMIN_USERNAME` / `ADMIN_PASSWORD` env vars on startup (no default)
 
---
 
## Redis / Job Queue Details
 
**Library:** BullMQ (built on top of Redis)
 
**Queue name:** `"submissions"`
 
**Job payload:**
```json
{
  "code": "// user's C++ code as a string",
  "problemId": "problem1"
}
```
 
**Job result (on success):**
```json
{
  "verdict": "pass",
  "tests": [
    { "input": "5\n3 1 4 1 5", "expected": "1 1 3 4 5", "actual": "1 1 3 4 5", "passed": true },
    { "input": "3\n9 2 7", "expected": "2 7 9", "actual": "2 7 9", "passed": true }
  ]
}
```
 
**Job result (on failure - e.g. compilation error):**
```json
{
  "verdict": "fail",
  "error": "main.cpp:5:1: error: expected ';' after expression"
}
```
 
**Worker concurrency:** Configurable via `CONCURRENCY` env var (default: 5).
 
---
 
## Docker Sandbox
 
The sandbox runs user-submitted C++ code in a locked-down Docker container.
 
**Security constraints:**
| Constraint | Value |
|-----------|-------|
| Network | `--network=none` (no internet) |
| CPU | 1.0 core max |
| Memory | 256 MB max |
| PIDs | 64 max |
| Capabilities | All dropped |
| Privileges | `--security-opt=no-new-privileges` |
 
**How the worker calls it:**
```
docker run --rm \
  --network=none \
  --cpus=1.0 \
  --memory=256m \
  --pids-limit=64 \
  --security-opt=no-new-privileges \
  --cap-drop=ALL \
  -v /tmp/job-xyz:/workspace \
  cpp-sandbox:latest
```
 
**Inside the sandbox (`run.sh`):**
1. Compile: `g++ -std=c++20 -o solution main.cpp`
2. For each test: run `./solution < input.txt` with a 2-second timeout
3. Write `results.json` to `/workspace`
 
---
 
## Environment Variables
 
| Variable | Default | Used By | Purpose |
|----------|---------|---------|---------|
| `DATABASE_URL` | *(none, required)* | Frontend | PostgreSQL connection |
| `POSTGRES_PASSWORD` | `postgres` | docker-compose | Password for a newly created Postgres volume (must match `DATABASE_URL`) |
| `DATABASE_SSL` | *(auto)* | Frontend | `false` for a database on a private network without TLS (compose does this) |
| `COOKIE_SECURE` | `true` in production | Frontend | `false` only for plain-HTTP closed networks |
| `CONCURRENCY` | CPU cores - 1 | Worker | Parallel judge jobs |
| `SANDBOX_USER` | worker's uid:gid | Worker | User inside the sandbox (must own the job folder) |
| `RUNNER_SECRET` | *(none, required)* | Frontend + Worker | Shared secret for `GET /api/tasks/tests`; unset = endpoint refuses everyone |
| `ALERT_WEBHOOK_URL` | *(none)* | Frontend + backup.sh | Optional Slack/Discord webhook for error and backup alerts |
| `BACKUP_COPY_DIR` / `BACKUP_RCLONE_REMOTE` | *(none)* | backup.sh | Optional off-machine backup destinations |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | *(none)* | Frontend | Admin account, created/updated on startup. Unset = admin login disabled |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Frontend + Worker | Redis (job queue + sessions + login lockout) |
| `COMPOSE_PROFILES` | `data,web,judge` | docker-compose.prod.yml | Which roles run on this server (data, web, judge, https). See DEPLOYMENT.md |
| `REDIS_PASSWORD` / `REDIS_JUDGE_PASSWORD` | *(required)* | docker-compose.prod.yml | Redis accounts: the web app (full) and the judge (job queue only) |
| `SIGNUP_LIMIT_PER_IP` / `SIGNUP_LIMIT_TOTAL` | `10` / `300` | Frontend | Signups per hour per IP address / overall |
| `JOBS_BASE` | `./runner/jobs` | Worker | Temp directory for job files |
 
---
 
## File Layout (What's Where)
 
```
frontend/
  src/
    pages/api/         ← All REST endpoints live here
      user/            ← login, signup, logout, me
      problems/        ← submit, status, data, complete-task
      admin/           ← user management
    lib/
      db.ts            ← PostgreSQL connection pool (singleton)
      settings.ts      ← competition start/end (Postgres `settings` table)
      migrate.ts       ← schema migrations
      tasks.ts         ← tasks and tests (Postgres)
      submissions.ts   ← submission records, queue, verdict handling
      csv.ts           ← CSV writer for exports
      leaderboard.ts   ← the ranking rule (points, then earliest to reach them) and the 15-minute freeze
      security.ts      ← CSRF check, headers, rate limiter
      audit.ts / log.ts ← admin audit log, error log + webhook alerts
      session.ts       ← Sessions and shared Redis connection
      users.ts         ← User CRUD operations
 
runner/
  worker.js            ← BullMQ worker process
  sandbox.js           ← The sandbox's Docker flags (shared by the worker and the check)
  sandbox-check.js     ← `npm run sandbox:check`: hostile test programs, verifies containment
 
sandbox/
  Dockerfile           ← Builds the cpp-sandbox image
  run.sh               ← Compile + run script inside container

deploy/                ← init.sh (writes .env.prod), Dockerfiles, Redis/Caddy/backup scripts for docker-compose.prod.yml (roles: data, web, judge, https)
loadtest/              ← Load test (simulated players) with a throwaway database
.github/workflows/     ← CI: type check, build, tests, audit, image scan, sandbox check
DEPLOYMENT.md          ← Guide for whoever runs the server
```
 
---
 
## Things to Know Before Touching the Server
 
1. **No WebSockets** - The frontend polls for submission status. If you want real-time updates, you'd need to add WebSocket support.
2. **Sessions live in Redis** - They survive a web restart (Redis runs with persistence). Redis is also where the job queue and the login lockouts are.
3. **Worker is a separate process** - It runs independently from the Astro frontend. They communicate through Redis (jobs) and one HTTP endpoint (`/api/tasks/tests`, protected by `RUNNER_SECRET`, to fetch the test cases from Postgres).
4. **No authentication on the worker** - The worker trusts whatever is in the Redis queue. The API is responsible for validating input before queuing.
5. **The sandbox has no network** - By design. Don't change this unless you have a very good reason.
6. **Passwords are hashed with scrypt** (per-user salt, constant-time compare). Old SHA-256 hashes are upgraded on the user's next login.
7. **Tasks and test cases are in Postgres** (`tasks`, `tests`), edited from the admin panel. The old JSON files are only read once, on the first start.