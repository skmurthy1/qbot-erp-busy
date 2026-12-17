#!/usr/bin/env bash
# Ship the uploaded bundle into the cloudbills.in container, with a rollback.
#
# Runs on the VPS after the local gates and the app/ upload. compose alone cannot
# roll back: it only keeps one :latest, so the image that is serving traffic is
# tagged `rollback` before the new build replaces it.
set -euo pipefail

APP_DIR="${APP_DIR:-/srv/cloudbills}"
CONTAINER="${CONTAINER:-cloudbills-app-1}"
IMAGE="${IMAGE:-cloudbills-app}"
KEEP="${KEEP:-5}"
HEALTH_URL="${HEALTH_URL:-}"
PUBLIC_TRIES="${PUBLIC_TRIES:-12}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"

cd "$APP_DIR"

if docker image inspect "$IMAGE:latest" >/dev/null 2>&1; then
  docker tag "$IMAGE:latest" "$IMAGE:rollback"
else
  echo "no $IMAGE:latest to keep; a failed first build has nothing to roll back to" >&2
fi

# Traefik keeps a recreated container out of the pool until Docker reports it healthy,
# which is later than the in-container port answering, so one early curl would see 503.
wait_public() {
  local attempt
  for attempt in $(seq 1 "$PUBLIC_TRIES"); do
    if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
      return 0
    fi
    sleep 5
  done
  return 1
}

start_over() {
  local attempt
  for attempt in $(seq 1 20); do
    if docker exec "$CONTAINER" node -e \
      "fetch('http://127.0.0.1:3300/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" \
      >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  return 1
}

roll_back() {
  echo "FAILED: $1 — restoring $IMAGE:rollback" >&2
  docker tag "$IMAGE:rollback" "$IMAGE:latest"
  docker compose up -d --force-recreate >/dev/null
  docker inspect -f '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || true
  exit 1
}

docker compose build app
docker tag "$IMAGE:latest" "$IMAGE:$STAMP"
docker compose up -d --force-recreate >/dev/null

start_over || roll_back "container health never went green"
docker exec -w /app "$CONTAINER" node deploy/check-schema.mjs /app/data/nexora-books.db \
  || roll_back "schema gate rejected the new release"

if [ -n "$HEALTH_URL" ]; then
  wait_public || roll_back "public health check failed for $HEALTH_URL"
fi

docker images --format '{{.Tag}}' "$IMAGE" \
  | grep -Ev '^(latest|rollback)$' \
  | sort -r \
  | tail -n +"$((KEEP + 1))" \
  | while read -r old; do
      docker rmi "$IMAGE:$old" >/dev/null 2>&1 || true
    done

echo "ship $STAMP ok: health green, schema green, $(docker images --format '{{.Tag}}' "$IMAGE" | grep -cEv '^(latest|rollback)$') images kept"
