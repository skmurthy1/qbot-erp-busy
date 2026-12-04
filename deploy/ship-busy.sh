#!/usr/bin/env bash
# Ship the Nexora Books ERP (SPA + cloud application) to a VPS.
#
#   SSH_TARGET=user@host ./deploy/ship-busy.sh            # build, upload, install, restart, verify
#   SSH_TARGET=user@host ./deploy/ship-busy.sh --status   # what is running, and on which release
#
# The target is never stored in this repository: pass SSH_TARGET for every run (or keep
# it in your shell profile). HEALTH_URL is optional and is only used for an extra
# externally-visible check after the on-host health gate passes. On a host provisioned by
# deploy/bootstrap-host.sh use APP_ROOT=/srv/nexora, SSH_KEY=~/.ssh/nexora_deploy and
# HEALTH_HOST=127.0.0.1. Staging on the Oracle host passes APP_ROOT=/srv/nexora-staging,
# PORT=3302, PM2_APP=nexora-busy-staging and ECOSYSTEM=deploy/ecosystem.staging.config.cjs.
#
# The database is never part of a release: it lives in $APP_ROOT/data and a copy is taken
# into $APP_ROOT/backups before the symlink flips. The health gate and a schema check run
# after the restart; either failing restores the previous release.
set -euo pipefail

SSH_KEY=${SSH_KEY:-$HOME/.ssh/nexora_deploy}
SSH_TARGET=${SSH_TARGET:-}
: "${SSH_TARGET:?Set SSH_TARGET=user@host for the deployment target (e.g. SSH_TARGET=root@203.0.113.10 ./deploy/ship-busy.sh)}"
APP_ROOT=${APP_ROOT:-/root/nexora-busy}
KEEP_RELEASES=${KEEP_RELEASES:-5}
PORT=${PORT:-3301}
PM2_APP=${PM2_APP:-nexora-busy}
ECOSYSTEM=${ECOSYSTEM:-deploy/ecosystem.config.cjs}
HEALTH_HOST=${HEALTH_HOST:-172.17.0.1}
HEALTH_URL=${HEALTH_URL:-}
DB_FILE=${DB_FILE:-$APP_ROOT/data/nexora-books.db}

cd "$(dirname "$0")/.."

if [ "${1:-}" = "--status" ]; then
  ssh -i "$SSH_KEY" "$SSH_TARGET" "
    set -e
    echo '== pm2 =='
    pm2 describe $PM2_APP 2>/dev/null | sed -n '1,14p' || echo 'not registered'
    echo '== releases =='
    ls -1 $APP_ROOT/releases 2>/dev/null | tail -5
    echo '== current =='
    readlink -f $APP_ROOT/current 2>/dev/null || true
    echo '== health =='
    curl -fsS -m 5 http://$HEALTH_HOST:$PORT/api/health || echo 'no answer'
    echo
    echo '== database =='
    ls -l $APP_ROOT/data 2>/dev/null || true
  "
  exit 0
fi

STAMP=$(date -u +%Y%m%d-%H%M%S)

# The staging runbook must never fall through to the live process. Refuse the
# combination before building or touching the host.
case "$ECOSYSTEM" in
  *ecosystem.staging.config.cjs)
    if [ "$PM2_APP" = "nexora-busy" ] || [ "$PORT" = "3301" ] || [ "$APP_ROOT" = "/root/nexora-busy" ]; then
      echo "refusing: staging ecosystem with live APP_ROOT/PORT/PM2_APP" >&2
      exit 1
    fi
    ;;
esac

echo "== build =="
npm run build

echo "== collect =="
rm -rf "server/.tmp-test"
mkdir -p .tmp/ship
tar --exclude=node_modules --exclude=.tmp-test --exclude=server/test -czf .tmp/ship/busy-$STAMP.tar.gz \
  dist server "$ECOSYSTEM" deploy/check-schema.mjs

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
  cp \$REL/$ECOSYSTEM $APP_ROOT/ecosystem.config.cjs

  cd \$REL/server
  npm install --omit=dev --no-audit --no-fund --silent

  # One copy of the books before anything switches to the new code.
  if [ -f $DB_FILE ]; then
    cp $DB_FILE $APP_ROOT/backups/nexora-books-\$(date -u +%Y%m%d-%H%M%S).db
  fi

  ln -sfn \$REL $APP_ROOT/current

  pm2 startOrRestart $APP_ROOT/ecosystem.config.cjs --update-env
  pm2 save --silent || true

  # Health gate: the app must answer /api/health with a 2xx before this release is
  # kept. A non-200 here is a failed deploy, not a warning.
  healthy=0
  schema_ok=0
  health_body=\$(mktemp)
  for attempt in \$(seq 1 15); do
    sleep 1
    if curl -fsS -m 5 http://$HEALTH_HOST:$PORT/api/health -o \"\$health_body\" && grep -q '\"ok\":true' \"\$health_body\"; then
      healthy=1
      break
    fi
  done
  rm -f \"\$health_body\"

  if [ \"\$healthy\" = \"1\" ]; then
    echo 'health: ok (/api/health)'
    # The server applies server/schema.sql and the additive ALTERs at boot. Confirm the
    # columns this release needs really exist before the release is kept.
    if node \$REL/deploy/check-schema.mjs $DB_FILE; then
      schema_ok=1
    else
      echo 'schema: FAILED (required columns are missing)'
    fi
  fi

  if [ \"\$healthy\" = \"1\" ] && [ \"\$schema_ok\" = \"1\" ]; then
    ls -1d $APP_ROOT/releases/* | sort | head -n -$KEEP_RELEASES | xargs -r rm -rf
  else
    echo 'deploy gate: FAILED (health or schema)'
    pm2 logs $PM2_APP --lines 40 --nostream || true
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
