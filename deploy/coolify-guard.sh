#!/usr/bin/env bash
# Keep Coolify's edge off Caddy's web ports on a shared host, and keep the Coolify
# panel off the public internet (an SSH tunnel to 127.0.0.1:8000 still works).
#
#   sudo ./deploy/coolify-guard.sh --install   # install script + systemd timer, run once
#   sudo ./deploy/coolify-guard.sh             # one pass; the timer runs this every minute
#
# Coolify can recreate its proxy with `unless-stopped`, which silently takes 80/443 and
# makes Caddy fail its bind. The timer stops it again within a minute. Do not use
# Coolify's "Restart proxy" action on this host.
set -u

PANEL_PORT=${PANEL_PORT:-8000}
IFACE=${IFACE:-eth0}

block_panel() {
  local bin=$1
  command -v "$bin" >/dev/null 2>&1 || return 0
  "$bin" -S DOCKER-USER >/dev/null 2>&1 || return 0
  if ! "$bin" -C DOCKER-USER -i "$IFACE" -p tcp -m conntrack --ctorigdstport "$PANEL_PORT" -j DROP 2>/dev/null; then
    "$bin" -I DOCKER-USER 1 -i "$IFACE" -p tcp -m conntrack --ctorigdstport "$PANEL_PORT" -j DROP \
      || echo "coolify-guard: could not add the $bin rule for :$PANEL_PORT" >&2
  fi
}

if [ "${1:-}" = "--install" ]; then
  if [ "$(id -u)" -ne 0 ]; then
    echo "run --install as root" >&2
    exit 1
  fi
  install -m 0755 "$0" /usr/local/sbin/nexora-coolify-guard
  cat > /etc/systemd/system/nexora-coolify-guard.service <<'EOF'
[Unit]
Description=Keep Coolify's proxy off Caddy's ports and its panel off the internet
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/nexora-coolify-guard
EOF
  cat > /etc/systemd/system/nexora-coolify-guard.timer <<'EOF'
[Unit]
Description=Run the CloudBills Coolify guard every minute

[Timer]
OnBootSec=20s
OnUnitActiveSec=60s
AccuracySec=5s
Unit=nexora-coolify-guard.service

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now nexora-coolify-guard.timer
  systemctl start nexora-coolify-guard.service
  echo "coolify-guard: installed and running"
  exit 0
fi

stopped=0
if command -v docker >/dev/null 2>&1; then
  if [ "$(docker inspect --format '{{.State.Running}}' coolify-proxy 2>/dev/null || true)" = "true" ]; then
    docker update --restart=no coolify-proxy >/dev/null 2>&1 || true
    docker stop coolify-proxy >/dev/null 2>&1 || true
    logger -t nexora-guard "stopped coolify-proxy to keep 80/443 for Caddy"
    stopped=1
  fi
fi

block_panel iptables
block_panel ip6tables

# If the proxy won the boot race, Caddy failed its bind and stayed down. Starting it
# again once the ports are free is the whole point of the guard.
if [ "$stopped" = "1" ] && command -v systemctl >/dev/null 2>&1 \
  && systemctl list-unit-files caddy.service >/dev/null 2>&1 \
  && ! systemctl is-active --quiet caddy; then
  systemctl reset-failed caddy >/dev/null 2>&1 || true
  systemctl start caddy >/dev/null 2>&1 || true
fi
