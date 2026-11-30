#!/usr/bin/env bash
# Ship the Nexora Books ERP (SPA + cloud application) to the VPS.
#
#   ./deploy/ship-busy.sh            # build locally, upload, install, restart, verify
#   ./deploy/ship-busy.sh --status   # what is running, and on which release
#
# The database is never part of a release: it lives in $APP_ROOT/data and a copy is taken
# into $APP_ROOT/backups before the symlink flips.
set -euo pipefail

SSH_KEY=${SSH_KEY:-$HOME/.ssh/nexora_kvm1_ed25519}
SSH_TARGET=${SSH_TARGET:-root@189.72.183.121}
APP_ROOT=${APP_ROOT:-/root/nexora-busy}
KEEP_RELEASES=${KEEP_RELEASES:-5}
PORT=${PORT:-3301}

cd "$(dirname "$0")/.."

if [ "${1:-}" = "--status" ]; then
  ssh -i "$SSH_KEY" "$SSH_TARGET" "
    set -e
    echo '== pm2 =='
    pm2 describe nexora-busy 2>/dev/null | sed -n '1,14p' || echo 'not registered'
    echo '== releases =='
    ls -1 $APP_ROOT/releases 2>/dev/null | tail -5
    echo '== current =='
    readlink -f $APP_ROOT/current 2>/dev/null || true
    echo '== health =='
    curl -s -m 5 http://172.17.0.1:$PORT/healthz || echo 'no answer'
    echo
    echo '== database =='
    ls -l $APP_ROOT/data 2>/dev/null || true
  "
  exit 0
fi

STAMP=$(date -u +%Y%m%d-%H%M%S)
echo "== build =="
npm run build

echo "== collect =="
rm -rf "server/node_modules" "server/.tmp-test"
mkdir -p .tmp/ship
tar --exclude=node_modules --exclude=.tmp-test -czf .tmp/ship/busy-$STAMP.tar.gz \
  dist server deploy/ecosystem.config.cjs

echo "== upload =="
scp -i "$SSH_KEY" .tmp/ship/busy-$STAMP.tar.gz "$SSH_TARGET:/tmp/busy-$STAMP.tar.gz"

echo "== release =="
ssh -i "$SSH_KEY" "$SSH_TARGET" "
  set -euo pipefail
  REL=$APP_ROOT/releases/$STAMP
  mkdir -p \$REL $APP_ROOT/data $APP_ROOT/logs $APP_ROOT/backups
  tar xzf /tmp/busy-$STAMP.tar.gz -C \$REL
  rm -f /tmp/busy-$STAMP.tar.gz
  cp \$REL/deploy/ecosystem.config.cjs $APP_ROOT/ecosystem.config.cjs

  cd \$REL/server
  npm install --omit=dev --no-audit --no-fund --silent

  # One copy of the books before anything switches to the new code.
  if [ -f $APP_ROOT/data/nexora-books.db ]; then
    cp $APP_ROOT/data/nexora-books.db $APP_ROOT/backups/nexora-books-\$(date -u +%Y%m%d-%H%M%S).db
  fi

  ln -sfn \$REL $APP_ROOT/current

  pm2 startOrRestart $APP_ROOT/ecosystem.config.cjs --update-env
  pm2 save --silent || true

  sleep 2
  curl -fsS -m 5 http://172.17.0.1:$PORT/healthz >/dev/null && echo 'health: ok' || { echo 'health: FAILED'; pm2 logs nexora-busy --lines 30 --nostream; exit 1; }

  ls -1d $APP_ROOT/releases/* | sort | head -n -$KEEP_RELEASES | xargs -r rm -rf
"

echo "== verify =="
curl -fsS -m 10 http://189.72.183.121:$PORT/healthz >/dev/null 2>&1 && echo 'port reachable' || true
echo "released $STAMP"
