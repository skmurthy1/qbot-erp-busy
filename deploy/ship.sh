#!/usr/bin/env bash
# ============================================================================
# Nexora Books — run this from your machine (Git Bash on Windows).
#
#   ./deploy/ship.sh --bootstrap     once, on a brand new Lightsail box
#   ./deploy/ship.sh                 deploy the current source, zero-downtime-ish
#   ./deploy/ship.sh --status        pm2 + disk + last backups, read only
#
# rsync is not required (it is usually missing on Windows): this ships a tar
# over scp instead, and the server does the build.
# ============================================================================
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_LOCAL="$(dirname "$HERE")"
NAME="$(basename "$APP_LOCAL")"
PARENT="$(dirname "$APP_LOCAL")"

# shellcheck source=/dev/null
. "$HERE/config.sh"

MODE="${1:-deploy}"
TS="$(date -u +%Y%m%d%H%M%S)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

ssh_run() {
  ssh -i "$SSH_KEY" -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=15 \
      "$SSH_TARGET" "$@"
}
scp_to() {
  scp -i "$SSH_KEY" -o StrictHostKeyChecking=accept-new "$@"
}

echo "==> target $SSH_TARGET  app_root $APP_ROOT  region $REGION"

case "$MODE" in
  --status)
    ssh_run "cd '$APP_ROOT' 2>/dev/null && echo '--- releases ---' && ls -1dt releases/*/ 2>/dev/null | head -5 && echo '--- current -> '\$(readlink -f current) && echo '--- pm2 ---' && pm2 ls && echo '--- disk ---' && df -h / | tail -1 && echo '--- backups ---' && ls -lht backups/ 2>/dev/null | head -6 || echo 'not initialised yet — run: ./deploy/ship.sh --bootstrap'"
    exit 0
    ;;

  --bootstrap)
    echo "==> uploading the deploy scripts"
    tar -czf "$STAGE/deploy-$TS.tgz" -C "$(dirname "$HERE")" deploy
    ssh_run "mkdir -p '$APP_ROOT/incoming' '$APP_ROOT/releases' '$APP_ROOT/data' '$APP_ROOT/backups' '$APP_ROOT/logs'"
    scp_to "$STAGE/deploy-$TS.tgz" "$SSH_TARGET:$APP_ROOT/incoming/"
    echo "==> bootstrapping the server (apt, node, pm2, nginx, cron — a few minutes)"
    ssh_run "set -a; DOMAIN='$DOMAIN'; APP_ROOT='$APP_ROOT'; S3_BUCKET='$S3_BUCKET'; REGION='$REGION'; SKIP_NGINX='$SKIP_NGINX'; set +a;
             tar -xzf '$APP_ROOT/incoming/deploy-$TS.tgz' -C '$APP_ROOT' &&
             bash '$APP_ROOT/deploy/bootstrap-server.sh'"
    echo
    echo "Bootstrap done. Next:"
    echo "  1. confirm the DNS A record for $DOMAIN points at the static IP"
    echo "  2. ssh in and get the certificate:  sudo certbot --nginx -d $DOMAIN"
    echo "  3. first code deploy:               ./deploy/ship.sh"
    echo "  4. then create + seed the database: see deploy/RUNBOOK.md step 6"
    exit 0
    ;;

  deploy)
    ;;

  *)
    echo "unknown mode: $MODE (use --bootstrap, --status, or nothing)" >&2
    exit 2
    ;;
esac

# A typo in APP_BIND_HOST once took the site down for minutes: Next cannot bind
# an address the box does not own, health failed, and the rollback inherited the
# same bad env. Fail here, before anything is uploaded.
if ! ssh_run "ip -o -4 addr show | grep -qw '$APP_BIND_HOST'"; then
  echo "!! APP_BIND_HOST=$APP_BIND_HOST is not an interface address on $SSH_TARGET" >&2
  echo "   configured:" >&2
  ssh_run "ip -o -4 addr show | awk '{print \$2, \$4}'" | sed 's/^/   /' >&2
  exit 2
fi

echo "==> packing source (no node_modules, no .next, no data, no backups, no credentials)"
tar -czf "$STAGE/$NAME-$TS.tgz" \
  --exclude=node_modules \
  --exclude=.next \
  --exclude=.build \
  --exclude=data \
  --exclude=backups \
  --exclude=tsconfig.tsbuildinfo \
  --exclude=seed-credentials.txt \
  --exclude=first-admin.txt \
  --exclude='.env*' \
  --exclude='*.log' \
  --exclude=.git \
  -C "$PARENT" "$NAME"
ls -lh "$STAGE/$NAME-$TS.tgz"

echo "==> uploading"
ssh_run "mkdir -p '$APP_ROOT/incoming'"
scp_to -q "$STAGE/$NAME-$TS.tgz" "$SSH_TARGET:$APP_ROOT/incoming/"

echo "==> building and switching releases on the server"
echo "    (the running app keeps serving until the new build passes its health check)"
ssh_run "APP_ROOT='$APP_ROOT' KEEP_RELEASES='$KEEP_RELEASES' APP_BIND_HOST='$APP_BIND_HOST' bash -s -- \
         '$APP_ROOT/incoming/$NAME-$TS.tgz'" < "$HERE/remote-deploy.sh"

echo
echo "==> deployed. https://$DOMAIN"
ssh_run "cd '$APP_ROOT' && echo 'current -> '\$(readlink -f current) && pm2 ls | sed -n '1,6p'"
