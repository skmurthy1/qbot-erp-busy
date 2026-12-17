# Deploying Nexora Books

This is the runbook for the self-hosted SPA + cloud API behind Caddy. It covers host
provisioning, the release script, the health and schema gates, rollback, SQLite
backup/restore, the smoke test, and the staging instance that runs beside the live site
on the Oracle host.

The deploy target is never stored in the repository. Pass `SSH_TARGET` for every run.

**Live production is `https://cloudbills.in` on the Hostinger VPS**, running as plain
docker compose under `/srv/cloudbills`. That flow is section 12. Sections 2 to 9 describe
the Oracle host and its pm2 releases, which stay documented until that box is
decommissioned.

For the Oracle host specifically — DNS/SSH prerequisites, the staging-only commands,
release/hash/HTTPS checks, the 17-flow suite and rollback — see
[`deploy-oracle-staging.md`](deploy-oracle-staging.md).

---

## 1. Before shipping

```bash
npm ci
npm ci --prefix server
npm run typecheck
npm test
npm run test:cloud
npm run test:server
npm run build
```

The host runtime reads `env.secrets` under the application root (mode `600`, owner
`deploy` or `root`), created from [`deploy/env.example`](../deploy/env.example). It
carries `PORT`, `HOST`, `PUBLIC_DIR`, `DB_PATH`, `APP_ORIGINS`, `NEXORA_SMTP_USER`,
`NEXORA_SMTP_PASS`, `DEMO_MODE`, `REQUIRE_EMAIL_VERIFICATION` and `TRUST_PROXY`.

`REQUIRE_EMAIL_VERIFICATION=1` blocks sign-in until the address is confirmed. Keep it at
`0` until a test message actually reaches an inbox: registration would otherwise create
accounts whose confirmation mail never arrives. `TRUST_PROXY=1` is correct behind Caddy;
per-IP auth limits read the right-most `X-Forwarded-For` hop. Set it to `0` only if the
Node listener is reachable directly, so a caller cannot choose its own address.

`VITE_MARKETING_STUDIO` is read by Vite at build time, not by the Node process. Set it in
the shell that runs `npm run build`/the ship script; a copy in `env.secrets` does not
affect an already-built bundle.

Keep `DEMO_MODE=0` on any public host. With it off, the published demo OTP, console PIN
and seeded passwords are rejected.

The database lives at `$APP_ROOT/data/nexora-books.db`, outside every release. A deploy
never uploads or replaces it.

---

## 2. Provision a host

The Oracle host is already provisioned. `deploy/bootstrap-host.sh` is the idempotent
Ubuntu 24.04 bootstrap for a replacement or additional host. Run it once as root, with
root or sudo SSH access:

```bash
DEPLOY_PUBKEY="$(cat ~/.ssh/nexora_deploy.pub)" \
  sudo -E ./deploy/bootstrap-host.sh
```

It installs Node 22, Caddy, pm2, `sqlite3`, `ufw` and `logrotate`; creates the non-root
`deploy` user with sudo and the supplied public key; opens `22/80/443`; creates
`/srv/nexora/{releases,current,data,logs}`; installs `deploy/Caddyfile` with
`NEXORA_ROOT=/srv/nexora/current` and `NEXORA_UPSTREAM=127.0.0.1:3301`; adds logrotate
rules; and installs a daily SQLite backup.

If the key was not passed, add it as root on the host (the script created the account):

```bash
install -d -m 0700 -o deploy -g deploy /home/deploy/.ssh
echo 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHPxC4Wp4tKvDdVtXiBT9KPueB3qlJ9QO5mQ/o1x5Y/n nexora-deploy' \
  >> /home/deploy/.ssh/authorized_keys
chown deploy:deploy /home/deploy/.ssh/authorized_keys
chmod 0600 /home/deploy/.ssh/authorized_keys
```

Then check the host before the first release:

```bash
ssh -i ~/.ssh/nexora_deploy deploy@<host> 'sudo -n true && node -v && caddy version && pm2 -v && sudo ufw status'
```

The generated key is `/root/.ssh/nexora_deploy` (private, mode `600`) and
`/root/.ssh/nexora_deploy.pub`. `ship-busy.sh` uses it by default.

