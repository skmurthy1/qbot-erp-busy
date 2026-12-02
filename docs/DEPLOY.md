# Deploying Nexora Books

This is the runbook for the self-hosted SPA + cloud API behind Caddy. It covers host
provisioning, the release script, the health and schema gates, rollback, SQLite
backup/restore, the smoke test, and the staged move from Oracle to the Hostinger VPS.

The deploy target is never stored in the repository. Pass `SSH_TARGET` for every run.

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

The host runtime reads `/srv/nexora/env.secrets` (mode `600`, owner `deploy`), created
from [`deploy/env.example`](../deploy/env.example). It carries `PORT`, `HOST`,
`PUBLIC_DIR`, `DB_PATH`, `APP_ORIGINS`, `NEXORA_SMTP_USER`, `NEXORA_SMTP_PASS`,
`DEMO_MODE`, `REQUIRE_EMAIL_VERIFICATION` and `TRUST_PROXY`.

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

The database lives at `/srv/nexora/data/nexora-books.db`, outside every release. A deploy
never uploads or replaces it.

---

## 2. Provision the Hostinger host

`deploy/bootstrap-hostinger.sh` is idempotent and targets Ubuntu 24.04. Run it once as
root, with root or sudo SSH access:

```bash
DEPLOY_PUBKEY="$(cat ~/.ssh/nexora_deploy.pub)" \
  sudo -E ./deploy/bootstrap-hostinger.sh
```

It installs Node 22, Caddy, pm2, `sqlite3`, `ufw` and `logrotate`; creates the non-root
`deploy` user with sudo and the supplied public key; opens `22/80/443`; creates
`/srv/nexora/{releases,current,data,logs}`; installs `deploy/Caddyfile` with
`NEXORA_ROOT=/srv/nexora/current` and `NEXORA_UPSTREAM=127.0.0.1:3301`; adds logrotate
rules; and installs a daily SQLite backup.

If the key was not passed, add it as root on the VPS (the script created the account):

```bash
install -d -m 0700 -o deploy -g deploy /home/deploy/.ssh
echo 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHPxC4Wp4tKvDdVtXiBT9KPueB3qlJ9QO5mQ/o1x5Y/n nexora-deploy' \
  >> /home/deploy/.ssh/authorized_keys
chown deploy:deploy /home/deploy/.ssh/authorized_keys
chmod 0600 /home/deploy/.ssh/authorized_keys
```

Then check the host before the first release:

