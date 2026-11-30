# ============================================================================
# Nexora Books — deployment settings.
#
# Source it, don't run it. Every value can be overridden from the environment,
# so real host details do not have to be committed:
#
#   DOMAIN=books.myfirm.in SSH_TARGET=root@1.2.3.4 APP_ROOT=/root/nexora \
#     SSH_KEY=~/.ssh/nexora_kvm1_ed25519 ./deploy/ship.sh
# ============================================================================

# Public hostname. Must already point (A record) at the server's static IP.
DOMAIN="${DOMAIN:-books.example.com}"

# user@host. Use the static IP, not a provisional one.
SSH_TARGET="${SSH_TARGET:-ubuntu@YOUR_VPS_IP}"

# The private key that may log in as SSH_TARGET.
SSH_KEY="${SSH_KEY:-$HOME/.ssh/Nexora.pem}"

# Where the app lives on the server. Never change this after the first deploy:
# releases/, data/ and backups/ all hang off it. On a root-only VPS use
# /root/nexora; on Lightsail or an Ubuntu template with a user, /home/ubuntu/nexora.
APP_ROOT="${APP_ROOT:-/home/ubuntu/nexora}"

# How many releases to keep for instant rollback.
KEEP_RELEASES="${KEEP_RELEASES:-3}"

# Where Next listens. 127.0.0.1 when nginx runs on the same host; 172.17.0.1
# (the Docker bridge) when an existing proxy in Docker reaches the app through
# host.docker.internal. Never 0.0.0.0 on a box with other services.
APP_BIND_HOST="${APP_BIND_HOST:-127.0.0.1}"

# Set to 1 when ports 80/443 already belong to another proxy (Caddy, Traefik,
# a panel). Bootstrap then installs no nginx and leaves TLS to that proxy.
SKIP_NGINX="${SKIP_NGINX:-0}"

# Optional: s3:// bucket for hourly off-box copies. Empty = local backups only.
S3_BUCKET="${S3_BUCKET:-}"

# AWS region, only used when S3_BUCKET is set.
REGION="${REGION:-ap-south-1}"