Backups run from `/etc/cron.d/nexora-backup` at 02:30 into `/var/backups/nexora`, keep
seven days, and call `/usr/local/bin/nexora-backup-offsite` last. That hook is a no-op
placeholder; replace its body with `rclone`/`restic`/`scp` to a second provider before
launch. A backup on the same disk does not survive a disk loss.

### Coexisting with Coolify

If the VPS already runs Coolify, its Traefik container publishes 80/443 and Coolify can
recreate it with `unless-stopped` — after which Caddy cannot bind. Stop it once and let
the guard keep it down:

```bash
docker update --restart=no coolify-proxy
docker stop coolify-proxy
sudo ./deploy/coolify-guard.sh --install
```

The guard runs every minute from `nexora-coolify-guard.timer`: it stops a resurrected
`coolify-proxy`, restarts Caddy if the proxy won the bind race, and adds a
`DOCKER-USER` drop for the panel port (default `8000`) so the Coolify UI is reachable
only from the host or an SSH tunnel (`ssh -L 8000:127.0.0.1:8000 user@host`). Do not use
Coolify's "Restart proxy" action on this host; the guard will stop it again, but the
site will flap in the meantime. Use `PANEL_PORT=` or `IFACE=` to override the defaults
when running the guard.

---

## 3. Capture and validate the edge config

`deploy/Caddyfile` is the template the bootstrap installs on a replacement host. The
Oracle host does **not** run Caddy: Coolify's Traefik v3.8 container owns 80/443 and
reads dynamic files from `/data/coolify/proxy/dynamic/`. Never edit the live
`five-apps.yaml`; staging is a separate new file. The template keeps the `www` → apex
301, immutable `/assets/*` caching, SPA fallback, `/healthz` and `/api/*` proxy. The API
block sets `Referrer-Policy: no-referrer` with Caddy's `defer` directive so the
site-wide header cannot overwrite it:

```caddyfile
handle @api {
	header {
		defer
		Referrer-Policy "no-referrer"
	}
	reverse_proxy {$NEXORA_UPSTREAM:127.0.0.1:3301}
}
```

On a host provisioned by the bootstrap the file is already installed and validated.
After any edit:

```bash
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy
```

For the Oracle Traefik edge, install the new staging file and confirm the provider
accepted it. Traefik watches the directory, so no restart is needed:

```bash
scp deploy/traefik/nexora-staging.yaml \
  "$SSH_TARGET:/data/coolify/proxy/dynamic/nexora-staging.yaml"
ssh "$SSH_TARGET" \
  'docker logs --tail 80 coolify-proxy 2>&1 | grep -Ei "nexora-staging|error"'
curl -fsS https://cloudbills.in/api/health
```

If Traefik logs a parse error, delete `nexora-staging.yaml`; the live router was never
edited. See [`deploy-oracle-staging.md`](deploy-oracle-staging.md) for the full safety,
firewall and rollback sequence.

---

## 4. Ship a release

Staging on the Oracle host (separate root, port and pm2 process; live keeps
`/root/nexora-busy` and port 3301):

```bash
SSH_TARGET=root@129.225.90.149 \
APP_ROOT=/srv/nexora-staging PORT=3302 PM2_APP=nexora-busy-staging \
ECOSYSTEM=deploy/ecosystem.staging.config.cjs HEALTH_HOST=127.0.0.1 \
  ./deploy/ship-busy.sh
```

The defaults in `ship-busy.sh` target the live instance (`APP_ROOT=/root/nexora-busy`,
`PORT=3301`, `PM2_APP=nexora-busy`), so do not run it without the staging overrides
unless you intend to replace live.

The script:

1. runs `npm run build`;
2. tars `dist/`, `server/`, `deploy/ecosystem.config.cjs` and `deploy/check-schema.mjs`
   (never `data/`);
3. uploads to a new `$APP_ROOT/releases/<UTC stamp>`;
4. installs server runtime dependencies;
5. copies the current SQLite database into `$APP_ROOT/backups/`;
6. flips the `current` symlink and restarts pm2 with `--update-env`;
7. polls `http://$HEALTH_HOST:$PORT/api/health` for up to 15 seconds and requires
   `"ok":true`;
