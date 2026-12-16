#!/bin/sh
# Usage: ./backup.sh            one dump
#        ./backup.sh loop       dump now, then hourly
#        ./backup.sh verify     restore the newest dump into a scratch database and compare row counts
# Writes gzipped Postgres dumps to ./backup/ (gitignored). Tasks and tests are in Postgres too.
# Off-machine copy (set in .env or the environment, both optional):
#   BACKUP_COPY_DIR=/path/to/synced/folder     e.g. a OneDrive / Dropbox / USB folder
#   BACKUP_RCLONE_REMOTE=remote:beta-code      any rclone remote (S3, Drive, B2, ...)
#   ALERT_WEBHOOK_URL=...                      get pinged if a backup fails
cd "$(dirname "$0")"
[ -f .env ] && { set -a; . ./.env; set +a; }
mkdir -p backup

alert() { [ -n "${ALERT_WEBHOOK_URL:-}" ] && curl -s -m 5 -X POST -H 'Content-Type: application/json' -d "{\"text\":\"[beta-code] $1\",\"content\":\"[beta-code] $1\"}" "$ALERT_WEBHOOK_URL" >/dev/null; true; }

dump() {
  ts=$(date +%Y%m%d_%H%M%S)
  out="backup/beta_code_$ts.sql.gz"
  if ! docker compose exec -T postgres pg_dump -U postgres beta_code | gzip > "$out" || [ ! -s "$out" ]; then
    rm -f "$out"; echo "backup FAILED"; alert "database backup FAILED"; return 1
  fi
  find backup -name '*.gz' -mtime +7 -delete
  [ -n "${BACKUP_COPY_DIR:-}" ] && { mkdir -p "$BACKUP_COPY_DIR" && cp -u backup/*"$ts"* "$BACKUP_COPY_DIR"/ || { alert "backup copy to BACKUP_COPY_DIR FAILED"; return 1; }; }
  [ -n "${BACKUP_RCLONE_REMOTE:-}" ] && { rclone copy backup "$BACKUP_RCLONE_REMOTE" --max-age 2h || { alert "rclone backup upload FAILED"; return 1; }; }
  echo "backup ok: $out"
}

verify() {
  latest=$(ls -t backup/beta_code_*.sql.gz 2>/dev/null | head -1)
  [ -n "$latest" ] || { echo "no backup found"; return 1; }
  psql_() { docker compose exec -T postgres psql -U postgres "$@"; }
  psql_ -q -c "DROP DATABASE IF EXISTS beta_restore_check" -c "CREATE DATABASE beta_restore_check" >/dev/null 2>&1
  gunzip -c "$latest" | psql_ -q -v ON_ERROR_STOP=1 beta_restore_check >/dev/null 2>&1 || { psql_ -q -c "DROP DATABASE IF EXISTS beta_restore_check" >/dev/null 2>&1; echo "restore FAILED: $latest"; alert "backup restore check FAILED"; return 1; }
  count() { psql_ -tA "$1" -c "select count(*) from $2" 2>/dev/null | tr -d '\r'; }
  ok=1
  for t in users tasks tests task_completions submissions; do
    a=$(count beta_code "$t"); b=$(count beta_restore_check "$t")
    echo "$t: live=$a restored=$b"
    # Live may be ahead of the backup (players kept playing), but a restored table that is missing,
    # or empty while the live one has rows, means the backup is broken.
    case "$b" in ''|*[!0-9]*) ok=0; echo "  $t is missing from the backup"; continue ;; esac
    if [ "${a:-0}" -gt 0 ] 2>/dev/null && [ "$b" -eq 0 ]; then ok=0; echo "  $t is empty in the backup"; fi
  done
  psql_ -q -c "DROP DATABASE beta_restore_check" >/dev/null 2>&1
  if [ "$ok" = 1 ]; then
    echo "restore check OK for $latest (live may be ahead of the backup if players were active since)"
  else
    echo "restore check FAILED for $latest"; alert "backup restore check FAILED: tables missing or empty"; return 1
  fi
}

if [ "${1:-}" = verify ]; then
  verify
elif [ "${1:-}" = loop ]; then
  sleep 30   # let postgres come up when started together with it
  while true; do dump; sleep 3600; done
else
  dump
fi
# restore: gunzip -c backup/FILE.sql.gz | docker compose exec -T postgres psql -U postgres beta_code
