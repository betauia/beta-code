#!/bin/sh
# Starts Redis with two accounts (see docker-compose.prod.yml). Passwords come from the environment.
[ -n "$REDIS_PASSWORD" ] && [ -n "$REDIS_JUDGE_PASSWORD" ] || { echo "REDIS_PASSWORD and REDIS_JUDGE_PASSWORD must be set" >&2; exit 1; }
cat > /tmp/redis.conf <<EOF
appendonly yes
dir /data
requirepass $REDIS_PASSWORD
# the judge: only the job queue's keys and channels, no admin/dangerous commands
user judge on >$REDIS_JUDGE_PASSWORD ~bull:* &bull:* +@all -@admin -@dangerous +info +client|setname +client|getname +client|id
EOF
exec redis-server /tmp/redis.conf
