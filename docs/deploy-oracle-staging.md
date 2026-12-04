# Oracle staging deployment runbook

Staging for the merged permission build runs **beside** the live site on the Oracle
host, in its own root, port and pm2 process. The live site, its pm2 process and every
Coolify container stay untouched.

| | Live (do not touch) | Staging (this runbook) |
|---|---|---|
| Host | `129.225.90.149` (`nexora-books-1`) | same host |
| Domain | `nexorasoftwares.space`, `www.` | `staging.nexorasoftwares.space` |
| Root | `/root/nexora-busy` | `/srv/nexora-staging` |
| pm2 app | `nexora-busy` | `nexora-busy-staging` |
| Node listener | `0.0.0.0:3301` | `0.0.0.0:3302` |
| Edge | Coolify Traefik v3.8, `five-apps.yaml` | new `nexora-staging.yaml` |
| Firewall | 3301 allowed from `10.0.0.0/8` | 3302 allowed from `10.0.0.0/8` |

The edge is **Traefik, not Caddy**. Coolify's `coolify-proxy` container publishes 80/443
and reads dynamic configuration from `/data/coolify/proxy/dynamic/`. Its file provider
watches that directory, so adding or removing a YAML file needs no proxy restart.
`host.docker.internal` resolves to the docker0 gateway `10.0.1.1`, and Traefik's egress
address is on `10.0.0.0/8`.

DNS for the staging name is managed at Hostinger. Do not add a wildcard or move the apex.

---

## 0. Prerequisites

1. **DNS**: `staging.nexorasoftwares.space.` must answer with `129.225.90.149`:

   ```bash
   dig +short staging.nexorasoftwares.space A
   # expected: 129.225.90.149
   ```

   If the name does not resolve, the deploy and on-host checks still work; TLS and the
   public URL stay pending until the A record exists. Do not loop on this.

2. **SSH**: verify root login and the pinned host key without prompting:

   ```bash
   export SSH_TARGET=root@129.225.90.149
   export SSH_KEY=$HOME/.ssh/nexora_deploy
   ssh -o BatchMode=yes -o ConnectTimeout=10 -i "$SSH_KEY" \
     -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no \
     "$SSH_TARGET" 'hostname; id -un; node -v; pm2 -v'
   # fingerprint must be SHA256:YwFajcl/KnDM6IDyIBv+pndxcRSd+iktwYoXFLqi/qE
   ssh-keygen -F 129.225.90.149 | ssh-keygen -lf -
   ```

   For real work use `StrictHostKeyChecking=yes` after the fingerprint is verified.
   Never disable host-key verification permanently or replace the host keys.

3. **Do not enable `nftables.service`**. `/etc/nftables.conf` starts with
   `flush ruleset` and is not the live ruleset. The live INPUT filter is iptables-nft
   (`table ip filter`) and Docker owns the NAT/forward tables. Persistence is
   `netfilter-persistent` (`/etc/iptables/rules.v4`), which is enabled and active.

---

## 1. Back up the firewall and the edge configuration