8. runs `deploy/check-schema.mjs` against `$DB_FILE` and requires the verification
   columns and table.

A non-200 health answer or a missing column is a **failed deploy**: the script restores
the previous release, restarts it and exits non-zero. It keeps the last `KEEP_RELEASES`
releases (default 5). Set `DB_FILE` if `env.secrets` uses a database path other than
`$APP_ROOT/data/nexora-books.db`.

Add `HEALTH_URL=https://staging.nexorasoftwares.space/api/health` to also check the public
URL after the on-host gate passes:

```bash
SSH_TARGET=root@129.225.90.149 \
APP_ROOT=/srv/nexora-staging PORT=3302 PM2_APP=nexora-busy-staging \
HEALTH_HOST=127.0.0.1 \
HEALTH_URL=https://staging.nexorasoftwares.space/api/health \
  ./deploy/ship-busy.sh
```

Check what is running:

```bash
SSH_TARGET=root@129.225.90.149 \
APP_ROOT=/srv/nexora-staging PORT=3302 PM2_APP=nexora-busy-staging \
  ./deploy/ship-busy.sh --status
```

Do not run a release while another release is in flight. The symlink and pm2 restart are
not coordinated with a second ship.

---

## 5. Rollback

The gates roll back automatically. To roll back by hand, point `current` at the previous
release and restart:

```bash
ssh root@129.225.90.149 'readlink -f /srv/nexora-staging/current; ls -1d /srv/nexora-staging/releases/* | tail -5'
ssh root@129.225.90.149 \
  'ln -sfn /srv/nexora-staging/releases/<previous-stamp> /srv/nexora-staging/current && \
   pm2 startOrRestart /srv/nexora-staging/ecosystem.config.cjs --update-env && \
   curl -fsS http://127.0.0.1:3302/api/health'
```

The database is not part of a release, so a code rollback keeps the current books. A
schema migration is additive (`ALTER TABLE ... ADD COLUMN`) and older code ignores it.

If the bad release wrote data the older code cannot read, restore a database backup from
before the deploy — see below. That discards writes made after the backup.

---

## 6. Schema migrations

The self-hosted stack uses SQLite. `server/index.mjs` applies `server/schema.sql`
(`CREATE TABLE IF NOT EXISTS`) plus the additive `ALTER TABLE` statements at every boot,
so a fresh database already has `users.email_verified_at`, `password_resets.used_at` and
the `email_verifications` table. The deploy gate runs the same assertion:

```bash
node deploy/check-schema.mjs /srv/nexora-staging/data/nexora-books.db
# schema: ok (users, password_resets, email_verifications)
```

To prepare a fresh database before the first boot, apply the same file by hand (it is
idempotent) and check it:

```bash
sqlite3 /srv/nexora-staging/data/nexora-books.db < /srv/nexora-staging/current/server/schema.sql
node deploy/check-schema.mjs /srv/nexora-staging/data/nexora-books.db
```

The hosted Qoder cloud function uses PostgreSQL, not SQLite. Its schema is
`cloud/schema.sql` and must be applied by the platform (or by hand) once per environment:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f cloud/schema.sql
psql "$DATABASE_URL" -c '\d app.users' -c '\d app.email_verifications'
```

`cloud/schema.sql` is idempotent (`IF NOT EXISTS`); rerunning it after a release is safe.

---

## 7. SQLite backup and restore

Two backups exist: the pre-deploy copy in `$APP_ROOT/backups`, and the daily cron copy
in `/var/backups/nexora` (seven days, gzipped, consistent via `sqlite3 .backup`).

To take an additional copy by hand, use the online backup API rather than `cp`:

```bash
sqlite3 /srv/nexora-staging/data/nexora-books.db \
  ".backup '/var/backups/nexora/manual-$(date -u +%Y%m%d-%H%M%S).db'"
