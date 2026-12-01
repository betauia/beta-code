#!/bin/sh
# Hourly gzipped Postgres dump, 7 days kept. Optional off-machine copy: mount a folder at /offsite.
# Alert (Slack/Discord-style webhook) on failure if ALERT_WEBHOOK_URL is set.
alert() { [ -n "${ALERT_WEBHOOK_URL:-}" ] && wget -q -T 5 -O /dev/null --header 'Content-Type: application/json' --post-data "{\"text\":\"[beta-code] $1\",\"content\":\"[beta-code] $1\"}" "$ALERT_WEBHOOK_URL"; true; }
sleep 20
while true; do
  f="/backup/beta_code_$(date +%Y%m%d_%H%M%S).sql.gz"
  if pg_dump | gzip > "$f" && [ -s "$f" ]; then
    echo "backup ok: $f"
    find /backup -name '*.sql.gz' -mtime +7 -delete
    if [ "${OFFSITE_ENABLED:-}" = yes ]; then cp "$f" /offsite/ || alert "backup copy to /offsite FAILED"; fi
  else
    rm -f "$f"; echo "backup FAILED"; alert "database backup FAILED"
  fi
  sleep 3600
done