Do this before any change. The backup directory is mode `700` and outside the release
tree:

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  set -euo pipefail
  STAMP=$(date -u +%Y%m%d-%H%M%S)
  B=/root/nexora-staging-backups/$STAMP
  install -d -m 0700 "$B"
  iptables-save > "$B/iptables-save.v4"
  ip6tables-save > "$B/ip6tables-save.v6"
  nft list ruleset > "$B/nft-ruleset.txt"
  cp -a /etc/iptables/rules.v4 "$B/rules.v4"
  cp -a /etc/iptables/rules.v6 "$B/rules.v6"
  tar -C /data/coolify/proxy -czf "$B/coolify-proxy-dynamic.tar.gz" dynamic
  sha256sum "$B"/* > "$B/SHA256SUMS"
  echo "$B"
  ls -la "$B"
'
```

Record the printed path; the rollback section restores from it. Also record the live
release and health before touching anything:

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  readlink -f /root/nexora-busy/current
  pm2 describe nexora-busy | sed -n "1,10p"
  curl -fsS http://127.0.0.1:3301/api/health; echo
'
curl -fsS https://nexorasoftwares.space/api/health; echo
```

Everything the live site returns here must be identical after the staging work.

---

## 2. Allow 3302 from the proxy network

The existing rule is:

```text
-A INPUT -s 10.0.0.0/8 -p tcp -m multiport --dports 3000,3100,3200,3300,3301 \
  -m comment --comment "migrated apps via proxy" -j ACCEPT
```

Add `3302` to that same rule in place, so ordering and every other rule stay unchanged.
Resolve the line number instead of assuming it:

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  set -euo pipefail
  N=$(iptables -L INPUT --line-numbers -n | awk "/migrated apps via proxy/{print \$1; exit}")
  echo "rule: $N"
  iptables -R INPUT "$N" -s 10.0.0.0/8 -p tcp \
    -m multiport --dports 3000,3100,3200,3300,3301,3302 \
    -m comment --comment "migrated apps via proxy" -j ACCEPT
  iptables -L INPUT --line-numbers -n | sed -n "1,15p"
  netfilter-persistent save
  grep -n "migrated apps via proxy" /etc/iptables/rules.v4
  systemctl is-enabled netfilter-persistent
'
```

Expected: one rule now ends `3301,3302`, `/etc/iptables/rules.v4` contains it, and the
service is `enabled`. This adds an allow rule only; `22`, `80`, `443`, the Docker tables
and the final reject are not edited. Do **not** run `nft -f /etc/nftables.conf` or
`iptables-restore` here.

Prove the rule parses on boot without applying it:

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" 'iptables-restore --test < /etc/iptables/rules.v4 && echo rules-ok'
```

---

## 3. Create the staging root and env

Staging gets its own directories, database and env file. Nothing is copied from live.

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  install -d -m 0755 /srv/nexora-staging/releases /srv/nexora-staging/logs
  install -d -m 0750 /srv/nexora-staging/data /srv/nexora-staging/backups
  install -m 0600 /dev/null /srv/nexora-staging/env.secrets
  ls -ld /srv/nexora-staging /srv/nexora-staging/{releases,data,logs,backups}
'
```

Write staging-only settings to `/srv/nexora-staging/env.secrets` (mode `600`). Use the
staging SMTP identity if one exists; never copy live's mail password or live's
`env.secrets`:

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" 'cat > /srv/nexora-staging/env.secrets' <<'EOF'
REQUIRE_EMAIL_VERIFICATION=0
TRUST_PROXY=1
PERMISSIONS_ENFORCE=0
PERMISSIONS_SHADOW=1
NEXORA_SMTP_USER=
NEXORA_SMTP_PASS=
EOF
ssh -i "$SSH_KEY" "$SSH_TARGET" 'chmod 600 /srv/nexora-staging/env.secrets; ls -l /srv/nexora-staging/env.secrets'
```

`deploy/ecosystem.staging.config.cjs` reads that file first and then pins staging's own
values after it:

| Setting | Value |
|---|---|
| `HOST` | `0.0.0.0` |
| `PORT` | `3302` |
| `DB_PATH` | `/srv/nexora-staging/data/nexora-books.db` |
| `PUBLIC_DIR` | `/srv/nexora-staging/current/dist` |
| `APP_ORIGINS` | `https://staging.nexorasoftwares.space` |
| `DEMO_MODE` | `0` |
| `PERMISSIONS_ENFORCE` | `0` (default; enforcement off) |

A copied live `PORT`, `DB_PATH` or `PUBLIC_DIR` therefore cannot redirect staging at
live's listener or books.

---

## 4. Ship staging

Run from the repository root on the build commit merged to `main`:

```bash
export SSH_TARGET=root@129.225.90.149
export SSH_KEY=$HOME/.ssh/nexora_deploy

SSH_TARGET="$SSH_TARGET" SSH_KEY="$SSH_KEY" \
APP_ROOT=/srv/nexora-staging PORT=3302 PM2_APP=nexora-busy-staging \
ECOSYSTEM=deploy/ecosystem.staging.config.cjs HEALTH_HOST=127.0.0.1 \
  ./deploy/ship-busy.sh
```

The script refuses a staging ecosystem combined with the live
`APP_ROOT`/`PORT`/`PM2_APP` before it builds or opens SSH. Expected output, in order:

```text
== build ==
== collect ==
== upload ==
== release ==
health: ok (/api/health)
schema: ok (users, password_resets, email_verifications)
released <UTC-stamp>
```

A failed health or schema gate restores the previous release and exits non-zero. The
database lives outside `releases/` and is copied to `/srv/nexora-staging/backups/`
before the symlink flips. Do not run two releases at once.

---

## 5. Add the Traefik router

Install the repository file as a **new** dynamic config. Do not edit `five-apps.yaml`
or any Coolify-generated file.

```bash
scp -i "$SSH_KEY" deploy/traefik/nexora-staging.yaml \
  "$SSH_TARGET:/tmp/nexora-staging.yaml"
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  set -euo pipefail
  install -m 0644 /tmp/nexora-staging.yaml \
    /data/coolify/proxy/dynamic/nexora-staging.yaml
  docker logs --tail 120 coolify-proxy 2>&1 | grep -Ei "nexora-staging|error" || true
'
```

The file routes:

| Router | Entry point | Rule | Service |
|---|---|---|---|
| `nexora-staging-http` | `http` | `Host(staging.nexorasoftwares.space)` | redirect to HTTPS |
| `nexora-staging-https` | `https` | same host | `http://host.docker.internal:3302` |

Both routers set `priority: 1000`. Coolify may also label a container for the same
hostname (on 2026-12-04 an unrelated `nexora-books-staging` Next.js container claimed it);
the explicit priority keeps the ERP staging service authoritative without touching that
container. If the public host serves the wrong application, check
`docker ps --format '{{.Names}}'` and the container's
`traefik.http.routers.*.rule` labels before changing anything else.

TLS uses the existing `letsencrypt` certificate resolver, so no new ACME account or
resolver is created. The live `five-apps.yaml` uses the same resolver.

Confirm the router is loaded and the live router still serves:

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  echo "--- router (HTTP should be a redirect, not 404) ---"
  curl -sS -o /dev/null -w "%{http_code} %{redirect_url}\n" \
    -H "Host: staging.nexorasoftwares.space" http://127.0.0.1/
  echo "--- live ---"
  curl -fsS https://nexorasoftwares.space/api/health; echo
'
```

A `301` to `https://staging.nexorasoftwares.space/` proves Traefik parsed the file and
matched the host. A `404` or a connection error means the file was not loaded; read the
proxy log and remove the file before retrying. The live health must be unchanged.

If the proxy log contains a YAML parse error, rollback the edge immediately by deleting
`/data/coolify/proxy/dynamic/nexora-staging.yaml`; the file provider picks the removal
up without a restart.

---

## 6. Verify the release on the host

### 6.1 Symlink, process and listener

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  echo "current: $(readlink -f /srv/nexora-staging/current)"
  ls -1dt /srv/nexora-staging/releases/* | head -3
  pm2 describe nexora-busy-staging | sed -n "1,14p"
  ss -lntp | grep -E ":3301|:3302"
  curl -fsS http://127.0.0.1:3302/api/health; echo
'
```

`current` must point at the release printed by the ship script; pm2 must show
`nexora-busy-staging` online; 3302 must be owned by the staging Node process and 3301 by
live. There must be no bind error and no second process on either port.

### 6.2 Build hashes

The ship script rebuilds from the repository, so compare the local build, the release
and the bytes served through the edge. All lines of each pair must match.

```bash
sha256sum dist/index.html
ssh -i "$SSH_KEY" "$SSH_TARGET" 'sha256sum /srv/nexora-staging/current/dist/index.html'

ASSET=$(grep -o '/assets/[^"]*\.js' dist/index.html | head -1)
sha256sum "dist$ASSET"
ssh -i "$SSH_KEY" "$SSH_TARGET" "sha256sum /srv/nexora-staging/current/dist$ASSET"
```

The build must come from the same commit as merged `main`; record `git rev-parse HEAD`
and `git log -1 --format=%cI` with the hashes.

### 6.3 The proxy can reach the app

The firewall and bind must work from the proxy network, not only from loopback:

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  docker exec coolify-proxy getent hosts host.docker.internal
  docker exec coolify-proxy wget -qO- http://host.docker.internal:3302/api/health || \
    docker exec coolify-proxy sh -c "exec 3<>/dev/tcp/host.docker.internal/3302 && head -c 200 <&3"
'
```

Expected `{"ok":true,...}`. If this fails while loopback works, the bind or firewall rule
is wrong; do not add a broader public allow rule.

### 6.4 TLS and public URL

Check DNS once. If it does not resolve, stop here and report TLS pending.

```bash
getent ahostsv4 staging.nexorasoftwares.space
dig +short staging.nexorasoftwares.space A
```

When it resolves, wait for the certificate and verify:

```bash
curl -fsSI https://staging.nexorasoftwares.space/ \
  | grep -iE '^(HTTP|strict-transport|x-content-type|x-frame|referrer-policy)'
curl -fsS https://staging.nexorasoftwares.space/api/health; echo
echo | openssl s_client -connect staging.nexorasoftwares.space:443 \
  -servername staging.nexorasoftwares.space 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates
```

Do not add a temporary certificate, disable TLS verification, or create a second ACME
resolver to force this through. If issuance fails, report the Traefik log line and leave
TLS pending.

### 6.5 Staging suite and shadow sample

Only when HTTPS works:

```bash
STAGING_URL=https://staging.nexorasoftwares.space \
  npx playwright test --config playwright.staging.config.ts
```

Expected `17 passed`. Then collect the shadow-mode evidence (enforcement remains off):

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  pm2 logs nexora-busy-staging --lines 200 --nostream | grep "\[permissions\]" | tail -20
  sqlite3 /srv/nexora-staging/data/nexora-books.db \
    "select at, operator_id, action, required_json, would_deny from permission_decisions order by at desc limit 5;"
'
```

Delete `e2e-staging/.account.json` and `e2e-staging/.session.json` after the run; both
are gitignored.

---

## 7. Prove live is untouched

Compare with the values captured in §1 and the pre-deploy health snapshot:

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  readlink -f /root/nexora-busy/current
  pm2 describe nexora-busy | grep -E "status|exec cwd|script path"
  curl -fsS http://127.0.0.1:3301/api/health; echo
  docker ps --format "{{.Names}} {{.Status}}" | sort
'
curl -fsS https://nexorasoftwares.space/api/health; echo
```

The live release stamp, pm2 status, container set and health JSON must be identical to
the pre-deploy values. The staging deploy does not restart the proxy and does not touch
`/root/nexora-busy`.

---

## 8. Rollback

### 8.1 Staging app only

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  set -e
  pm2 delete nexora-busy-staging
  rm -f /srv/nexora-staging/ecosystem.config.cjs
  ss -lntp | grep ":3302" || true
'
```

This stops staging and frees 3302. Live is independent and stays up. Keep or delete
`/srv/nexora-staging/{releases,data,backups}` deliberately; the database is not part of a
release. To roll back code but keep staging running, point `current` at the previous
release and `pm2 startOrRestart /srv/nexora-staging/ecosystem.config.cjs --update-env`.

### 8.2 Edge

Remove only the new dynamic file. Traefik reloads the file provider; do not restart the
proxy container.

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  rm -f /data/coolify/proxy/dynamic/nexora-staging.yaml
  docker logs --tail 60 coolify-proxy 2>&1 | grep -Ei "nexora-staging|error" || true
  curl -fsS https://nexorasoftwares.space/api/health; echo
'
```

`five-apps.yaml` and the Coolify-generated files were never edited, so the live router
is unchanged.

### 8.3 Firewall

Restore the exact pre-change ruleset from the backup taken in §1, then persist it:

```bash
ssh -i "$SSH_KEY" "$SSH_TARGET" '
  set -euo pipefail
  B=/root/nexora-staging-backups/<UTC-stamp>
  iptables-restore < "$B/iptables-save.v4"
  ip6tables-restore < "$B/ip6tables-save.v6"
  netfilter-persistent save
  iptables -L INPUT --line-numbers -n | sed -n "1,12p"
  curl -fsS http://127.0.0.1:3301/api/health; echo
'
```

Verify 3302 is gone from the allow rule and 22/80/443 plus the final reject are exactly
as before. Restoring the full saved ruleset also restores Docker's tables to their
pre-change state; do not run a partial hand edit instead.

---

## 9. Deviations and limits

- DNS may still be absent. In that case the app, firewall and Traefik router can be
  verified locally, but HTTPS, the certificate and the public 17-flow suite remain
  pending. Report that rather than adding DNS or a temporary certificate.
- The staging database starts empty. The 17-flow suite creates its own account; do not
  copy the live database.
- `nftables.service` stays disabled. Do not "fix" persistence by enabling it: its config
  flushes the ruleset and would drop Docker's tables.
- `PERMISSIONS_ENFORCE` stays `0`. Shadow decisions are logged, not enforced.
