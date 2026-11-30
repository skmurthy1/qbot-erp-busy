# Deploying Nexora Books to AWS — Lightsail runbook

Target: the Next.js 16 app in this folder (`nexora-books`), not the static
`.qoder.website` walkthrough. One server, one persistent disk, HTTPS in front,
release-per-deploy with automatic rollback.

---

## Why this shape, and not "serverless"

`src/db/index.ts` opens `better-sqlite3` at `NEXORA_DB_PATH` (default
`path.join(process.cwd(), 'data', 'nexora.db')`) in WAL mode, and `next.config.ts`
keeps it as a `serverExternalPackages` native module. That means:

* **Amplify Hosting, Lambda, App Runner are out.** No persistent writable disk,
  and a native module compiled for linux/x64 cannot be assumed in a Lambda
  runtime anyway.
* **A real server with a disk is in.** Lightsail is the cheapest way to get one
  with a fixed bill.
* **The database is a file, so it must live outside the release tree.** Releases
  carry **no** `data` directory; pm2 passes `NEXORA_DB_PATH=$APP_ROOT/data/nexora.db`
  at runtime (see `deploy/ecosystem.config.js`). Deploys and rollbacks can
  therefore never touch client books. A release-local `data` symlink is not used:
  Turbopack's whole-project trace follows it outside the release root and aborts
  the build once the app imports static assets.

Read the downtime section at the end before you promise a client "zero".

---

## 0. Where it actually runs (first deployment, 2026-11-29)

The first live box is not Lightsail: it is a **Hostinger VPS (Ubuntu) at
`189.72.183.121`**, running as `root`, sharing the machine with an existing
WordPress site behind **Caddy in Docker**. Lightsail remains a valid target; the
kit only needs the values below changed.

| Setting | Value used |
|---|---|
| `SSH_TARGET` | `root@189.72.183.121` by SSH key (password login disabled afterwards) |
| `APP_ROOT` | `/root/nexora` (releases, `current` symlink, shared `data/`, `backups/`, `logs/`) |
| `SKIP_NGINX` | `1` — nginx is **not** installed; Caddy already owns 80/443 |
| `APP_BIND_HOST` | `172.17.0.1` — the app binds only the docker0 bridge, never a public interface |
| `DOMAIN` | `nexorasoftwares.online` (primary, apex + `www`); `189-72-183-121.sslip.io` stays as a fallback hostname |

With `SKIP_NGINX=1` the bootstrap installs Node 24, pm2, swap, the backup cron
and the restore helper, but leaves the web server alone. The reverse proxy is a
site block in the existing Caddy container:

```caddyfile
189-72-183-121.sslip.io {
  header {
    Strict-Transport-Security "max-age=31536000; includeSubDomains"
    X-Content-Type-Options "nosniff"
    Referrer-Policy "same-origin"
  }
  reverse_proxy host.docker.internal:3000
}
```

`host.docker.internal` is mapped to the bridge gateway via
`extra_hosts: ["host.docker.internal:host-gateway"]` in that container's
`docker-compose.yml`. **Edit the compose file, not only the live Caddyfile** —
the compose command regenerates the Caddyfile on container recreate.

Consequences to keep in mind on this box:

* TLS certificates are Caddy's job. There is no certbot, no nginx site file, and
  the `ssl_*` lines in `deploy/nginx-nexora.conf` are irrelevant here.
* The app listens on `172.17.0.1:3000`; `curl http://189.72.183.121:3000` from
  outside must fail. The only public entry is 443 (and 80 for ACME redirects).
* `next build` opens the DB path and can leave a zero-byte `nexora.db` behind.
  `remote-deploy.sh` therefore treats "file exists but has no tables" as empty
  and runs `db:push`; it never pushes into a database that already has tables.

---

## 1. Account, once

1. Sign in to the AWS Console. **Billing → Budgets → create a $25 monthly
   alert** to your email. This is the single most useful step in this document.
2. Do not use the root user day to day. Add an IAM user with `LightsailFullAccess`
   and store its own access key only if you later enable S3 backups.
3. Pick **Asia Pacific (Mumbai) `ap-south-1`**. Client accounting data staying in
   India is a feature, and latency for a CA desk matters.

## 2. Create the instance

Lightsail console (switch region to Mumbai first) → **Create instance**:

| Setting | Value |
|---|---|
| Platform | Linux/Unix → **Ubuntu 24.04 LTS** |
| Plan | **2 GB RAM / 2 vCPU / 60 GB SSD — $10/mo** (use $20 if you want build headroom) |
| Key pair | Create new, name it `Nexora`, **download the `.pem` now** |
| Name | `nexora-books` |

Then, on that instance:

* **Networking → Create static IP** and attach it. Without this the public IP
  changes on every reboot and your DNS silently points at somebody else.
* **Networking → Firewall**: open TCP **80** and **443**. Set TCP **22** to your
  own IP range, not `Any IPv4`.

Put the key where the scripts expect it:

```bash
mkdir -p ~/.ssh && cp ~/Downloads/Nexora.pem ~/.ssh/Nexora.pem
chmod 600 ~/.ssh/Nexora.pem
ssh -i ~/.ssh/Nexora.pem ubuntu@<static-ip>   # should land on the box
```

## 3. Domain

At your registrar (or Route 53) create an **A record** for
`books.yourdomain.in` → the static IP. Wait for it to resolve:

```bash
dig +short books.yourdomain.in
```

## 4. Tell the kit what you chose

Edit **`deploy/config.sh`** — it is the only file with your details in it:
`DOMAIN`, `SSH_TARGET`, `SSH_KEY`, `S3_BUCKET` (optional), `REGION`.

## 5. Bootstrap the server (once)

```bash
cd "D:/coder/ERP TALLY NEW COMMAND/nexora-books"
./deploy/ship.sh --bootstrap
```

Installs Node 24, nginx, pm2, sqlite3, a 2 GB swapfile (the Next build does not
fit in 2 GB alone), the nginx site, the hourly backup cron, and pm2-on-boot.
Idempotent — re-run it if it stops halfway.

Then the certificate:

```bash
ssh -i ~/.ssh/Nexora.pem ubuntu@<static-ip>
sudo certbot --nginx -d books.yourdomain.in --agree-tos -m you@yourdomain.in --redirect
```

Or skip certbot and use **Lightsail's managed TLS** on a load balancer — in that
case terminate TLS at the balancer and keep this nginx site on plain HTTP.
`nginx-nexora.conf` deliberately contains no `ssl_certificate` lines, so the
bootstrap works before a certificate exists; certbot adds the 443 listener.

## 6. First deploy, schema, and the first login

```bash
./deploy/ship.sh          # packs source, builds on the box, health-checks, flips over
```

`remote-deploy.sh` runs `npm run db:push` **only when `data/nexora.db` does not
exist**. It never runs it against a populated database, because
`drizzle-kit push --force` can drop columns.

Now decide what the box is for:

* **Demo/pilot books** — seed them:
  ```bash
  ssh -i ~/.ssh/Nexora.pem ubuntu@<static-ip>
  cd ~/nexora/current && npm run db:seed
  cat seed-credentials.txt        # the generated passwords
  ```
  Immediately change the CA admin password, then **delete that file from the
  server**:
  ```bash
  shred -u seed-credentials.txt
  ```
  (`scripts/rotate-credentials.ts` is the intended path for that.)
* **A real practice** — do not ship the seeded demo users into production.
  Create the CA admin and each firm user deliberately, and set the firm's
  `booksBeginFrom` to the client's actual transition date.

Verify in a browser at `https://books.yourdomain.in`:

1. Login works and the padlock is real (DevTools → Application → Cookies:
   `Secure`, `HttpOnly`, `SameSite=Lax` — `secure:true` only appears because
   `NODE_ENV=production` is set in `deploy/ecosystem.config.js`).
2. Open a company → **Trial balance**: Dr total = Cr total, difference 0.
3. Open **GST returns** for a period → the GSTR-1 total equals the sum of its
   section rows, and the 3B payable matches the invoice tax on screen.
4. `curl -I https://books.yourdomain.in` from anywhere → 200/302, and
   `curl -I http://books.yourdomain.in` → 301 to https.
5. **Confirm the app is not reachable directly** — `next start` defaults to
   binding `0.0.0.0`, and `HOSTNAME` is not an env fallback in Next 16, which is
   why `ecosystem.config.js` calls the binary with `-H 127.0.0.1`:
   ```bash
   ss -ltnp | grep 3000        # must read 127.0.0.1:3000, never 0.0.0.0:3000
   curl -s -o /dev/null -w '%{http_code}\n' http://<static-ip>:3000/   # must fail
   ```

## 7. Credential mail (Gmail SMTP)

The CA console emails each one-time password as it is issued, from the Gmail
account in `NEXORA_SMTP_USER`. The credential is a 16-character **app password**
(Google account → Security → 2-Step Verification → App passwords), never the
account password.

It lives in `$APP_ROOT/env.secrets`, beside `releases/` — not inside a release,
because every ship replaces the release directory wholesale:

```bash
umask 077
printf 'NEXORA_SMTP_USER=skmurthy1@gmail.com\nNEXORA_SMTP_PASS=abcdefghijklmnop\n' \
  > "$APP_ROOT/env.secrets"
chmod 600 "$APP_ROOT/env.secrets"
./deploy/ship.sh        # deploy/ecosystem.config.js reads the file into pm2's env
```

`ecosystem.config.js` parses that file (KEY=VALUE lines) into the pm2 `env`, so
`NEXORA_SMTP_PASS` reaches the Next process without ever being in git, in a
release, or on a command line visible in `ps`. With the file absent or the
password empty the mailer reports "email is not configured" on the one-time
screen and issuing a login still works — mail is a hand-off, not a dependency.

Check it after a deploy without sending anything to a client:

```bash
pm2 env 0 | grep -c NEXORA_SMTP_PASS   # 1 means the secret reached the process
```

Then reset a test account in **Users & access**; the one-time screen shows
"emailed to …" next to the password, and the message lands in that inbox.

## 8. Backups — the part that actually buys uptime

Already installed by bootstrap: hourly, integrity-checked, on-box copies in
`~/nexora/backups`, 7-day rotation, and `latest.txt` pointing at the newest good
one.

Add off-box copies (recommended): set `S3_BUCKET` in `config.sh`, create the
bucket in Mumbai with **Block public access ON**, SSE-KMS, and a lifecycle rule
expiring non-current versions after 30 days. Give the box an IAM role (or an
access key in `~/.aws/credentials`, `chmod 600`) scoped to
`s3:PutObject`/`s3:GetObject` on that prefix only.

Also enable **Lightsail disk snapshots** (Disks → Create snapshot), weekly, keep
4. That survives a destroyed instance, which an S3 db file does not.

**Do the drill before you need it:**

```bash
nexora-restore.sh                       # newest backup
```
It stops the app, parks the live database under `data/pre-restore-<stamp>`,
restores, integrity-checks, restarts, and tells you what to verify as a CA.
Do it once now, and once a quarter.

## 9. Day-2 deploys

```bash
./deploy/ship.sh                 # build new release → health check → flip → prune
./deploy/ship.sh --status        # what is live, pm2 state, disk, recent backups
```

If a deploy is bad, `remote-deploy.sh` has already rolled itself back and said
so. Manual version: `bash ~/nexora/deploy/rollback.sh` — seconds, no rebuild.

## 10. Watching it

```bash
pm2 ls; pm2 logs nexora --lines 100
df -h / ; free -h                      # disk and memory
sqlite3 ~/nexora/data/nexora.db 'PRAGMA integrity_check;'
tail -5 ~/nexora/logs/backup.log
```

Enable Lightsail **metrics** (CPU/network) and an HTTPS health check on the
domain. Turn on log rotation for `~/nexora/logs/*.log` if you keep the box long.

## 11. What "zero downtime" honestly means here

| Operation | Real impact today |
|---|---|
| Deploy | ~1–4 s dropped requests (one process restart). Build happens first, so bad builds never go live. |
| `pm2 reload` / rollback | seconds |
| Instance stop/reboot | minutes |
| Disk or AZ failure | **outage until you restore from a snapshot/S3 onto a new box** — plan 15–30 min |
| SQLite on a shared filesystem (EFS) | do not. WAL locking over NFS corrupts databases. |

To get literal zero downtime you must move the data off the local disk:

1. **RDS PostgreSQL** (Multi-AZ or Aurora). `src/db/schema.ts` was written to
   stay Postgres-portable, so the schema is the easy part.
2. **The real work is the sync API.** `drizzle-orm/better-sqlite3` is
   synchronous and the code leans on it — `voucherService.ts:563` runs sync
   transactions, `verifyAuditChain()` is sync, `ca/audit/page.tsx:66` wraps it
   to look async. Moving to `drizzle-orm/node-postgres` makes all of that async
   and touches every service, route and test. Multi-day, not a config change.
3. Then **ECS Fargate (2 tasks) + ALB + CodeDeploy blue/green**, S3 for backup
   bundles, Secrets Manager for the DSN. That is genuinely zero-downtime and
   survives a node death.

Rule of thumb: **Lightsail for the pilot and your own practice; the RDS/ECS
port the day a client's statutory books must survive a failed instance.**

## 12. Cost

| Item | Monthly |
|---|---|
| Lightsail 2 GB instance + static IP | **$10** |
| Lightsail disk snapshots (4) | ~$1 |
| S3 backup storage (~1 GB, Glacier-ish lifecycle) | ~$0.03 |
| Route 53 hosted zone | $0.50 |
| Certificate | $0 (Let's Encrypt / Lightsail managed TLS) |
| **Path A total** | **≈ $12** |
| Path B: RDS t4g.micro Multi-AZ + 2 Fargate tasks + ALB | ≈ $90–180 |

## 13. Security notes specific to this app

* **There are no GSTN credentials anywhere** — R1 prepares and exports returns,
  the CA files on the portal. Nothing to store, nothing to leak. Keep it that way.
* `data/` is `chmod 700`; the app user owns it. Never serve it through nginx.
* `seed-credentials.txt` is gitignored and must not survive on the server.
* The tarball excludes `node_modules`, `.next`, `data`, `backups`, `.env*`,
  `*.log` and `seed-credentials.txt` — check `deploy/ship.sh` before adding new
  secrets. (`backups/` currently holds a demo-firm JSON export; it is runtime
  output, not source, so it never ships.)
* nginx is the only public listener. The app is started with
  `-H 127.0.0.1 -p 3000`, so port 3000 is closed even if the Lightsail firewall
  is misconfigured — verify with `ss -ltnp | grep 3000`.
