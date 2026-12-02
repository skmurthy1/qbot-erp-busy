# Deploying Nexora Books

This is the runbook for the self-hosted SPA + cloud API behind Caddy. It covers the
current Oracle Docker edge, the release script, the health gate and rollback, SQLite
backup/restore, the smoke test, and the Hostinger cutover.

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

On the host, `/root/nexora-busy/env.secrets` must exist with mode `600`. It carries the
runtime keys from [`.env.example`](../.env.example): `PORT`, `HOST`, `PUBLIC_DIR`,
`DB_PATH`, `APP_ORIGINS`, `NEXORA_SMTP_USER`, `NEXORA_SMTP_PASS`, `DEMO_MODE`,
`TRUST_PROXY` and `REQUIRE_EMAIL_VERIFICATION`.

`REQUIRE_EMAIL_VERIFICATION=1` blocks sign-in until the address is confirmed. Keep it
at `0` until SMTP is proven to deliver: registration would otherwise create accounts
whose confirmation mail never arrives. `TRUST_PROXY=1` is correct behind Caddy; per-IP
auth limits read the right-most `X-Forwarded-For` hop. Set it to `0` only if the Node
listener is reachable directly, so a caller cannot choose its own address.

`VITE_MARKETING_STUDIO` is read by Vite at build time, not by the Node process. Set it in
the shell that runs `npm run build`/the ship script; a copy in `env.secrets` does not
affect an already-built bundle.

Keep `DEMO_MODE=0` on any public host. With it off, the published demo OTP, console PIN
and seeded passwords are rejected.

The database lives at `/root/nexora-busy/data/nexora-books.db`, outside every release.
A deploy never uploads or replaces it.

---

## 2. Capture and validate the live Caddyfile

Caddy runs in Docker on the Oracle host, so the file inside the container is the source
of truth — not `deploy/Caddyfile`, which is a template.

```bash
export SSH_TARGET=root@129.225.90.149   # current example; verify DNS first
ssh "$SSH_TARGET" 'docker ps --format "{{.Names}}\t{{.Image}}"' | grep -i caddy
```

Capture the current file before changing anything:

```bash
ssh "$SSH_TARGET" 'docker exec <caddy-container> cat /etc/caddy/Caddyfile' > Caddyfile.live
```

Compare it with `deploy/Caddyfile`. The template keeps the `www` → apex 301, immutable
`/assets/*` caching, SPA fallback, `/healthz` and `/api/*` proxy. The API block sets
`Referrer-Policy: no-referrer` with Caddy's `defer` directive so the site-wide header
cannot overwrite it:

```caddyfile
handle @api {
	header {
		defer
		Referrer-Policy "no-referrer"
	}
	reverse_proxy {$NEXORA_UPSTREAM:172.17.0.1:3301}
}
```

Validate the template before it goes near production:

```bash
# If caddy is installed on the host:
caddy validate --config deploy/Caddyfile --adapter caddyfile

# Or inside the running container:
scp deploy/Caddyfile "$SSH_TARGET:/tmp/Caddyfile.next"
ssh "$SSH_TARGET" \
  'docker cp /tmp/Caddyfile.next <caddy-container>:/tmp/Caddyfile.next && \
   docker exec <caddy-container> caddy validate --config /tmp/Caddyfile.next --adapter caddyfile'
```

To apply, back up the live file inside the container first, then copy the validated file
and reload without restarting:

```bash
ssh "$SSH_TARGET" \
  'docker exec <caddy-container> cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak-$(date -u +%Y%m%d-%H%M%S) && \
   docker cp /tmp/Caddyfile.next <caddy-container>:/etc/caddy/Caddyfile && \
   docker exec <caddy-container> caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile'
```

Check the live page, the certificate chain, the console and the network tab (CSP,
referrer on `/api/*`). A Caddy validation failure or a reload error means stop; restore
`Caddyfile.bak-*` and reload again.

---

## 3. Ship a release

```bash
SSH_TARGET=root@129.225.90.149 ./deploy/ship-busy.sh
```

The script:

1. runs `npm run build`;
2. tars `dist/`, `server/` and `deploy/ecosystem.config.cjs` (never `data/`);
3. uploads to a new `/root/nexora-busy/releases/<UTC stamp>`;
4. installs server runtime dependencies;
5. copies the current SQLite database into `/root/nexora-busy/backups/`;
6. flips the `current` symlink and restarts pm2 with `--update-env`;
7. polls `http://172.17.0.1:$PORT/api/health` for up to 15 seconds and requires
   `"ok":true`.

A non-200 health answer is a **failed deploy**: the script restores the previous release,
restarts it and exits non-zero. It keeps the last `KEEP_RELEASES` releases (default 5).

Add `HEALTH_URL=https://nexorasoftwares.space/api/health` to make the script also check
the public URL after the on-host gate passes:

```bash
SSH_TARGET=root@129.225.90.149 \
HEALTH_URL=https://nexorasoftwares.space/api/health \
./deploy/ship-busy.sh
```

Check what is running:

```bash
SSH_TARGET=root@129.225.90.149 ./deploy/ship-busy.sh --status
```

Do not run a release while another release is in flight. The symlink and pm2 restart are
not coordinated with a second ship.

---

## 4. Rollback

The health gate rolls back automatically. To roll back by hand, point `current` at the
previous release and restart:

