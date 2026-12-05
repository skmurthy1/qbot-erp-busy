# ERP-BUSY — Nexora Books

Nexora Books is a GST-first accounting and billing application for Indian businesses and
their chartered accountants. It runs entirely in the browser: vouchers, day book, ledgers,
inventory, GST returns, banking, payroll and management reports share one database, with
real accounts, email sign-in and password recovery behind them.

* **Production:** <https://nexorasoftwares.space>
* **Staging:** <https://staging.nexorasoftwares.space>

The deployment target is not stored in this repository; every ship passes it explicitly.
See [Build and deploy](#build-and-deploy).

## What it does

Nexora Books is deliberately Tally-shaped where operators expect it — voucher entry with
F-key conventions, a filterable day book, ledgers with opening balances that roll forward,
and GST returns prepared from posted vouchers instead of re-typed — and deliberately
modern where Tally is not: cloud books, one-click WhatsApp sharing and an ordinary laptop
screen as the only requirement.

| Area | What it does |
| --- | --- |
| **Billing** | Sales, purchase, credit/debit notes and receipts; CGST/SGST/IGST split; amount in words; print and WhatsApp share |
| **Day book** | Every voucher by date, filterable by type, with print, email and share actions |
| **Masters** | Ledger accounts, stock items, units, godowns, attributes, parties with GSTIN and state code |
| **Ledgers & statements** | Ledger balances, trial balance, P&L, balance sheet, ratio analysis; CSV export and sharing |
| **Inventory** | Stock items, batches, serials, valuation, physical stock, landed cost |
| **GST** | GSTR-1, GSTR-3B, HSN summary, annual return data, ITC reconciliation, e-way bill data |
| **Banking** | Bank ledger, BRS, post-dated cheques, cash-flow projection |
| **Payroll** | Employees, salary runs, payslips, attendance register |
| **Reports** | GST summary, sales/purchase registers, cash flow, projections, saved views |
| **Compliance** | TDS, compliance documents, audit trail |
| **Admin** | Tenant companies, portal users, security controls, backup and restore |
| **Cloud** | Per-account workspace with version-conflict detection and session management |

### Signing in

* Accounts are first-party; there is no third-party identity provider.
* Registration answers identically whether or not a name is free and does not sign the
  user in by itself.
* Email confirmation is recorded but only required when `REQUIRE_EMAIL_VERIFICATION=1`.
* "Forgot password" sends a one-hour, single-use link; opening it revokes other sessions.
  Without SMTP configured the endpoint answers `503 mail_unavailable` rather than
  pretending a mail was sent.
* Passwords use PBKDF2-HMAC-SHA256 (600,000 iterations, per-user salt); reset and
  verification links are stored as SHA-256 digests and consumed atomically.

## Tech stack

* **Front end:** React 19, TypeScript (strict), Tailwind CSS v4, hash routing, Vite.
  Accounting engines are pure TypeScript modules in `src/lib` with tests beside them.
* **Cloud API:** Node 22+ ESM router in `cloud/functions/` — origin checks, database-backed
  login limiter, PBKDF2 passwords, digest-only sessions in a `__Host-` cookie, versioned
  per-account workspace. The same router also runs as a Qoder Function.
* **Host:** `server/index.mjs` + `server/app.mjs` serve the built SPA and mount the router
  at `/api`, backed by SQLite through a small PostgREST-style adapter.
* **Database:** SQLite (`node:sqlite`), file outside the release tree; schema in
  `server/schema.sql` and `cloud/schema.sql`.
* **Tests:** Vitest for units, `node:test` for the cloud router and server, Playwright for
  end-to-end and live-site checks.
* **Runtime:** pm2 under Node 22; the current Oracle host fronts the app with Coolify's
  Traefik proxy. A Caddyfile is still shipped for the generic bootstrap layout.

## Repository layout

```
src/                 SPA — screens, accounting engines, libraries, unit tests
server/              Node host, SQLite adapter, mailer, runtime copy of the router
cloud/               canonical cloud router (functions/, test/, schema.sql)
deploy/              bootstrap, ecosystem configs, ship script, schema check, edge config
public/              static files served with the app (404 page, robots, sitemap)
e2e/                 Playwright end-to-end specs (app, portal, print, SEO)
e2e-staging/         Full staging regression sweep against a public hostname
docs/                Deployment runbooks, permissions scope, QA checklist, SEO audit
qa-artifacts/        Generated audit evidence (not committed)
```

## Local development

Prerequisites: Node.js 22 or newer, npm, and (for browser tests) Playwright Chromium.

```bash
npm ci
npm run dev            # http://localhost:5173 — SPA only, no API
npm run typecheck
npm run test           # Vitest unit suite
```

### Environment

Server settings come from the process environment or from an `env.secrets` file under the
application root (mode `600`, never committed). Start from the annotated example:

```bash
cp deploy/env.example env.secrets     # keep this file out of git
```

| Variable | Meaning |
| --- | --- |
| `PORT`, `HOST` | Listener; default `3300` / `127.0.0.1` for local use |
| `PUBLIC_DIR`, `DB_PATH` | Built SPA directory and SQLite file |
| `APP_ORIGINS` | Comma-separated trusted write origins |
| `DEMO_MODE` | `1` accepts published sample credentials; off by default |
| `REQUIRE_EMAIL_VERIFICATION` | `1` blocks sign-in until the address is confirmed |
| `TRUST_PROXY` | `1` trusts the right-most `X-Forwarded-For` hop behind the proxy |
| `NEXORA_SMTP_USER`, `NEXORA_SMTP_PASS` | SMTP identity for verification/reset mail |

### Database init and full-stack run

The database is created on first boot; the schema is applied and additive column
migrations run automatically. There is no separate migration command.

```bash
npm run build
cd server && npm install && cd ..
PORT=3300 HOST=127.0.0.1 DB_PATH=./data/nexora-books.db PUBLIC_DIR=./dist \
  APP_ORIGINS=http://localhost:3300 node server/index.mjs
```

Open <http://localhost:3300/?cloud=1> to force the cloud panel on a development host.
Demo mode is off for production builds; `npm run dev` is effectively demo mode. Never turn
demo mode on for a public host — it accepts the published sample OTP, PIN and passwords.

## Print templates

The print engine (`src/lib/printTemplates.ts`) separates the firm's letterhead from the
layout. Each company stores free-text heading/footer areas with `{placeholder}` tokens, a
set of layout switches (columns, tax breakup, signature strip) and conditional blocks such
as RCM wording. Four sheet layouts ship:

| Layout | Use |
| --- | --- |
| `gst` | Formal GST tax invoice — the default standard sheet |
| `retail` | Compact retail bill |
| `classic` | Classic A5 invoice |
| `letter` | BUSY-style GST letter tax invoice |

### The `letter` layout

`src/lib/printLetter.ts` reproduces the sheet firms already send: US Letter portrait, one
ruled frame, company letterhead and "Original Copy" line, a two-column bill/ship block, and
an item table with S.N., Description of Goods, HSN/SAC, Qty, Unit, List Price, Discount,
Price and Amount. The CGST/SGST/IGST strip, rate-wise tax summary, amount in words and the
Terms & Conditions / signature foot follow the sample's own measurements (558.5 pt of
content on a 612 pt page, fixed baselines). Long item lists paginate with the letterhead,
column header and page total repeated on every page; described lines keep their totals on
the sample's baselines.