```bash
ssh -i ~/.ssh/nexora_deploy deploy@<vps-ip> 'sudo -n true && node -v && caddy version && pm2 -v && sudo ufw status'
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

## 3. Capture and validate the live Caddyfile

`deploy/Caddyfile` is the template the bootstrap installs on the new host. On the Oracle
host Caddy runs in Docker, so the file inside the container is the source of truth there
— capture it before changing anything:

```bash
export SSH_TARGET=root@129.225.90.149   # current example; verify DNS first
ssh "$SSH_TARGET" 'docker ps --format "{{.Names}}\t{{.Image}}"' | grep -i caddy
ssh "$SSH_TARGET" 'docker exec <caddy-container> cat /etc/caddy/Caddyfile' > Caddyfile.live
```

The template keeps the `www` → apex 301, immutable `/assets/*` caching, SPA fallback,
`/healthz` and `/api/*` proxy. The API block sets `Referrer-Policy: no-referrer` with
Caddy's `defer` directive so the site-wide header cannot overwrite it:

```caddyfile
handle @api {
	header {
		defer
		Referrer-Policy "no-referrer"
	}
	reverse_proxy {$NEXORA_UPSTREAM:127.0.0.1:3301}
}
```

On the provisioned Hostinger host the bootstrap has already installed and validated it.
After any edit:

```bash
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy
```

For the Oracle Docker edge, validate inside the running container before reloading:

```bash
scp deploy/Caddyfile "$SSH_TARGET:/tmp/Caddyfile.next"
ssh "$SSH_TARGET" \
  'docker cp /tmp/Caddyfile.next <caddy-container>:/tmp/Caddyfile.next && \
   docker exec <caddy-container> caddy validate --config /tmp/Caddyfile.next --adapter caddyfile'
```

A validation failure means stop; restore `Caddyfile.bak-*` and reload again.

---

## 4. Ship a release

On the Hostinger host:

```bash
SSH_TARGET=deploy@<vps-ip> \
APP_ROOT=/srv/nexora \
SSH_KEY=~/.ssh/nexora_deploy \
HEALTH_HOST=127.0.0.1 \
./deploy/ship-busy.sh
```

On the Oracle host (existing conventions, Caddy in Docker):

```bash
SSH_TARGET=root@129.225.90.149 ./deploy/ship-busy.sh
```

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

Add `HEALTH_URL=https://nexorasoftwares.space/api/health` to also check the public URL
after the on-host gate passes:

```bash
SSH_TARGET=deploy@<vps-ip> APP_ROOT=/srv/nexora HEALTH_HOST=127.0.0.1 \
HEALTH_URL=https://nexorasoftwares.space/api/health \
./deploy/ship-busy.sh
```

Check what is running:

```bash
SSH_TARGET=deploy@<vps-ip> APP_ROOT=/srv/nexora HEALTH_HOST=127.0.0.1 \
  ./deploy/ship-busy.sh --status
```

Do not run a release while another release is in flight. The symlink and pm2 restart are
not coordinated with a second ship.

---

## 5. Rollback

The gates roll back automatically. To roll back by hand, point `current` at the previous
release and restart:

```bash
ssh deploy@<vps-ip> 'readlink -f /srv/nexora/current; ls -1d /srv/nexora/releases/* | tail -5'
ssh deploy@<vps-ip> \
  'ln -sfn /srv/nexora/releases/<previous-stamp> /srv/nexora/current && \
   pm2 startOrRestart /srv/nexora/ecosystem.config.cjs --update-env && \
   curl -fsS http://127.0.0.1:3301/api/health'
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
node deploy/check-schema.mjs /srv/nexora/data/nexora-books.db
# schema: ok (users, password_resets, email_verifications)
```

To prepare a fresh database before the first boot, apply the same file by hand (it is
idempotent) and check it:

```bash
sudo -u deploy sh -c \
  'sqlite3 /srv/nexora/data/nexora-books.db < /srv/nexora/current/server/schema.sql'
node deploy/check-schema.mjs /srv/nexora/data/nexora-books.db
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

Two backups exist: the pre-deploy copy in `/srv/nexora/backups`, and the daily cron copy
in `/var/backups/nexora` (seven days, gzipped, consistent via `sqlite3 .backup`).

To take an additional copy by hand, use the online backup API rather than `cp`:

```bash
sudo -u deploy sqlite3 /srv/nexora/data/nexora-books.db \
  ".backup '/var/backups/nexora/manual-$(date -u +%Y%m%d-%H%M%S).db'"
```

To restore, stop pm2, keep the current file as a safety copy, replace it, then start and
check health:

```bash
ssh deploy@<vps-ip> \
  'set -e; \
   pm2 stop nexora-busy; \
   cd /srv/nexora; \
   cp data/nexora-books.db backups/pre-restore-$(date -u +%Y%m%d-%H%M%S).db; \
   cp /var/backups/nexora/<backup-file> data/nexora-books.db; \
   rm -f data/nexora-books.db-wal data/nexora-books.db-shm; \
   pm2 start nexora-busy; \
   sleep 2; \
   curl -fsS http://127.0.0.1:3301/api/health'
```

`-wal`/`-shm` removal is only safe while pm2 is stopped and after the safety copy. Never
copy a live database file while the process is writing.

Off-host copies: the daily job calls `/usr/local/bin/nexora-backup-offsite <file>`; fill
in the hook so a disk loss does not take the only backup with it.

---

## 8. Post-deploy smoke test

```bash
BASE_URL=https://nexorasoftwares.space ./scripts/smoke.sh
BASE_URL=http://127.0.0.1:3301 ./scripts/smoke.sh   # on-host, or through an SSH tunnel
```

It hits `/`, `/robots.txt`, `/sitemap.xml` and `/api/health`, checks the expected body
markers, reports each failing check and exits non-zero if any fail. Run it after every
deploy and after any Caddy change. Before DNS points at the new host, tunnel the port:

```bash
ssh -N -L 3301:127.0.0.1:3301 deploy@<vps-ip> &
BASE_URL=http://127.0.0.1:3301 ./scripts/smoke.sh
kill %1
```

---

## 9. Staging plan and DNS cutover

Treat the move as a single-writer handover: one host owns the SQLite database at a time.
The Oracle host stays intact as a fallback for 48 hours but must not accept writes after
the switch.

### 9.1 Prepare (T-2 days)

- [ ] Lower DNS TTL for `nexorasoftwares.space` and `www` to 300 seconds, 24–48 hours
      before the switch.
- [ ] Provision the VPS with `deploy/bootstrap-hostinger.sh` (section 2) and confirm
      `deploy/Caddyfile` is installed and validates.
- [ ] Fill `/srv/nexora/env.secrets`: production `APP_ORIGINS`, `DEMO_MODE=0`, SMTP
      credentials, `TRUST_PROXY=1`, `REQUIRE_EMAIL_VERIFICATION=0`.
- [ ] Decide the database: either start empty or copy the Oracle backup while the Oracle
      process is stopped. Never let both hosts write separate books.
- [ ] Run `npm run typecheck && npm test && npm run test:cloud && npm run test:server &&
      npm run build` on the commit being shipped.

### 9.2 First deploy on the VPS (before DNS)

- [ ] `SSH_TARGET=deploy@<vps-ip> APP_ROOT=/srv/nexora SSH_KEY=~/.ssh/nexora_deploy
      HEALTH_HOST=127.0.0.1 ./deploy/ship-busy.sh`
- [ ] Confirm the on-host gate printed `health: ok` and `schema: ok`.
- [ ] Confirm `deploy/Caddyfile` is installed at `/etc/caddy/Caddyfile` and validates.
- [ ] Smoke the Node listener through an SSH tunnel (section 8).
- [ ] If copying the Oracle database, stop Oracle pm2 first, take a `.backup`, copy it to
      `/srv/nexora/data/nexora-books.db`, and run `check-schema.mjs` before restarting
      anything.

### 9.3 Cut over

- [ ] Switch the A records for apex and `www` to the Hostinger IP; remove stale AAAA
      records. Keep the old values at hand.
- [ ] Watch certificate issuance: `sudo journalctl -u caddy -f` and
      `curl -sSI https://nexorasoftwares.space`.
- [ ] Verify `https://nexorasoftwares.space` and `https://www.nexorasoftwares.space`
      (www 301s to apex), HSTS, cache headers on `/assets/*`, and
      `Referrer-Policy: no-referrer` on `/api/*`.
- [ ] `BASE_URL=https://nexorasoftwares.space ./scripts/smoke.sh`.
- [ ] Sign up, sign in, create a voucher, export JSON, and request a password reset on
      the public host.
- [ ] Confirm reset mail arrives. Without `NEXORA_SMTP_PASS`, forgot-password answers
      `503 mail_unavailable` for every account and logs `smtp_not_configured`; that is
      expected and must be decided explicitly before launch. Only after a real message
      arrives should `REQUIRE_EMAIL_VERIFICATION=1` be considered.
- [ ] Check `/api/health`, pm2 logs and the daily backup for one full cycle.

### 9.4 Keep the fallback, then retire Oracle

- [ ] At cutover, stop pm2 on Oracle (`pm2 stop nexora-busy && pm2 save`) so there is one
      writer. Leave its files and database untouched.
- [ ] Keep Oracle stopped but intact for 48 hours. If the new host fails, point DNS back,
      restart Oracle pm2, and accept that writes made on the VPS after cutover are not in
      its database — decide which side is authoritative before restoring anything.
- [ ] After 48 stable hours, take a final VPS backup, decommission Oracle, and raise the
      DNS TTL back to its normal value.

Rollback during cutover: restore the previous A records, wait for the TTL, confirm Oracle
answers `/api/health`, and restart its pm2 process. There is no automatic database merge.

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
DEPLOY_PUBKEY="$(cat ~/.ssh/nexora_deploy.pub)" sudo -E ./deploy/bootstrap-hostinger.sh
SSH_TARGET=deploy@<vps-ip> APP_ROOT=/srv/nexora SSH_KEY=~/.ssh/nexora_deploy \
HEALTH_HOST=127.0.0.1 ./deploy/ship-busy.sh
SSH_TARGET=deploy@<vps-ip> APP_ROOT=/srv/nexora HEALTH_HOST=127.0.0.1 \
  ./deploy/ship-busy.sh --status
node deploy/check-schema.mjs /srv/nexora/data/nexora-books.db
BASE_URL=https://nexorasoftwares.space ./scripts/smoke.sh
```

---

## 11. Troubleshooting

- **Caddy serves 502**: the Node listener is not up. `pm2 logs nexora-busy --lines 40`
  and `curl http://127.0.0.1:3301/api/health`.
- **Caddy cannot issue a certificate**: DNS does not point at this host yet, or port 80
  is blocked. Check `ufw status` and `dig +short <domain>`.
- **Deploy fails the schema gate**: the database was created by an older release. Start
  the app once (it applies the additive ALTERs) or run the migration section, then ship
  again.
- **Forgot-password answers 503**: `NEXORA_SMTP_PASS` is empty, by design. Configure SMTP
  and restart pm2.
- **Backup job silent**: `/var/backups/nexora/backup.log` and
  `sudo -u deploy /usr/local/bin/nexora-backup`.
