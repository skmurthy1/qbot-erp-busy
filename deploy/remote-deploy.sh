#!/usr/bin/env bash
# ============================================================================
# Runs ON the server, pushed over ssh by ship.sh. Do not run it locally.
#
# Pattern: build a brand new release directory while the old one keeps
# serving, flip the `current` symlink, reload, health-check, roll back
# automatically if the new build does not answer.
#
# The SQLite database lives OUTSIDE every release, at $APP_ROOT/data. Releases
# carry NO data symlink: Turbopack's whole-project trace (triggered once the app
# imports static assets) follows a symlinked data/ outside the release root and
# aborts the build with "Symlink data/nexora.db could not be resolved". Instead
# the shared path is passed at runtime through NEXORA_DB_PATH (ecosystem.config.js
# and the export below). A deploy can therefore never touch client books.
# ============================================================================
set -euo pipefail

APP_ROOT="${APP_ROOT:?APP_ROOT is required}"
KEEP_RELEASES="${KEEP_RELEASES:-3}"
APP_BIND_HOST="${APP_BIND_HOST:-127.0.0.1}"
# pm2 reads ecosystem.config.js in a child process; export so it can see both.
export APP_ROOT APP_BIND_HOST
# Runtime DB path: outside the release, shared across deploys.
export NEXORA_DB_PATH="${NEXORA_DB_PATH:-$APP_ROOT/data/nexora.db}"
TARBALL="${1:?usage: remote-deploy.sh <path to tarball>}"

CURRENT="$APP_ROOT/current"
TS="$(date -u +%Y%m%d%H%M%S)"
REL="$APP_ROOT/releases/$TS"
LOG="$APP_ROOT/logs/deploy-$TS.log"

mkdir -p "$APP_ROOT/logs" "$APP_ROOT/data"

exec > >(tee -a "$LOG") 2>&1
echo "==> release $TS"

echo "--- unpack"
mkdir -p "$REL"
tar -xzf "$TARBALL" -C "$REL" --strip-components=1

# The database must never be reachable from inside the release (see the header):
# drop anything the tarball carried.
[ -d "$REL/data" ] && [ ! -L "$REL/data" ] && rm -rf "$REL/data" || true

cp -f "$REL/deploy/ecosystem.config.js" "$APP_ROOT/ecosystem.config.js"
install -m 0755 "$REL/deploy/backup.sh"   /usr/local/bin/nexora-backup.sh   2>/dev/null || true
install -m 0755 "$REL/deploy/restore.sh"  /usr/local/bin/nexora-restore.sh  2>/dev/null || true

cd "$REL"

echo "--- npm ci (compiles better-sqlite3 for linux — this is why you build on the box)"
npm ci --no-audit --no-fund

echo "--- next build"
# Build against a throwaway DB path inside the release so the build never touches
# live books. Runtime is unaffected: pm2 opens $APP_ROOT/data/nexora.db through
# NEXORA_DB_PATH (ecosystem.config.js).
NEXORA_DB_PATH="$REL/.build/nexora.db" \
  NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=1024}" npm run build
rm -rf "$REL/.build"

# Only ever push schema into an empty database. drizzle-kit push --force can
# drop columns on a populated one, so it must not run against live books.
# A zero-byte or "file exists, no tables" database counts as empty: `next build`
# itself opens the DB path and can leave a fresh empty file behind (seen on the
# first Hostinger deploy), so file existence alone is not a safe check.
DB_TABLES="$(NEXORA_DB_CHECK="$APP_ROOT/data/nexora.db" node - 2>/dev/null <<'NODE'
const D = require('better-sqlite3');
try {
  const d = new D(process.env.NEXORA_DB_CHECK, { readonly: true, fileMustExist: true });
  const n = d.prepare("select count(*) as n from sqlite_master where type = 'table' and name not like 'sqlite_%' and name <> '__drizzle_migrations'").get().n;
  console.log(n);
  d.close();
} catch (e) {
  console.log(0);
}
NODE
)"
if [ ! -f "$APP_ROOT/data/nexora.db" ] || [ "${DB_TABLES:-0}" -eq 0 ]; then
  echo "--- database missing or has no tables: creating schema (seeding is still a manual step)"
  npm run db:push
else
  echo "--- existing database left untouched ($DB_TABLES tables)"
fi

PREV="$(readlink -f "$CURRENT" 2>/dev/null || true)"
echo "--- previous release: ${PREV:-none}"

start_or_reload() {
  if pm2 describe nexora >/dev/null 2>&1; then
    # Reload from the config file so a changed env entry (NEXORA_DB_PATH) is
    # picked up; `pm2 reload <name>` keeps the old env.
    pm2 reload "$APP_ROOT/ecosystem.config.js" --update-env >/dev/null
  else
    pm2 start "$APP_ROOT/ecosystem.config.js" >/dev/null
    pm2 save >/dev/null
  fi
}

healthy() {
  local i code
  for i in $(seq 1 15); do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 "http://$APP_BIND_HOST:3000/" || echo 000)"
    case "$code" in
      200|302|307) echo "--- health OK (HTTP $code)"; return 0 ;;
    esac
    sleep 2
  done
  echo "--- health FAILED (last HTTP $code)"
  return 1
}

echo "--- switch current -> $TS"
ln -sfn "$REL" "$CURRENT"
start_or_reload

if ! healthy; then
  echo "!!! new release is not serving"
  if [ -n "$PREV" ] && [ -d "$PREV" ]; then
    ln -sfn "$PREV" "$CURRENT"
    start_or_reload
    if healthy; then
      echo "==> rolled back to $PREV — investigate before redeploying"
      echo "    pm2 logs nexora --lines 100"
    else
      echo "==> rollback ALSO unhealthy: the old release is still linked, but the app"
      echo "    is down. Check: pm2 logs nexora --lines 200 ; ls -l $APP_ROOT/data"
    fi
  else
    echo "==> no previous release to fall back to"
  fi
  exit 1
fi

echo "--- pruning old releases (keeping $KEEP_RELEASES)"
ls -1dt "$APP_ROOT"/releases/*/ 2>/dev/null | tail -n "+$((KEEP_RELEASES + 1))" | while read -r old; do
  [ "$old" = "$PREV/" ] && continue
  rm -rf "$old"
done

rm -f "$TARBALL"
echo "==> deployed $REL"
