#!/usr/bin/env bash
# ============================================================================
# Restore drill. A backup you have never restored is not a backup.
#
#   nexora-restore.sh                       # newest good copy
#   nexora-restore.sh backups/nexora-20261127-020000.db.gz
#
# Downtime: the app is stopped for the length of this script (seconds).
# The current database is kept as data/pre-restore-<stamp> so this is
# reversible if you restored the wrong file.
# ============================================================================
set -euo pipefail

APP_ROOT="${APP_ROOT:-/home/ubuntu/nexora}"
DATA="$APP_ROOT/data"
STAMP="$(date -u +%Y%m%d-%H%M%S)"

SRC="${1:-}"
if [ -z "$SRC" ]; then
  [ -f "$APP_ROOT/backups/latest.txt" ] || { echo "no backups/latest.txt — pass a file" >&2; exit 1; }
  SRC="$APP_ROOT/backups/$(cat "$APP_ROOT/backups/latest.txt" | xargs basename)"
fi
[ -f "$SRC" ] || { echo "not found: $SRC" >&2; exit 1; }

echo "==> restoring $SRC"

echo "--- stopping the app"
pm2 stop nexora >/dev/null

echo "--- parking the current database"
if [ -f "$DATA/nexora.db" ]; then
  mkdir -p "$DATA/pre-restore-$STAMP"
  mv "$DATA"/nexora.db* "$DATA/pre-restore-$STAMP/" 2>/dev/null || true
  echo "    kept at $DATA/pre-restore-$STAMP"
fi

gunzip -c "$SRC" > "$DATA/nexora.db"

CHECK="$(sqlite3 "$DATA/nexora.db" 'PRAGMA integrity_check;' | tail -1)"
[ "$CHECK" = "ok" ] || { echo "restored file fails integrity_check: $CHECK" >&2; exit 1; }
echo "--- integrity ok, rows: $(sqlite3 "$DATA/nexora.db" 'select count(*) from vouchers;')"

echo "--- starting the app"
pm2 restart nexora >/dev/null

for i in $(seq 1 15); do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 http://127.0.0.1:3000/ || echo 000)"
  case "$code" in 200|302|307) echo "--- serving (HTTP $code)"; break;; esac
  sleep 2
done

cat <<EOF

Now verify like a CA, not like a sysadmin:
  1. log in, open a company, check the trial balance still ties (Dr = Cr)
  2. open GST returns for a filed period and confirm the figures you remember
  3. only then delete $DATA/pre-restore-$STAMP
EOF
