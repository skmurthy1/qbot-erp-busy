# ERP BUSY — Nexora Books

Indian GST accounting and billing software, built to live alongside Tally and BUSY:
invoicing, day book, ledgers, inventory, returns, payroll and management reports in one
browser application, with a real database, real logins and email-delivered password
recovery behind it.

* **Live now:** <https://busy.189-72-183-121.sslip.io> (self-hosted on a VPS)
* **Production name:** <https://nexorasoftwares.space> (DNS being pointed at the same VPS)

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

* **Create an account** from the sign-in panel. Use an email address if you want password
  recovery by mail; a short handle also works, but only an email can receive a reset link.
* **Forgot password?** — the panel's link emails a one-hour, single-use reset link. Opening
  the link asks for a new password and signs out every other device.
* Passwords are stored as PBKDF2-HMAC-SHA256 (600,000 iterations, per-user salt). The reset
  link is stored only as its SHA-256 digest; the plain token exists only in the mail.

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
* **Host**: `server/index.mjs` serves `dist/` and mounts the router at `/api`, backed by
  SQLite through a small PostgREST-style adapter (`server/cloud-db.mjs`). One Node process
  behind Caddy; pm2 keeps it alive. `server/cloud/` is a verbatim copy of
  `cloud/functions/` because the release tarball ships only `server/`.
* **Database**: SQLite file outside the release directory, so a deploy never touches the
  books. Schema: `server/schema.sql`.

### Repository layout

```
src/                 SPA — screens, accounting engines, libraries, tests
server/              Node host + SQLite adapter + mailer + runtime copy of the router
cloud/               canonical cloud router (functions/, test/, schema.sql)
deploy/              pm2 ecosystem file and the ship script
public/              static files served with the app
```

## Running locally

```bash
npm install
npm run dev            # http://localhost:5173, local-only (no cloud, no server)
npm run test           # 1200+ unit tests
npm run typecheck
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

`deploy/ship-busy.sh` builds the bundle, uploads a tarball, installs runtime dependencies,
flips the `current` symlink, restarts pm2 and checks `/healthz`. The database lives at
`/root/nexora-busy/data`, outside `releases/`, and is backed up before each ship.

Secrets are read from `/root/nexora-busy/env.secrets` by `deploy/ecosystem.config.cjs`; the
file is mode `600` and is not part of any release.

## Tests

* `npm run test` — 67 Vitest files, 1200+ assertions over the accounting engines, GST
  maths, WhatsApp link building, cloud state machine and storage migration.
* `node --test cloud/test/check.mjs` — the cloud router against an in-memory database:
  registration, login limits, origin checks, workspace versioning, password reset,
  retention sweep.

## Scope

This repository is the working ERP plus its cloud application. The Qoder-hosted demo and
the self-hosted deployment share the same cloud router; only the API prefix differs
(`/functions/v1/app` vs `/api`).