```

To restore, stop pm2, keep the current file as a safety copy, replace it, then start and
check health:

```bash
ssh root@129.225.90.149 \
  'set -e; \
   pm2 stop nexora-busy-staging; \
   cd /srv/nexora-staging; \
   cp data/nexora-books.db backups/pre-restore-$(date -u +%Y%m%d-%H%M%S).db; \
   cp /var/backups/nexora/<backup-file> data/nexora-books.db; \
   rm -f data/nexora-books.db-wal data/nexora-books.db-shm; \
   pm2 start nexora-busy-staging; \
   sleep 2; \
   curl -fsS http://127.0.0.1:3302/api/health'
```

`-wal`/`-shm` removal is only safe while pm2 is stopped and after the safety copy. Never
copy a live database file while the process is writing.

Off-host copies: the daily job calls `/usr/local/bin/nexora-backup-offsite <file>`; fill
in the hook so a disk loss does not take the only backup with it.

---

## 8. Post-deploy smoke test

```bash
BASE_URL=https://staging.nexorasoftwares.space ./scripts/smoke.sh
BASE_URL=http://127.0.0.1:3302 ./scripts/smoke.sh   # on-host, or through an SSH tunnel
```

It hits `/`, `/robots.txt`, `/sitemap.xml` and `/api/health`, checks the expected body
markers, reports each failing check and exits non-zero if any fail. Run it after every
deploy and after any edge change. Before DNS points at the staging host, tunnel the port:

```bash
ssh -N -L 3302:127.0.0.1:3302 root@129.225.90.149 &
BASE_URL=http://127.0.0.1:3302 ./scripts/smoke.sh
kill %1
```

---

## 9. Oracle staging instance

Staging runs on the same Oracle host as the live site but with its own root, database,
port and pm2 process. Nothing in this section writes to live files or restarts the live
process; live keeps `/root/nexora-busy` and port 3301.

| Item | Staging | Live (untouched) |
| --- | --- | --- |
| Root | `/srv/nexora-staging` | `/root/nexora-busy` |
| Release | `/srv/nexora-staging/releases/<UTC stamp>` + `current` | `/root/nexora-busy/current` |
| Database | `/srv/nexora-staging/data/nexora-books.db` | `/root/nexora-busy/data/nexora-books.db` |
| Env | `/srv/nexora-staging/env.secrets` | `/root/nexora-busy/env.secrets` |
| pm2 | `nexora-busy-staging` | `nexora-busy` |
| Listener | `0.0.0.0:3302` | `0.0.0.0:3301` |
| URL | `https://staging.nexorasoftwares.space` | `https://cloudbills.in` |

### 9.1 DNS

- [ ] Add `staging.nexorasoftwares.space A 129.225.90.149` (and remove any stale AAAA).
- [ ] If DNS is proxied by Cloudflare, either set the record to DNS-only or confirm ports
      80/443 reach the host so Traefik can complete the HTTP-01 challenge.
- [ ] Confirm with `dig +short staging.nexorasoftwares.space`.

### 9.2 Prepare the staging root

- [ ] Create `/srv/nexora-staging/{releases,data,logs,backups}` and copy
      `deploy/env.example` to `/srv/nexora-staging/env.secrets` (mode `600`).
- [ ] Set `PORT=3302`, `HOST=0.0.0.0`,
      `PUBLIC_DIR=/srv/nexora-staging/current/dist`,
      `DB_PATH=/srv/nexora-staging/data/nexora-books.db`,
      `APP_ORIGINS=https://staging.nexorasoftwares.space`,
      `DEMO_MODE=0`, `TRUST_PROXY=1`.
- [ ] Keep `PERMISSIONS_ENFORCE=0` and `PERMISSIONS_SHADOW=1` (the defaults) for this
      staging release.

### 9.3 First deploy

- [ ] Run the staging command from section 4 and confirm `health: ok` and `schema: ok`
      on `127.0.0.1:3302`.
- [ ] Allow `3302/tcp` from `10.0.0.0/8` in the host firewall and persist it; back up
      `/etc/iptables/rules.v4` and `/data/coolify/proxy/dynamic/` first.
- [ ] Install `deploy/traefik/nexora-staging.yaml` as a new file under
      `/data/coolify/proxy/dynamic/`; do not edit the live `five-apps.yaml`.
- [ ] Confirm Traefik loaded `nexora-staging-*` without errors and the live
      `cloudbills.in` page, health and certificate are unchanged.

