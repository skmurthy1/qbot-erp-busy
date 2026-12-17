#!/usr/bin/env bash
# Provision an Ubuntu 24.04 host for the self-hosted CloudBills ERP.
#
#   sudo DEPLOY_PUBKEY="$(cat ~/.ssh/nexora_deploy.pub)" ./deploy/bootstrap-host.sh
#
# The script is idempotent: rerunning it installs missing packages, re-adds the deploy
# key, rewrites the managed config files and leaves existing data untouched. It never
# starts the application; the first release is shipped with deploy/ship-busy.sh.
#
# Overridable: APP_USER, APP_ROOT, BACKUP_ROOT, DOMAIN, UPSTREAM, SSH_PORT, DEPLOY_PUBKEY.
set -euo pipefail

APP_USER=${APP_USER:-deploy}
APP_ROOT=${APP_ROOT:-/srv/nexora}
BACKUP_ROOT=${BACKUP_ROOT:-/var/backups/nexora}
DOMAIN=${DOMAIN:-cloudbills.in}
UPSTREAM=${UPSTREAM:-127.0.0.1:3301}
SSH_PORT=${SSH_PORT:-22}
DEPLOY_PUBKEY=${DEPLOY_PUBKEY:-}
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

log() { printf '\n== %s ==\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this as root (sudo ./deploy/bootstrap-host.sh)." >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive

log "base packages"
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg ufw logrotate sqlite3 rsync tesseract-ocr poppler-utils

log "node 22"
if ! command -v node >/dev/null 2>&1 || ! node -p 'process.versions.node.split(".")[0]' 2>/dev/null | grep -qx '22'; then
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  chmod 0644 /etc/apt/keyrings/nodesource.gpg
  echo 'deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main' \
    > /etc/apt/sources.list.d/nodesource.list
  apt-get update -qq
  apt-get install -y -qq nodejs
fi
node --version

log "caddy"
if ! command -v caddy >/dev/null 2>&1; then
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
    | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
    > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq
  apt-get install -y -qq caddy
fi
caddy version

log "pm2"
if ! command -v pm2 >/dev/null 2>&1; then
  npm install -g pm2 --no-audit --no-fund --silent
fi
pm2 --version

log "deploy user"
if ! id -u "$APP_USER" >/dev/null 2>&1; then
  adduser --disabled-password --gecos "" "$APP_USER"
fi
if ! id -nG "$APP_USER" | tr ' ' '\n' | grep -qx sudo; then
  usermod -aG sudo "$APP_USER"
fi
# The account has no password; its SSH key is the only credential, and the release
# script needs sudo-free package-free operation. Keep the key private.
printf '%s ALL=(ALL) NOPASSWD:ALL\n' "$APP_USER" > "/etc/sudoers.d/90-nexora-$APP_USER"
chmod 0440 "/etc/sudoers.d/90-nexora-$APP_USER"
visudo -cf "/etc/sudoers.d/90-nexora-$APP_USER" >/dev/null

log "deploy key"
install -d -m 0700 -o "$APP_USER" -g "$APP_USER" "/home/$APP_USER/.ssh"
touch "/home/$APP_USER/.ssh/authorized_keys"
chown "$APP_USER:$APP_USER" "/home/$APP_USER/.ssh/authorized_keys"
chmod 0600 "/home/$APP_USER/.ssh/authorized_keys"
if [ -n "$DEPLOY_PUBKEY" ]; then
  if ! grep -qxF "$DEPLOY_PUBKEY" "/home/$APP_USER/.ssh/authorized_keys"; then
    printf '%s\n' "$DEPLOY_PUBKEY" >> "/home/$APP_USER/.ssh/authorized_keys"
  fi
else
  warn "DEPLOY_PUBKEY is empty; add the public key to /home/$APP_USER/.ssh/authorized_keys"
fi

log "directories"
install -d -m 0755 -o "$APP_USER" -g "$APP_USER" "$APP_ROOT"
for dir in releases logs; do
  install -d -m 0755 -o "$APP_USER" -g "$APP_USER" "$APP_ROOT/$dir"
done
install -d -m 0750 -o "$APP_USER" -g "$APP_USER" "$APP_ROOT/data"
install -d -m 0750 -o "$APP_USER" -g "$APP_USER" "$BACKUP_ROOT"

log "firewall"
ufw allow "$SSH_PORT"/tcp >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

log "environment file"
if [ ! -f "$APP_ROOT/env.secrets" ] && [ -f "$HERE/env.example" ]; then
  install -m 0600 -o "$APP_USER" -g "$APP_USER" "$HERE/env.example" "$APP_ROOT/env.secrets"
  warn "created $APP_ROOT/env.secrets from deploy/env.example; set APP_ORIGINS and SMTP"
fi

log "caddy config"
if [ -f "$HERE/Caddyfile" ]; then
  if ! cmp -s "$HERE/Caddyfile" /etc/caddy/Caddyfile; then
    install -m 0644 -o root -g root "$HERE/Caddyfile" /etc/caddy/Caddyfile
  fi
  install -d -m 0755 /etc/systemd/system/caddy.service.d
  cat > /etc/systemd/system/caddy.service.d/nexora.conf <<EOF
[Service]
Environment="NEXORA_DOMAIN=$DOMAIN"
Environment="NEXORA_UPSTREAM=$UPSTREAM"
Environment="NEXORA_ROOT=$APP_ROOT/current"
EOF
  systemctl daemon-reload
  if caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
    systemctl enable caddy >/dev/null 2>&1 || true
    systemctl reload-or-restart caddy
  else
    warn "caddy validate failed; fix /etc/caddy/Caddyfile before enabling the service"
  fi
else
  warn "no Caddyfile next to this script; skipping the site config"
fi

log "pm2 boot unit"
env PATH="$PATH:/usr/local/bin:/usr/bin" pm2 startup systemd -u "$APP_USER" --hp "/home/$APP_USER" >/dev/null 2>&1 \
  || warn "pm2 startup did not install; run 'pm2 startup systemd -u $APP_USER --hp /home/$APP_USER' by hand"

log "log rotation"
cat > /etc/logrotate.d/nexora <<EOF
$APP_ROOT/logs/*.log {
	daily
	rotate 14
	missingok
	notifempty
	compress
	delaycompress
	copytruncate
	su $APP_USER $APP_USER
}

/home/$APP_USER/.pm2/logs/*.log {
	daily
	rotate 14
	missingok
	notifempty
	compress
	delaycompress
	copytruncate
	su $APP_USER $APP_USER
}

$BACKUP_ROOT/backup.log {
	weekly
	rotate 8
	missingok
	notifempty
	compress
	delaycompress
	copytruncate
	su $APP_USER $APP_USER
}
EOF

log "backup script"
cat > /usr/local/bin/nexora-backup <<EOF
#!/usr/bin/env bash
# Daily SQLite copy for CloudBills. Safe to run while the app is writing: sqlite3
# .backup takes a consistent snapshot rather than copying a live file. Keeps 7 days.
set -euo pipefail

DB=\${DB_PATH:-$APP_ROOT/data/nexora-books.db}
DEST=\${BACKUP_ROOT:-$BACKUP_ROOT}
STAMP=\$(date -u +%Y%m%d-%H%M%S)
OUT="\$DEST/nexora-books-\$STAMP.db"

mkdir -p "\$DEST"
if [ ! -f "\$DB" ]; then
  echo "\$(date -u +%FT%TZ) no database at \$DB; nothing to back up"
  exit 0
fi

sqlite3 "\$DB" ".backup '\$OUT'"
gzip -f "\$OUT"
echo "\$(date -u +%FT%TZ) wrote \$OUT.gz"

find "\$DEST" -maxdepth 1 -name 'nexora-books-*.db.gz' -mtime +7 -print -delete

if [ -x /usr/local/bin/nexora-backup-offsite ]; then
  /usr/local/bin/nexora-backup-offsite "\$OUT.gz" || echo "offsite hook failed" >&2
fi
EOF
chmod 0755 /usr/local/bin/nexora-backup

if [ ! -f /usr/local/bin/nexora-backup-offsite ]; then
  cat > /usr/local/bin/nexora-backup-offsite <<'EOF'
#!/usr/bin/env bash
# Offsite copy hook. Receives the finished backup path as $1. This placeholder keeps
# the daily job green; replace the body with rclone/restic/scp to a second provider.
set -euo pipefail
: "${1:?backup path}"
# rclone copy "$1" remote:nexora-backups/ --immutable
exit 0
EOF
  chmod 0755 /usr/local/bin/nexora-backup-offsite
fi

cat > /etc/cron.d/nexora-backup <<EOF
# Daily database copy. The host clock is UTC by default on Ubuntu cloud images.
30 2 * * * $APP_USER /usr/local/bin/nexora-backup >> $BACKUP_ROOT/backup.log 2>&1
EOF
chmod 0644 /etc/cron.d/nexora-backup

log "done"
cat <<EOF
Host prepared:
  app root      $APP_ROOT (user $APP_USER)
  backups       $BACKUP_ROOT (daily 02:30, 7-day retention)
  caddy         $DOMAIN -> $UPSTREAM, root $APP_ROOT/current/dist
  firewall      22/tcp, 80/tcp, 443/tcp (ufw)

Next:
  1. edit $APP_ROOT/env.secrets (mode 600)
  2. ship the first release:
       SSH_TARGET=$APP_USER@<host> APP_ROOT=$APP_ROOT SSH_KEY=~/.ssh/nexora_deploy \\
       HEALTH_HOST=127.0.0.1 ./deploy/ship-busy.sh
  3. point DNS at this host only after the on-host health gate and smoke test pass.
EOF
