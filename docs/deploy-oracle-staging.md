# Oracle staging deployment runbook

Staging for the merged permission build runs **beside** the live site on the Oracle
host, in its own root, port and pm2 process. The live site is not part of this deploy.

| | Live (do not touch) | Staging (this runbook) |
|---|---|---|
| Host | `129.225.90.149` | same host |
| Domain | `nexorasoftwares.space`, `www.` | `staging.nexorasoftwares.space` |
| Root | `/root/nexora-busy` | `/srv/nexora-staging` |
| pm2 app | `nexora-busy` | `nexora-busy-staging` |
| Node listener | `172.17.0.1:3301` | `172.17.0.1:3302` |
| Edge | Docker Caddy, live block | extra block from `deploy/Caddyfile.staging` |

Nothing in this runbook changes DNS, the live root, the live pm2 process or the live
Caddy block. Do not run a staging command without the overrides below.

---

## 0. Current prerequisites (both were still missing at the last attempt)

1. **DNS**: `staging.nexorasoftwares.space.` must answer with `129.225.90.149`:

   ```bash
   dig +short staging.nexorasoftwares.space A
   # expected: 129.225.90.149
   ```

   Add the A record only when the host is ready. Caddy obtains the certificate
   automatically once the name resolves and ports 80/443 reach the host. Do not add a
   wildcard or move the apex.

2. **SSH**: an authorized key for the account that can run `pm2` and `docker`. Verify
   without prompting:

   ```bash
   export SSH_TARGET=root@129.225.90.149
   export SSH_KEY=$HOME/.ssh/nexora_deploy
   ssh -o BatchMode=yes -o ConnectTimeout=10 -i "$SSH_KEY" "$SSH_TARGET" 'id -u && node -v && pm2 -v'
   ```

   If this fails, install the public half of `$SSH_KEY` in
   `/root/.ssh/authorized_keys` from the provider console. Do not change host keys or
   disable verification. The earlier attempts were rejected for every candidate user;
   that is a key problem, not a DNS or config problem.

---

## 1. One-time host setup

Only after SSH works. This creates staging's own directories and does not touch live:

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  install -d -m 0755 /srv/nexora-staging/releases /srv/nexora-staging/logs &&
  install -d -m 0750 /srv/nexora-staging/data /srv/nexora-staging/backups &&
  install -m 0600 /dev/null /srv/nexora-staging/env.secrets &&
  ls -ld /srv/nexora-staging /srv/nexora-staging/releases /srv/nexora-staging/data
'
```

Fill `/srv/nexora-staging/env.secrets` with **staging only** values (mode 600):

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" 'cat > /srv/nexora-staging/env.secrets' <<'EOF'
NEXORA_SMTP_USER=
NEXORA_SMTP_PASS=
REQUIRE_EMAIL_VERIFICATION=0
TRUST_PROXY=1
EOF
```

`deploy/ecosystem.staging.config.cjs` pins `PORT=3302`, `HOST=172.17.0.1`,
`DB_PATH=/srv/nexora-staging/data/nexora-books.db`,
`PUBLIC_DIR=/srv/nexora-staging/current/dist`, the staging origin and `DEMO_MODE=0`
after reading that file. Copying live's `env.secrets` here therefore cannot redirect
staging at live's port or database; SMTP, verification and proxy settings still pass
through.

Confirm the host still has live running, and note its release so you can prove it did
not move:

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  pm2 describe nexora-busy | sed -n "1,8p";
  readlink -f /root/nexora-busy/current;
  curl -fsS http://172.17.0.1:3301/api/health; echo
'
```

---

## 2. Add the staging site to the edge

Caddy runs in Docker; the container's Caddyfile is the source of truth. Never replace
the live `nexorasoftwares.space` block.

```bash
# Find the container and capture the current file.
ssh -i "$SSH_KEY" "$SSH_TARGET" 'docker ps --format "{{.Names}}\t{{.Image}}" | grep -i caddy'
export CADDY=<caddy-container-name>
ssh -i "$SSH_KEY" "$SSH_TARGET" "docker exec $CADDY cat /etc/caddy/Caddyfile" > Caddyfile.live

