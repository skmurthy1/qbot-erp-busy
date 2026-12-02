#!/usr/bin/env bash
# Post-deploy smoke test. Fails non-zero if the public site or its API is not serving.
#
#   BASE_URL=https://nexorasoftwares.space ./scripts/smoke.sh
#   BASE_URL=http://172.17.0.1:3301 ./scripts/smoke.sh
set -euo pipefail

BASE_URL=${BASE_URL:-https://nexorasoftwares.space}
BASE_URL=${BASE_URL%/}
TIMEOUT=${SMOKE_TIMEOUT:-10}
failures=0

check() {
  local label=$1
  local path=$2
  local expected=$3
  local body

  if ! body=$(curl -fsSL --max-time "$TIMEOUT" "$BASE_URL$path"); then
    echo "FAIL  $label ($BASE_URL$path did not answer 2xx)"
    failures=$((failures + 1))
    return
  fi

  if [[ -n "$expected" && "$body" != *"$expected"* ]]; then
    echo "FAIL  $label ($BASE_URL$path did not contain '$expected')"
    failures=$((failures + 1))
    return
  fi

  echo "ok    $label"
}

check "app shell" "/" "Nexora Books"
check "robots.txt" "/robots.txt" "Sitemap:"
check "sitemap.xml" "/sitemap.xml" "<urlset"
check "api health" "/api/health" '"ok":true'

if [[ "$failures" -gt 0 ]]; then
  echo "$failures smoke check(s) failed against $BASE_URL" >&2
  exit 1
fi

echo "all smoke checks passed against $BASE_URL"