## Testing and QA

```bash
npm run test           # Vitest: accounting engines, GST maths, print, cloud state
npm run test:cloud     # cloud router against a fake database
npm run test:server    # real Node server on an ephemeral port + temp SQLite
npm run test:e2e       # builds, starts a disposable server, drives Chromium
```

* `e2e/` covers registration, sign-in, portal login, masters, vouchers, company switching,
  print/letter output, escape routes and the SEO surface (canonical, JSON-LD, 404s,
  noindex, gzip and security headers).
* `e2e-staging/` is the full regression sweep run against a public hostname
  (`playwright.staging.config.ts`, `STAGING_URL=…`), currently 17 flows.
* `docs/seo-audit.md` records the Lighthouse/axe baseline and the fixes that produced it;
  `docs/qa-checklist.md` is the manual release checklist.
* `docs/permissions-scope.md` documents the server-side permission model (shadow mode by
  default; enforcement is a separate opt-in).

## Build and deploy

```bash
npm run build          # typecheck + production bundle into dist/
```

`deploy/ship-busy.sh` builds, uploads a release tarball, installs runtime dependencies,
flips a `current` symlink, restarts pm2, then polls `/api/health` and runs
`deploy/check-schema.mjs`. A failed health or schema gate restores the previous release and
exits non-zero. The database lives outside the release tree and is copied before every
flip. Releases are kept on disk for rollback.

The Oracle host runs two independent instances:

| Instance | Root | Listener | pm2 app |
| --- | --- | --- | --- |
| Production | separate app root | `3301` | `nexora-busy` |
| Staging | its own root and database | `3302` | `nexora-busy-staging` |

Both are shipped with the same script, passing the root, port, pm2 name and ecosystem
file per release; the staging config pins its own port, database, document root and
origin so a copied secret file cannot point it at production data.

```bash
SSH_TARGET=root@<host> SSH_KEY=~/.ssh/<deploy-key> \
  APP_ROOT=<app-root> PORT=3301 PM2_APP=nexora-busy \
  ECOSYSTEM=deploy/ecosystem.config.cjs HEALTH_HOST=127.0.0.1 \
  HEALTH_URL=https://<production-host>/api/health ./deploy/ship-busy.sh
```

The full runbook — host provisioning, firewall, release/hash/HTTPS checks, the 17-flow
suite and rollback — is in [`docs/deploy-oracle-staging.md`](docs/deploy-oracle-staging.md);
the general guide is [`docs/DEPLOY.md`](docs/DEPLOY.md).

### Edge and process management

The current Oracle host serves the app through **Coolify's Traefik** (not Caddy). Traefik
publishes 80/443 and watches its dynamic configuration directory; new routers are added as
separate YAML files, never by editing Coolify-managed ones. TLS uses the existing
`letsencrypt` resolver. The app listeners are reachable only from the proxy network
(`10.0.0.0/8`), and the firewall rule is persisted with `netfilter-persistent`.

`deploy/Caddyfile` remains the edge template for hosts provisioned by
`deploy/bootstrap-host.sh`: compression, immutable asset caching, HSTS and security
headers, `www` → apex redirect, `/api/*` proxying and a correct 404 (no SPA fallback for
missing assets). Application-level headers and redirects are enforced in `server/app.mjs`,
so they survive whichever proxy is in front.

Secrets never enter a release: each root has an `env.secrets` file (mode `600`) read by
`deploy/ecosystem*.config.cjs`. SMTP credentials exist only in that file.

## Status and scope

Production serves the release that also runs on staging; `main` is the deployable branch.
The repository contains the ERP, its cloud router and the deployment tooling. Qoder-hosted
functions and the self-hosted server share the router; only the API prefix differs
(`/functions/v1/app` vs `/api`).

## License and contact

Proprietary software. No license is granted for redistribution or commercial use; the
source is provided for review, deployment and backup of this project. For questions,
open an issue on this repository.
