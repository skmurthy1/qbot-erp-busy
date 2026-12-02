#!/usr/bin/env bash
# Ship the Nexora Books ERP (SPA + cloud application) to a VPS.
#
#   SSH_TARGET=user@host ./deploy/ship-busy.sh            # build, upload, install, restart, verify
#   SSH_TARGET=user@host ./deploy/ship-busy.sh --status   # what is running, and on which release
#
# The target is never stored in this repository: pass SSH_TARGET for every run (or keep
# it in your shell profile). HEALTH_URL is optional and is only used for an extra
# externally-visible check after the on-host health gate passes.
#
# The database is never part of a release: it lives in $APP_ROOT/data and a copy is taken
# into $APP_ROOT/backups before the symlink flips. A failed /api/health check restores
# the previous release.
set -euo pipefail

SSH_KEY=${SSH_KEY:-$HOME/.ssh/nexora_kvm1_ed25519}
SSH_TARGET=${SSH_TARGET:-}
: "${SSH_TARGET:?Set SSH_TARGET=user@host for the deployment target (e.g. SSH_TARGET=root@203.0.113.10 ./deploy/ship-busy.sh)}"
APP_ROOT=${APP_ROOT:-/root/nexora-busy}
KEEP_RELEASES=${KEEP_RELEASES:-5}
PORT=${PORT:-3301}
HEALTH_URL=${HEALTH_URL:-}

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
    curl -fsS -m 5 http://172.17.0.1:$PORT/api/health || echo 'no answer'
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
tar --exclude=node_modules --exclude=.tmp-test --exclude=server/test -czf .tmp/ship/busy-$STAMP.tar.gz \
  dist server deploy/ecosystem.config.cjs

echo "== upload =="
scp -i "$SSH_KEY" .tmp/ship/busy-$STAMP.tar.gz "$SSH_TARGET:/tmp/busy-$STAMP.tar.gz"

echo "== release =="
ssh -i "$SSH_KEY" "$SSH_TARGET" "
  set -euo pipefail
  REL=$APP_ROOT/releases/$STAMP
  PREVIOUS=\$(readlink -f $APP_ROOT/current 2>/dev/null || true)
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

  # Health gate: the app must answer /api/health with a 2xx before this release is
  # kept. A non-200 here is a failed deploy, not a warning.
  healthy=0
  health_body=\$(mktemp)
  for attempt in \$(seq 1 15); do
    sleep 1
    if curl -fsS -m 5 http://172.17.0.1:$PORT/api/health -o \"\$health_body\" && grep -q '\"ok\":true' \"\$health_body\"; then
      healthy=1
      break
    fi
  done
  rm -f \"\$health_body\"

  if [ \"\$healthy\" = \"1\" ]; then
    echo 'health: ok (/api/health)'
    ls -1d $APP_ROOT/releases/* | sort | head -n -$KEEP_RELEASES | xargs -r rm -rf
  else
    echo 'health: FAILED (/api/health did not return 200)'
    pm2 logs nexora-busy --lines 40 --nostream || true
    if [ -n \"\$PREVIOUS\" ] && [ -d \"\$PREVIOUS\" ]; then
      echo \"rollback: \$PREVIOUS\"
      ln -sfn \$PREVIOUS $APP_ROOT/current
      pm2 startOrRestart $APP_ROOT/ecosystem.config.cjs --update-env || true
    fi
    exit 1
  fi
"

if [ -n "$HEALTH_URL" ]; then
  echo "== external verify =="
  curl -fsS -m 10 "$HEALTH_URL" >/dev/null
  echo "external health: ok ($HEALTH_URL)"
fi

echo "released $STAMP"
