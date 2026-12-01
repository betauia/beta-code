#!/bin/sh
# Throwaway load test against this machine's Postgres/Redis containers (docker compose up redis postgres).
#   ./loadtest/run.sh USERS DURATION_SECONDS CONCURRENCY [THINK_SECONDS]
# Example: ./loadtest/run.sh 50 60 4 8
# Uses database "beta_load" and Redis db 2, both removed afterwards. Needs `npm run build:web` done first
# and the sandbox image built (`npm run setup`).
set -e
cd "$(dirname "$0")/.."
USERS=${1:-50}; DURATION=${2:-60}; CONC=${3:-4}; THINK=${4:-8}
PORT=4410

# take the DB password from frontend/.env (never printed)
DBURL=$(grep -m1 '^DATABASE_URL' frontend/.env | cut -d= -f2- | tr -d '"')
LOADURL=$(echo "$DBURL" | sed -E 's#/[^/]+$#/beta_load#')
psql_() { docker compose exec -T postgres psql -U postgres "$@" 2>/dev/null; }

cleanup() {
  [ -n "$WEB" ] && kill "$WEB" 2>/dev/null
  [ -n "$WORKER" ] && kill "$WORKER" 2>/dev/null
  sleep 1
  psql_ -q -c "DROP DATABASE IF EXISTS beta_load WITH (FORCE)" >/dev/null
  docker compose exec -T redis redis-cli -n 2 flushdb >/dev/null 2>&1
  rm -rf runner/jobs/job-* 2>/dev/null
}
trap cleanup EXIT

psql_ -q -c "DROP DATABASE IF EXISTS beta_load WITH (FORCE)" -c "CREATE DATABASE beta_load" >/dev/null
docker compose exec -T redis redis-cli -n 2 flushdb >/dev/null

export NODE_ENV=production COOKIE_SECURE=false HOST=127.0.0.1 PORT=$PORT
export DATABASE_URL="$LOADURL" REDIS_URL=redis://127.0.0.1:6379/2
export ADMIN_USERNAME=loadadmin ADMIN_PASSWORD=loadadmin-pass RUNNER_SECRET=loadtest-secret
(cd frontend && exec node dist/server/entry.mjs > /tmp/load-web.log 2>&1) &
WEB=$!
FRONTEND_URL=http://127.0.0.1:$PORT CONCURRENCY=$CONC node runner/worker.js > /tmp/load-worker.log 2>&1 &
WORKER=$!

for i in $(seq 1 30); do curl -sf "http://127.0.0.1:$PORT/api/health" >/dev/null && break; sleep 1; done
# warm up: first request imports the tasks and runs the migrations
curl -s "http://127.0.0.1:$PORT/api/tasks" -o /dev/null
# SAFETY: refuse to run unless the server really is on the throwaway database (not the real one)
psql_ beta_load -tA -c "SELECT 1 FROM schema_migrations LIMIT 1" | grep -q 1 || { echo "ABORT: the server is not using the beta_load database"; exit 1; }
# the legacy settings-store.json import brings the real (already finished) competition dates: clear them
psql_ beta_load -q -c "DELETE FROM settings WHERE key LIKE 'competition_%'" >/dev/null
echo "concurrency=$CONC users=$USERS duration=${DURATION}s think=${THINK}s cores=$(nproc 2>/dev/null || echo ?)"
node loadtest/loadtest.mjs --base "http://127.0.0.1:$PORT" --users "$USERS" --duration "$DURATION" --think "$THINK"
