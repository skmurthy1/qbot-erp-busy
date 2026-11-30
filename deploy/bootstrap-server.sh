#!/usr/bin/env bash
# ============================================================================
# Runs ON a fresh Ubuntu 22.04/24.04 box (Lightsail, Hostinger, any VPS), once,
# invoked by: ./deploy/ship.sh --bootstrap
# Expects its own folder at $APP_ROOT/deploy (ship.sh uploads it).
# Idempotent: safe to re-run.
# ============================================================================
set -euo pipefail

DOMAIN="${DOMAIN:?DOMAIN is required}"
APP_ROOT="${APP_ROOT:-/home/ubuntu/nexora}"
S3_BUCKET="${S3_BUCKET:-}"
REGION="${REGION:-ap-south-1}"
SKIP_NGINX="${SKIP_NGINX:-0}"
DEPLOY_DIR="$APP_ROOT/deploy"

echo "==> apt base packages"
sudo apt-get update -y
sudo apt-get install -y curl sqlite3 build-essential unzip
if [ "$SKIP_NGINX" != "1" ]; then
  sudo apt-get install -y nginx python3-certbot-nginx
fi
if [ -n "$S3_BUCKET" ]; then
  sudo apt-get install -y awscli
fi

echo "==> Node.js 24 (matches the version this app was developed on)"
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -c2-3)" -lt 24 ]; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
node -v && npm -v
sudo npm i -g pm2

echo "==> swap (the Next build will not fit in 2 GB on its own)"
if [ ! -f /swapfile ]; then
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
fi
free -h | sed -n '1,3p'

echo "==> directories"
mkdir -p "$APP_ROOT"/{releases,data,incoming,backups,logs}
chmod 700 "$APP_ROOT/data"

echo "==> nginx site for $DOMAIN"
if [ "$SKIP_NGINX" = "1" ]; then
  echo "   skipped: SKIP_NGINX=1 (an existing reverse proxy owns 80/443)"
else
  sudo sed -e "s|__DOMAIN__|$DOMAIN|g" "$DEPLOY_DIR/nginx-nexora.conf" \
    | sudo tee /etc/nginx/sites-available/nexora >/dev/null
  sudo ln -sfn /etc/nginx/sites-available/nexora /etc/nginx/sites-enabled/nexora
  sudo rm -f /etc/nginx/sites-enabled/default
  sudo nginx -t
  sudo systemctl reload nginx
fi

echo "==> nightly integrity-checked backup, hourly copy"
install -m 0755 "$DEPLOY_DIR/backup.sh"  /usr/local/bin/nexora-backup.sh
install -m 0755 "$DEPLOY_DIR/restore.sh" /usr/local/bin/nexora-restore.sh
CRON_LINE="0 * * * * APP_ROOT='$APP_ROOT' S3_BUCKET='$S3_BUCKET' /usr/local/bin/nexora-backup.sh >> $APP_ROOT/logs/backup.log 2>&1"
( crontab -l 2>/dev/null | grep -v nexora-backup ; echo "$CRON_LINE" ) | crontab -
crontab -l | grep nexora-backup

echo "==> pm2 on boot"
sudo env PATH="$PATH" pm2 startup systemd -u "$USER" --hp "$HOME" >/dev/null 2>&1 || \
  echo "   pm2 startup printed a command — run it if systemd was not configured"

cat <<EOF

Bootstrap complete.

  Firewall: open TCP 80 and 443 only (the existing proxy needs them). Leave 22
  restricted to your own IP. ufw is deliberately NOT enabled here — a wrong
  rule locks you out over the one port you need.

$([ "$SKIP_NGINX" = "1" ] && printf '  TLS: handled by the proxy already on 80/443 (SKIP_NGINX=1);\n       point its site block at the app on 127.0.0.1:3000 or APP_BIND_HOST:3000.\n' || printf '  TLS:  sudo certbot --nginx -d %s --agree-tos -m you@example.com --redirect\n' "$DOMAIN")

  First deploy from your machine:  ./deploy/ship.sh
  Then seed the demo/real books:   see deploy/RUNBOOK.md step 6
EOF