### 9.4 Verify a staging release

- [ ] `readlink -f /srv/nexora-staging/current` and `ls -1 /srv/nexora-staging/releases`.
- [ ] Compare `sha256sum` of `dist/index.html` and `dist/assets/*.js` against the local
      build from the same commit; they must match.
- [ ] `curl -fsS https://staging.nexorasoftwares.space/api/health` and load the app over
      HTTPS in a browser (console clean, assets loaded from the new release).
- [ ] Run the browser suite against staging:
      `STAGING_URL=https://staging.nexorasoftwares.space npx playwright test -c playwright.staging.config.ts`.
- [ ] Collect a shadow sample (enforcement still off): `pm2 logs nexora-busy-staging
      --lines 200 --nostream | grep '\[permissions\]'` and
      `sqlite3 /srv/nexora-staging/data/nexora-books.db
      "select at, operator_id, action, required_json, would_deny from permission_decisions order by at desc limit 5;"`.

### 9.5 Rollback

Point `current` at the previous release and restart only the staging process (section 5).
Live code, data and pm2 state are never part of a staging rollback.

---

## 10. Quick reference

```bash
# local, production-shaped run
npm run build
npm ci --prefix server
PORT=3300 HOST=127.0.0.1 DB_PATH=./data/app.db PUBLIC_DIR=./dist \
APP_ORIGINS=http://127.0.0.1:3300 DEMO_MODE=0 TRUST_PROXY=0 node server/index.mjs

# browser suite (builds first; starts its own temp SQLite server)
npm run test:e2e

# provision, deploy, status, schema check, smoke
DEPLOY_PUBKEY="$(cat ~/.ssh/nexora_deploy.pub)" sudo -E ./deploy/bootstrap-host.sh
SSH_TARGET=root@129.225.90.149 APP_ROOT=/srv/nexora-staging PORT=3302 \
  PM2_APP=nexora-busy-staging ECOSYSTEM=deploy/ecosystem.staging.config.cjs \
  HEALTH_HOST=127.0.0.1 ./deploy/ship-busy.sh
SSH_TARGET=root@129.225.90.149 APP_ROOT=/srv/nexora-staging PORT=3302 \
  PM2_APP=nexora-busy-staging ./deploy/ship-busy.sh --status
node deploy/check-schema.mjs /srv/nexora-staging/data/nexora-books.db
BASE_URL=https://staging.nexorasoftwares.space ./scripts/smoke.sh
```

---

## 11. Troubleshooting

- **The edge serves 502**: the Node listener is not up. `pm2 logs nexora-busy-staging
  --lines 40` and `curl http://127.0.0.1:3302/api/health`.
- **Traefik cannot issue a certificate**: DNS does not point at this host yet, or port 80
  is blocked. Check the host firewall and `dig +short <domain>`.
- **Deploy fails the schema gate**: the database was created by an older release. Start
  the app once (it applies the additive ALTERs) or run the migration section, then ship
  again.
- **Forgot-password answers 503**: `NEXORA_SMTP_PASS` is empty, by design. Configure SMTP
  and restart pm2.
- **Backup job silent**: `/var/backups/nexora/backup.log` and
  `sudo -u deploy /usr/local/bin/nexora-backup`.

---

## 12. Production host: cloudbills.in on the Hostinger VPS

Host is Hostinger VPS `srv2208769` (189.72.183.121, Ubuntu 24.04), reached as root with
`~/.ssh/nexora_hostinger_deploy`. Coolify is on the box but this app is deliberately **not**
a Coolify service: plain docker compose joins the external `coolify` network so the existing
`coolify-proxy` (Traefik v3.8) fronts it with the same `letsencrypt` resolver. The VPS has
**no host Node binary**, so every check runs inside a container or over the public URL.

### 12.1 Layout