# Live block + staging block, then validate before installing anything.
cat Caddyfile.live deploy/Caddyfile.staging > Caddyfile.next
scp -i "$SSH_KEY" Caddyfile.next "$SSH_TARGET:/tmp/Caddyfile.next"
ssh -i "$SSH_KEY" "$SSH_TARGET" "
  docker cp /tmp/Caddyfile.next $CADDY:/tmp/Caddyfile.next &&
  docker exec $CADDY caddy validate --config /tmp/Caddyfile.next --adapter caddyfile &&
  docker exec $CADDY cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak-\$(date -u +%Y%m%d-%H%M%S) &&
  docker cp /tmp/Caddyfile.next $CADDY:/etc/caddy/Caddyfile &&
  docker exec -w /etc/caddy $CADDY caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
"
```

The staging block proxies everything to `172.17.0.1:3302` (the Node process serves the
SPA and `/api`). It carries `request_body { max_size 3MB }`: the app answers
`413 payload too large` at its own 2 MiB cap, and the edge refuses anything larger
before it reaches Node, so an oversized body is never a proxy `502`. The repository's
live template (`deploy/Caddyfile`) carries the same policy for the next live release;
the block running in the container today is not edited by this runbook.

The same syntax was validated locally with Caddy 2.8.4:

```bash
caddy validate --config deploy/Caddyfile --adapter caddyfile
caddy validate --config deploy/Caddyfile.staging --adapter caddyfile
# both: Valid configuration
```

`request_body` needs Caddy 2.7 or newer. If the container's `caddy validate` rejects it,
stop: update the Caddy image as a separate change rather than dropping the body guard.

Until DNS exists, `curl https://staging.…` will fail at name resolution; the deploy and
on-host health checks below still work.

---

## 3. Ship staging

From the repository root, with the build merged on `main`:

```bash
export SSH_TARGET=root@129.225.90.149
export SSH_KEY=$HOME/.ssh/nexora_deploy

SSH_TARGET="$SSH_TARGET" SSH_KEY="$SSH_KEY" \
APP_ROOT=/srv/nexora-staging PORT=3302 PM2_APP=nexora-busy-staging \
ECOSYSTEM=deploy/ecosystem.staging.config.cjs HEALTH_HOST=172.17.0.1 \
HEALTH_URL=https://staging.nexorasoftwares.space/api/health \
  ./deploy/ship-busy.sh
```

The script now refuses a staging ecosystem combined with the live
`APP_ROOT`/`PORT`/`PM2_APP`, before it builds or opens SSH. Expected output, in order:

```
== build ==
== collect ==
== upload ==
== release ==
health: ok (/api/health)
schema: ok (users, password_resets, email_verifications)
released <UTC-stamp>
external health: ok (https://staging.nexorasoftwares.space/api/health)
```

A failed health or schema gate restores the previous release and exits non-zero. The
external line only appears once DNS and the certificate are working; if it fails after
the on-host gate passed, the app is up and only the edge/DNS needs attention.

---

## 4. Verify the release

