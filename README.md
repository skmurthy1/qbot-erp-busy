# ERP BUSY — Nexora Books

Indian GST accounting and billing software, built to live alongside Tally and BUSY:
invoicing, day book, ledgers, inventory, returns, payroll and management reports in one
browser application, with a real database, real logins and email-delivered password
recovery behind it.

* **Production name:** <https://nexorasoftwares.space>
* **Deploy target:** not stored in this repository — set `SSH_TARGET` when shipping
  (see [Deploying](#deploying)).

Observed infrastructure at the time of writing (context only, **not** configuration):

| Host | Address | State |
| --- | --- | --- |
| Oracle Cloud | `129.225.90.149` | **Live** — answers `nexorasoftwares.space` from `/root/nexora-busy` |
| Oracle Cloud (staging) | `129.225.90.149` | Staging instance at `/srv/nexora-staging`, `staging.nexorasoftwares.space` |

Check DNS (`dig +short nexorasoftwares.space`), the host's `pm2 describe nexora-busy`
and the live certificate before treating either address as current.

---

## What it is

Nexora Books is a **GST-first accounting package** for a trading or manufacturing business
and its chartered accountant. The whole product runs in the browser; the server stores one
account document per login and serves the application. Nothing is installed on the
bookkeeper's machine.

It is deliberately Tally-shaped where operators expect it:

* voucher entry with F-key conventions and a keyboard command shell,
* a day book you can filter, print and share,
* ledgers with opening balances that roll forward,
* GST returns prepared from posted vouchers, not re-typed,

and deliberately modern where Tally is not: the same figures can be shared to a client on
WhatsApp in one click, the books live in the cloud, and every screen works on an ordinary
laptop screen.

## Main modules

| Area | What it does |
| --- | --- |
| **Billing** | Sales, purchase, credit note, debit note and receipt vouchers; GST split by CGST/SGST/IGST; amount in words; print and WhatsApp share |
| **Day book** | Every voucher by date, filterable by type, with print, email and WhatsApp actions |
| **Masters** | Ledger accounts, stock items, units, godowns, attributes, parties with GSTIN, state code and mobile |
| **Ledgers & statements** | Ledger balances, trial balance, profit & loss, balance sheet, ratio analysis, each exportable as CSV and shareable |
| **Inventory** | Stock items, batches, serials, valuation, physical stock, landed cost |
| **GST** | GSTR-1, GSTR-3B, HSN summary, annual return data, ITC reconciliation, e-way bill data |
| **Banking** | Bank ledger, BRS, post-dated cheques, cash-flow projection |
| **Payroll** | Employees, salary runs, payslips, attendance register |
| **Reports** | GST summary, sales/purchase registers, cash flow, projections, saved report views |
| **Compliance** | TDS, compliance documents, audit trail |
| **Admin** | Tenant companies, portal users, security controls, backup and restore |
| **Cloud** | Per-account workspace in the server database with version conflict detection |

## Signing in

The cloud build has its own accounts — no third-party identity provider.

* **Create an account** from the sign-in panel. Use an email address so the address can
  be confirmed and so password recovery works; a short handle also works. Registration
  answers identically whether or not the name is free and does not by itself sign you
  in: sign in with the password you chose.
* **Confirm your email** from the link in the verification mail. Verification is
  recorded but not required to sign in unless `REQUIRE_EMAIL_VERIFICATION=1`; when it
  is on, registration requires an email address and sign-in waits for confirmation.
* **Forgot password?** — the panel's link emails a one-hour, single-use reset link. Opening
  the link asks for a new password, revokes every other session, and issues one fresh
  session for that browser. Without SMTP the endpoint answers `503 mail_unavailable`
  for every account rather than pretending a message was sent.
* Passwords are stored as PBKDF2-HMAC-SHA256 (600,000 iterations, per-user salt). Reset
  and verification links are stored only as SHA-256 digests; the plain tokens exist only
  in the mail. Both are consumed with an atomic `used_at` update, so concurrent clicks
  cannot both succeed.

Mail is sent from **skmurthy1@gmail.com** over Gmail SMTP (app password). The credentials
live in the server environment only (`NEXORA_SMTP_USER`, `NEXORA_SMTP_PASS`) — never in this
repository, never in the browser bundle.

## Sending bills and reports on WhatsApp

Every share button produces a normal `wa.me` link, so it works on desktop WhatsApp, WhatsApp
Web and the phone app without an API key or a business account:

* **Voucher / bill / receipt** — day book dialog and the "posted" dialog after entry.
* **Ledger statement** — the ledger detail dialog.
* **Statements** — trial balance, P&L, balance sheet and ratios.
* **Reports** — GST and register summary.

The message addresses the party's own mobile when the ledger master carries one
(`https://wa.me/91XXXXXXXXXX?text=…`), and falls back to WhatsApp's contact picker when it
does not (`https://wa.me/?text=…`). Numbers are normalised, so `+91 98765 43210`,
`09876543210` and `9876543210` all produce the same link.

## Architecture

```
Browser ── SPA (React 19 + TypeScript, Vite) ── /api/* ── Node host (server/index.mjs)
                                                           │
                                                           ├─ cloud/functions/router.mjs
                                                           │   (accounts, sessions, workspace,
                                                           │    password reset, limiter)
                                                           ├─ SQLite (node:sqlite)
                                                           └─ Gmail SMTP (nodemailer)
```

* **Front end**: `src/` — React 19, TypeScript strict, Tailwind v4, hash routing. All
  accounting engines are pure TypeScript modules in `src/lib` with unit tests beside them.
* **Cloud API**: `cloud/functions/` — the router, with origin checks, a database-backed
  login limiter, PBKDF2 password derivation, digest-only sessions in a `__Host-` cookie,
  and a versioned per-account workspace document. The same files also run as a Qoder
  Function.
* **Host**: `server/index.mjs` reads the environment and starts `server/app.mjs`, which
  serves `dist/` and mounts the router at `/api`, backed by SQLite through a small
  PostgREST-style adapter (`server/cloud-db.mjs`). One Node process behind Caddy; pm2
  keeps it alive. `server/cloud/` is a verbatim copy of `cloud/functions/` because the
  release tarball ships only `server/`.
* **Database**: SQLite file outside the release directory, so a deploy never touches the
  books. Schema: `server/schema.sql`.

### Repository layout

```
src/                 SPA — screens, accounting engines, libraries, tests
server/              Node host + SQLite adapter + mailer + runtime copy of the router
cloud/               canonical cloud router (functions/, test/, schema.sql)
deploy/              bootstrap, Caddy template, env example, ship script, schema check
public/              static files served with the app
```

## Running locally

```bash
npm install
npm run dev            # http://localhost:5173, local-only (no cloud, no server)
npm run test           # 1200+ unit tests
npm run typecheck
npm run test:e2e       # Playwright: register, sign in, invoice, export, reset request
npm run build          # dist/
```

To run the full stack locally (accounts, database, password reset):

```bash
npm run build
cd server && npm install
PORT=3300 HOST=127.0.0.1 DB_PATH=./data/app.db PUBLIC_DIR=../dist \
  APP_ORIGINS=http://localhost:3300 node index.mjs
```

Add `?cloud=1` to the URL to force the cloud panel on a development host.

## Deploying

The Oracle host runs the live site (`/root/nexora-busy`, port 3301) and a staging
instance (`/srv/nexora-staging`, port 3302, pm2 `nexora-busy-staging`). A staging release
never touches live files, the live pm2 process or the live database.

A fresh Ubuntu 24.04 VPS is provisioned with the idempotent bootstrap (Node 22, Caddy,
pm2, ufw, `/srv/nexora` layout, log rotation and a daily SQLite backup):

```bash
DEPLOY_PUBKEY="$(cat ~/.ssh/nexora_deploy.pub)" \
  sudo -E ./deploy/bootstrap-host.sh
```

Releases are shipped with the target passed per run and never stored in the repository.
Staging on Oracle:

```bash
SSH_TARGET=root@129.225.90.149 \
APP_ROOT=/srv/nexora-staging PORT=3302 PM2_APP=nexora-busy-staging \
ECOSYSTEM=deploy/ecosystem.staging.config.cjs HEALTH_HOST=127.0.0.1 \
  ./deploy/ship-busy.sh
SSH_TARGET=root@129.225.90.149 \
APP_ROOT=/srv/nexora-staging PORT=3302 PM2_APP=nexora-busy-staging \
  ./deploy/ship-busy.sh --status
```

The full runbook — host provisioning, Caddy validation, health and schema gates,
rollback, SQLite backup/restore and the Oracle staging layout — is in
[docs/DEPLOY.md](docs/DEPLOY.md).

`deploy/ship-busy.sh` builds the bundle, uploads a tarball, installs runtime
dependencies, flips the `current` symlink, restarts pm2, then polls
`http://$HEALTH_HOST:$PORT/api/health` and runs `deploy/check-schema.mjs` against the
database. A non-200 or a missing verification column is a **failed deploy**: the script
restores the previous release, restarts it and exits non-zero. Set
`HEALTH_URL=https://nexorasoftwares.space/api/health` to add an externally-visible check
after the on-host gate passes. The database lives outside `releases/` and is backed up
before each ship.

### Edge configuration

`deploy/Caddyfile` covers zstd/gzip compression, immutable caching for `/assets/*`, HSTS
and security headers, a `www` → apex 301, `/api/*` proxying and an SPA fallback that
never serves `index.html` for a missing asset. The bootstrap installs it at
`/etc/caddy/Caddyfile` with `NEXORA_DOMAIN`, `NEXORA_ROOT=/srv/nexora/current` and
`NEXORA_UPSTREAM=127.0.0.1:3301`.

The Oracle host runs the Coolify Traefik proxy in Docker and serves the live site from
its file provider under `/data/coolify/proxy/dynamic/`. Add
[`deploy/traefik/nexora-staging.yaml`](deploy/traefik/nexora-staging.yaml) as a new file
there; it routes `staging.nexorasoftwares.space` to `host.docker.internal:3302` and gets
its certificate from the existing `letsencrypt` resolver. Never edit the live
`five-apps.yaml` router. Confirm Traefik accepted the file before relying on it:

```bash
ssh "$SSH_TARGET" 'docker logs --tail 80 coolify-proxy | grep -Ei "nexora-staging|error"'
ssh "$SSH_TARGET" 'curl -fsS https://nexorasoftwares.space/api/health'
```

The staging listener binds `0.0.0.0:3302`; allow it from `10.0.0.0/8` only (the docker0
gateway Traefik uses) and persist the rule with `netfilter-persistent save`. The full
sequence is in [`docs/deploy-oracle-staging.md`](docs/deploy-oracle-staging.md).

Secrets are read from `env.secrets` under each root — `/root/nexora-busy/env.secrets` for
live and `/srv/nexora-staging/env.secrets` for staging — by
`deploy/ecosystem*.config.cjs`; the file is mode `600` and is not part of any release.
Start from [`deploy/env.example`](deploy/env.example). Live may override `APP_ORIGINS`
and `DEMO_MODE` from that file; staging pins its own port, database, document root,
staging origin and `DEMO_MODE=0` after reading it, so copying live's file to staging
cannot point it at live's data. The full Oracle sequence is in
[`docs/deploy-oracle-staging.md`](docs/deploy-oracle-staging.md).

## Demo mode

The published sample credentials (the fixed ERP OTP, the shared console PIN, the seeded
CA-firm and portal passwords) work **only** when demo mode is on.

* `vite dev` is demo mode.
* A production build is **off** by default. The browser asks `GET /api/config` before
  the first render; the server reports `{ "demoMode": false }` unless `DEMO_MODE=1` (or
  `true`/`yes`/`on`) is set in the environment.
* Turning demo mode on logs a loud `!!! DEMO MODE ENABLED` warning at startup. Never set
  it on a public host.

With demo mode off the seed still provides example companies, but their published
passwords are rejected with a clear message, as are the fixed OTP and the default
console PIN. A cloud account created in the sign-in panel gets its own random console
PIN (`CloudSync` rolls one on the first sign-in that has no cloud copy yet). Real
client/firm onboarding is the remaining product decision — see the pull request notes.

### Server environment

| Variable | Meaning |
| --- | --- |
| `PORT`, `HOST` | Listener (default `3300`, `172.17.0.1`) |
| `PUBLIC_DIR`, `DB_PATH` | Built SPA and SQLite file |
| `APP_ORIGINS` | Comma-separated trusted write origins (apex and `www`) |
| `DEMO_MODE` | `1` accepts the published sample credentials; default off |
| `REQUIRE_EMAIL_VERIFICATION` | `1` blocks sign-in until the address is confirmed; default off |
| `TRUST_PROXY` | `1` reads the right-most `X-Forwarded-For` hop behind Caddy; default on |
| `NEXORA_SMTP_USER`, `NEXORA_SMTP_PASS` | Gmail SMTP for reset and verification mail |

## Tests

* `npm run test` — 67 Vitest files, 1200+ assertions over the accounting engines, GST
  maths, WhatsApp link building, cloud state machine and storage migration.
* `node --test cloud/test/check.mjs` (or `npm run test:cloud`) — the cloud router against
  a fake database: non-enumerating registration, per-account and per-IP limits, origin
  checks, workspace versioning, email verification, single-use reset (including a
  concurrency race), retention sweep, `/api/config`.
* `npm run test:server` — starts the real Node server on an ephemeral port against a
  temporary SQLite database and checks malformed URLs, static caching, the non-committal
  registration, the per-IP key, verification/reset single use and the SMTP-unconfigured
  503. Run `cd server && npm install` once first.
* `npm run test:e2e` — builds the SPA, starts the production server with a disposable
  SQLite database and `DEMO_MODE=0`, and drives headless Chromium through workspace
  registration, explicit sign-in, a sales invoice, JSON export and the password-reset
  request. Run `cd server && npm install` and `npx playwright install chromium` once
  first.

## Scope

This repository is the working ERP plus its cloud application. The Qoder-hosted demo and
the self-hosted deployment share the same cloud router; only the API prefix differs
(`/functions/v1/app` vs `/api`).
