#!/usr/bin/env bash
# ============================================================================
# Instant rollback: point `current` at the previous release and reload.
# No rebuild, no npm ci — that is why it takes seconds.
# Run on the server:  bash ~/nexora/deploy/rollback.sh   (or ship.sh's sibling)
# ============================================================================
set -euo pipefail

APP_ROOT="${APP_ROOT:-/home/ubuntu/nexora}"
CURRENT="$APP_ROOT/current"

NOW="$(readlink -f "$CURRENT")"
PREV="$(ls -1dt "$APP_ROOT"/releases/*/ | grep -v "$(basename "$NOW")" | head -1)"

[ -n "$PREV" ] || { echo "no other release on this box" >&2; exit 1; }

echo "current : $NOW"
echo "rollback to: $PREV"

ln -sfn "$PREV" "$CURRENT"
pm2 reload nexora --update-env >/dev/null

for i in $(seq 1 15); do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 http://127.0.0.1:3000/ || echo 000)"
  case "$code" in
    200|302|307) echo "serving (HTTP $code) from $PREV"; exit 0 ;;
  esac
  sleep 2
done

echo "still unhealthy after rollback — pm2 logs nexora --lines 200" >&2
exit 1