### 4.1 Symlink and process

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  echo "current: $(readlink -f /srv/nexora-staging/current)";
  ls -1dt /srv/nexora-staging/releases/* | head -3;
  pm2 describe nexora-busy-staging | sed -n "1,14p";
  curl -fsS http://172.17.0.1:3302/api/health; echo;
  ls -l /srv/nexora-staging/backups | tail -2
'
```

`current` must point at the release whose stamp was printed by the deploy; pm2 must show
`nexora-busy-staging` online on port 3302 (not `nexora-busy`, not 3301).

### 4.2 Build hashes

Compare the local build (rebuilt by the ship script) with the release and the served
bytes. All three lines of each pair must be identical.

```bash
sha256sum dist/index.html
ssh -i "$SSH_KEY" "$SSH_TARGET" 'sha256sum /srv/nexora-staging/current/dist/index.html'
curl -fsS https://staging.nexorasoftwares.space/index.html | sha256sum

ASSET=$(grep -o '/assets/[^"]*\.js' dist/index.html | head -1)
sha256sum "dist$ASSET"
ssh -i "$SSH_KEY" "$SSH_TARGET" "sha256sum /srv/nexora-staging/current/dist$ASSET"
curl -fsS "https://staging.nexorasoftwares.space$ASSET" | sha256sum
```

The hashed asset should also be cached immutably:

```bash
curl -fsSI "https://staging.nexorasoftwares.space$ASSET" | grep -iE '^(HTTP|cache-control|etag)'
# HTTP/… 200, cache-control: public, max-age=31536000, immutable
```

### 4.3 HTTPS and headers

```bash
curl -fsSI https://staging.nexorasoftwares.space/ | grep -iE '^(HTTP|strict-transport|x-content-type|x-frame|referrer-policy)'
curl -fsS  https://staging.nexorasoftwares.space/api/health; echo
echo | openssl s_client -connect staging.nexorasoftwares.space:443 -servername staging.nexorasoftwares.space 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates
```

Expect `200`, HSTS, `nosniff`, `SAMEORIGIN`, `Referrer-Policy: no-referrer` on `/api`,
`{"ok":true,…}` from health, and a valid certificate for the staging name. `www` on the
apex is unaffected; do not test it as staging.

### 4.4 The 17-flow staging suite

The staging suite signs up its own account, then exercises auth, masters, voucher, print,
company switch, backup/restore, audit screens, persistence, reports, money vouchers,
inventory and POS/orders — 13 spec files, 17 tests.

```bash
STAGING_URL=https://staging.nexorasoftwares.space \
  npx playwright test --config playwright.staging.config.ts
```

Expected: `17 passed`. The run writes `e2e-staging/.account.json` and
`e2e-staging/.session.json`; both are gitignored and should be deleted when the run is
finished. If you run only a subset, run `01-auth.spec.ts` first (or keep the existing
account files), because the other specs read the account at module load.

### 4.5 Live is untouched

Run this after the suite and compare with the values from §1:

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  readlink -f /root/nexora-busy/current;
  pm2 describe nexora-busy | grep -E "status|exec cwd|script path";
  curl -fsS http://172.17.0.1:3301/api/health; echo
'
curl -fsS https://nexorasoftwares.space/api/health; echo
```

The live release stamp, process and health must be exactly what they were before the
staging deploy. Do not reload the whole Caddy container if `caddy reload` is enough; a
container restart also interrupts live connections.

---

## 5. Rollback

Automatic: the health/schema gate restores the previous release and restarts pm2.

Manual, staging only:

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  set -e
  readlink -f /srv/nexora-staging/current
  ls -1dt /srv/nexora-staging/releases/* | head -5
  ln -sfn /srv/nexora-staging/releases/<previous-stamp> /srv/nexora-staging/current
  pm2 startOrRestart /srv/nexora-staging/ecosystem.config.cjs --update-env
  sleep 2
  curl -fsS http://172.17.0.1:3302/api/health
'
```

The database is outside the release and is copied to
`/srv/nexora-staging/backups/` before every flip, so a code rollback keeps the current
books. Schema changes are additive; older code ignores the new columns. Restore a
database backup only if the bad release wrote data the older code cannot read, and stop
pm2 first (see `docs/DEPLOY.md` §7).

Edge rollback: restore the Docker Caddyfile backup written in §2 and reload:

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" "
  docker cp $CADDY:/etc/caddy/Caddyfile.bak-<stamp> $CADDY:/etc/caddy/Caddyfile &&
  docker exec -w /etc/caddy $CADDY caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
"
```

This removes the staging site block only; the live block was never edited.