```bash
ssh "$SSH_TARGET" 'readlink -f /root/nexora-busy/current; ls -1d /root/nexora-busy/releases/* | tail -5'
ssh "$SSH_TARGET" \
  'ln -sfn /root/nexora-busy/releases/<previous-stamp> /root/nexora-busy/current && \
   pm2 startOrRestart /root/nexora-busy/ecosystem.config.cjs --update-env && \
   curl -fsS http://172.17.0.1:3301/api/health'
```

The database is not part of a release, so a code rollback keeps the current books. A
schema migration is additive (`ALTER TABLE ... ADD COLUMN`) and older code ignores it.

If the bad release wrote data the older code cannot read, restore a database backup from
before the deploy — see below. That discards writes made after the backup.

---

## 5. SQLite backup and restore

Every ship copies the database before flipping the symlink. To take an additional
consistent copy, stop the process first:

```bash
ssh "$SSH_TARGET" \
  'pm2 stop nexora-busy && \
   mkdir -p /root/nexora-busy/backups && \
   cp /root/nexora-busy/data/nexora-books.db \
      /root/nexora-busy/backups/nexora-books-manual-$(date -u +%Y%m%d-%H%M%S).db && \
   pm2 start nexora-busy'
```

To restore, stop pm2, keep the current file as a safety copy, replace it, then start and
check health:

```bash
ssh "$SSH_TARGET" \
  'set -e; \
   pm2 stop nexora-busy; \
   cd /root/nexora-busy; \
   cp data/nexora-books.db backups/pre-restore-$(date -u +%Y%m%d-%H%M%S).db; \
   cp backups/<backup-file>.db data/nexora-books.db; \
   rm -f data/nexora-books.db-wal data/nexora-books.db-shm; \
   pm2 start nexora-busy; \
   sleep 2; \
   curl -fsS http://172.17.0.1:3301/api/health'
```

`-wal`/`-shm` removal is only safe while pm2 is stopped and after the safety copy. Never
copy a live database file while the process is writing.

Off-host copies: pull the backup with `scp` and store it outside the VPS. A backup on
the same disk does not survive a disk loss.

---

## 6. Post-deploy smoke test

```bash
BASE_URL=https://nexorasoftwares.space ./scripts/smoke.sh
BASE_URL=http://172.17.0.1:3301 ./scripts/smoke.sh   # on-host, before DNS or Caddy
```

It hits `/`, `/robots.txt`, `/sitemap.xml` and `/api/health`, checks the expected body
markers, reports each failing check and exits non-zero if any fail. Run it after every
deploy and after any Caddy change.

---

## 7. Hostinger cutover checklist

The Hostinger VPS is provisioned but not serving the app. Treat the cutover as a
single-writer move: one host owns the SQLite database at a time.

- [ ] Lower DNS TTL for `nexorasoftwares.space` and `www` 24 hours ahead.
- [ ] Provision Node 22, Docker, Caddy and pm2 on the Hostinger host.
- [ ] Create `/root/nexora-busy`, `/root/nexora-busy/data`, `/root/nexora-busy/backups`
      and `/root/nexora-busy/logs`.
- [ ] Install `env.secrets` (mode `600`) with production `APP_ORIGINS`, `DEMO_MODE=0`
      and SMTP credentials. Confirm `VITE_MARKETING_STUDIO` at build time.
- [ ] Deploy once with `SSH_TARGET=root@189.72.183.121 ./deploy/ship-busy.sh`.
- [ ] Start from an empty database or copy the Oracle backup with the Oracle process
      stopped; do not let both hosts write separate books.
- [ ] Put the validated Caddyfile in the Hostinger Caddy container, with
      `NEXORA_DOMAIN` and `NEXORA_UPSTREAM` set for that host.
- [ ] Verify `curl -fsS http://172.17.0.1:3301/api/health` on the host.
- [ ] Point DNS A/AAAA at Hostinger. Keep the Oracle record available for rollback.
- [ ] Verify `https://nexorasoftwares.space` and `https://www.nexorasoftwares.space`
      (www 301s to apex), certificate issuance, HSTS, and `Referrer-Policy: no-referrer`
      on `/api/*`.
- [ ] Run `BASE_URL=https://nexorasoftwares.space ./scripts/smoke.sh`.
- [ ] Sign up, sign out, sign in, create a voucher, export JSON, and request a password
      reset on the public host.
- [ ] Confirm reset mail arrives. Without `NEXORA_SMTP_PASS`, forgot-password answers
      `503 mail_unavailable` for every account and logs `smtp_not_configured`; this is
      expected and must be decided explicitly before launch.
- [ ] Watch pm2 logs and `/api/health` for at least one PM2 restart cycle.
- [ ] Only after the new host is healthy, stop pm2 on Oracle so there is one writer.
- [ ] Raise DNS TTL back after the cutover is stable.

Rollback during cutover: point DNS back to Oracle and restart its pm2 process. If
Hostinger accepted writes, decide which database is authoritative before restoring —
there is no automatic merge.

---

## 8. Quick reference

```bash
# local, production-shaped run
npm run build
npm ci --prefix server
PORT=3300 HOST=127.0.0.1 DB_PATH=./data/app.db PUBLIC_DIR=./dist \
APP_ORIGINS=http://127.0.0.1:3300 DEMO_MODE=0 TRUST_PROXY=0 node server/index.mjs

# browser suite (builds first; starts its own temp SQLite server)
npm run test:e2e

# deploy, status, smoke
SSH_TARGET=root@host ./deploy/ship-busy.sh
SSH_TARGET=root@host ./deploy/ship-busy.sh --status
BASE_URL=https://nexorasoftwares.space ./scripts/smoke.sh
```