| Path | Role |
| --- | --- |
| `/srv/cloudbills/docker-compose.yml` | service, volume, Traefik labels (compose project `cloudbills`) |
| `/srv/cloudbills/.env` | mode `600`, real values; [`deploy/hostinger/env.example`](../deploy/hostinger/env.example) is the key list |
| `/srv/cloudbills/app/` | build context: `dist/`, `server/`, `deploy/` — no `node_modules`, the image installs them |
| `/srv/cloudbills/data/` | `nexora-books.db` plus `intake/`, bind-mounted; never part of a build |
| `/srv/cloudbills/backups/` | gzipped database + intake tarballs, 14 days |
| `/srv/cloudbills/backup.sh` | nightly job, root crontab `15 3 * * *` |
| `/srv/cloudbills/ship.sh` | build → gates → recreate → prune, with rollback |

The image (`node:24-bookworm-slim` + `tesseract-ocr` + `poppler-utils`, both needed by
document intake) installs server dependencies with `npm ci --omit=dev` in a layer **before**
the source `COPY`, so a code change does not reinstall them.

### 12.2 Ship a release

```bash
# 1. the gates, from qbot-tmp/
npm run test:server && npx tsc --noEmit && npm run build && npx vitest run src && npx playwright test

# 2. upload the bundle; old trees go first so hashed assets cannot pile up
ssh -i ~/.ssh/nexora_hostinger_deploy root@189.72.183.121 \
  'rm -rf /srv/cloudbills/app/dist /srv/cloudbills/app/server'
scp -q -i ~/.ssh/nexora_hostinger_deploy -r dist server deploy \
  root@189.72.183.121:/srv/cloudbills/app/

# 3. build, gate, roll back on failure (add HEALTH_URL=... to also gate the public URL)
ssh -i ~/.ssh/nexora_hostinger_deploy root@189.72.183.121 'bash /srv/cloudbills/ship.sh'
```

`ship.sh` tags the image that is currently serving as `cloudbills-app:rollback` before it
builds. After the recreate it requires `/api/health` green inside the container and
`deploy/check-schema.mjs` to pass, then prunes stamped images to the five newest. Either
failure restores `rollback` and recreates, so a bad bundle never stays live.

### 12.3 Edge, origins and the preview host

The compose labels define: router `cloudbills` (apex and www over https, `letsencrypt`),
middleware `cloudbills-www` (301 www → apex), `cloudbills-https` (scheme redirect) on router
`cloudbills-http`, and router `cloudbills-preview` for the `sslip.io` preview host used before
DNS. Non-GET requests whose `Origin` is not in `APP_ORIGINS` get `403 origin_forbidden`, so
every host the browser is really on must be listed there — and the preview entry plus its
router must be removed at cutover.

### 12.4 Placing or restoring a database

Stopping is not optional, and the sidecar files go with the database file:

```bash
ssh -i ~/.ssh/nexora_hostinger_deploy root@189.72.183.121 \
  'cd /srv/cloudbills && docker compose down && \
   cp data/nexora-books.db backups/pre-restore-$(date -u +%Y%m%d-%H%M%S).db && \
   gunzip -c backups/nexora-books-<stamp>.db.gz > data/nexora-books.db && \
   rm -f data/nexora-books.db-wal data/nexora-books.db-shm && docker compose up -d'
```

Leaving an old `-wal`/`-shm` beside a freshly installed database replays the previous pages,
and the app then serves the books it was supposed to replace.

Nightly backup takes a consistent snapshot with `VACUUM INTO` rather than `cp`, because the
app keeps writing while cron runs:

```bash
ssh -i ~/.ssh/nexora_hostinger_deploy root@189.72.183.121 '/srv/cloudbills/backup.sh'
```

The set is verified restorable: gunzip → `PRAGMA integrity_check` = `ok` → 8 users,
7 workspaces, 930 account masters. **Gap:** `backups/` sits on the same disk as `data/`, so a
disk loss takes both until an off-host copy is added.

### 12.5 Mail

The Poste server on this box relays reset and verification mail. The container dials the
docker gateway rather than the certificate name, so `NEXORA_SMTP_SERVERNAME` must name a SAN
Poste actually serves — `mail.nexorasoftwares.com` today, `mail.cloudbills.in` once DNS and
Poste's certificate cover it. With `NEXORA_SMTP_PASS` empty, `/api/password/forgot` answers
`503 mail_unavailable` on purpose. SPF, DKIM and DMARC for `cloudbills.in` have to be in DNS
or reset mail lands in junk no matter what the app reports.
