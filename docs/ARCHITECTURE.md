# Architecture — Nexora Books R1

- **Build:** `nexora-books/` · **Documented:** 2026-11-29
- **Shape:** one Next.js 16 process, one SQLite file, nginx in front. Deliberately single-node for R1.

## 1. Context

```
CA staff / firm user ──HTTPS──▶ nginx ──▶ next start (127.0.0.1:3000) ──▶ SQLite (WAL)
                                              │
                                              ├─ server components + server actions (screens)
                                              ├─ route handlers (large uploads, exports, backup)
                                              └─ domain modules (pure, unit-tested)
```

- **Interactive desktop product.** Keyboard-driven; responsive is a gate (320/768/1440), not a second product.
- **No external services.** No GSTN, no payment, no email. The only outbound need is the CA's own browser.
- **No client-side database access.** Every read and write goes through the server.

## 2. Stack

| Layer | Choice | Version |
|---|---|---|
| Runtime | Node.js (target: 24 LTS on Ubuntu 24.04; verified locally on 26.13.0) | — |
| Framework | Next.js App Router | 16.4.6 |
| UI | React | 19.3.1 |
| Language | TypeScript, strict | ^5.9 |
| DB | better-sqlite3 (native, synchronous) in WAL mode | ^13.2.0 |
| ORM | Drizzle ORM | ^0.45.4 |
| Migrations | drizzle-kit | ^0.31.11 |
| Tests | Vitest | 5.1.2 |
| Process manager | pm2 (fork, 1 instance) | — |
| Reverse proxy | nginx, TLS 1.2/1.3, HSTS | — |

## 3. Module map

```
src/lib/domain/     pure functions, no I/O — the maths that must be right
  money.ts          round2, companying helpers
  gst.ts            per-line tax computation (CGST/SGST/IGST/cess, UGST)
  postings.ts       double-entry postings from a voucher
  books.ts          ledgers, trial balance, group rollups
  gstReturns.ts     GSTR-1 / 3B / HSN workings and Rule 88A set-off
  gstFiling.ts      period resolution, filing calendar
  returnSnapshot.ts immutable snapshot payloads
  voucherLifecycle.ts alter/cancel rules
  importTally.ts / importBusy.ts / importModel.ts   legacy parsers + normalizer
  numbering.ts      series format + gap rule
  validation.ts, states.ts, date.ts, keys.ts, types.ts

src/lib/server/     I/O and policy
  session.ts        login, cookie, getSession, requireFirmAccess
  password.ts       scrypt hash/verify, password generator
  rateLimit.ts      fixed-window login guard
  firmService.ts    firms, users, practice listing, credentials
  voucherService.ts create/alter/cancel in a sync transaction, series advance
  returnsService.ts load vouchers for a period, build bundles
  filingService.ts  snapshots, ARN register, undo
  backupService.ts  per-firm JSON export/import
  importService.ts  preview → commit migration
  audit.ts          append-only hash chain
  rollupService.ts, projection.ts

src/db/             Drizzle schema (17 tables), client, seed, reset
src/app/            routes (see §8)
drizzle/            baseline migration
scripts/            check-* harnesses, restore drill, credential rotation, export
deploy/             Lightsail kit: ship, bootstrap, nginx, pm2, backup, restore, rollback
```

**Rule:** domain code never imports `db` or `next/*`. That is why 185 tests run in ~250 ms without a database.

## 4. Request path and tenancy

1. `getSession()` reads the `nexora_session` cookie, joins the session row to the user, rejects expired/inactive users.
2. Screens under `/firm/[code]` and every firm API route call `requireFirmAccess(code)`:
   - CA-side roles (`ca_admin`, `ca_staff`) may open any firm of **their own CA firm**;
   - firm roles (`firm_owner`, `firm_accountant`, `firm_viewer`) may open only their default firm.
   - A CA-side user never sees another practice's firm; a foreign code resolves to the same "not found" shape.
3. Role gates are explicit per action (e.g. import is CA-side only; voucher write roles are checked in the service).
4. The CA console queries are scoped by `session.caFirmId` in the query itself, not only after loading.

Tenancy is enforced **in application code** instead of database RLS — a deliberate deviation, recorded in `DECISIONS.md` D1.

## 5. Data model (17 tables)

| Group | Tables |
|---|---|
| Practice / identity | `ca_firms`, `client_firms`, `users`, `sessions`, `company_pins` |
| Masters | `account_groups`, `ledgers`, `units`, `items`, `gst_rates` |
| Vouchers | `voucher_series`, `vouchers`, `voucher_lines` |
| Ledger effect | `postings` |
| GST evidence | `return_snapshots`, `return_filings` |
| Governance | `audit_events` |

- Dump: `DB_SCHEMA.sql` (generated from the live database; 17 tables).
- Baseline: `drizzle/0000_*.sql`; `npm run db:generate` / `db:migrate`.
- Voucher numbers live in `voucher_series` and are advanced with `UPDATE … RETURNING` inside the same transaction as the voucher, so concurrent posts cannot reuse a number.
- Money columns are SQLite `REAL`; every boundary rounds with `round2()`. Accepted risk D8.

## 6. Audit chain

Each audit row hashes `previousHash + canonical JSON payload` with SHA-256 (`src/lib/server/audit.ts`). Rows are append-only from the application's perspective; verification walks the chain and reports the first break. `/ca/audit` verifies on load and shows the result. Every write path — voucher create/alter/cancel, import commit, filings, snapshot, login — records an event.

## 7. The three pipelines

### Voucher posting

`voucherService` runs one synchronous transaction: validate → advance series → insert voucher + lines → insert postings → append audit row. The returns screen recomputes tax from lines; the postings are the ledger truth; `scripts/check-returns.ts` compares the two and is part of the evidence set.

### Legacy import

`POST /api/import/preview` parses the file (Tally XML masters+transactions or BUSY `.DAT`), normalizes to draft vouchers, returns stats, blocking issues, warnings and a voucher sample. Nothing is written. `POST /api/import/commit` requires `confirm=true` (the screen only sets it after the CA has read the preview), creates the firm, and posts every voucher through the same `createVoucher` path as manual entry. Body limit 25 MiB; route handlers rather than server actions because real exports are megabytes.

### Returns

Load the period's vouchers → compute GSTR-1 sections, 3B with Rule 88A set-off, HSN and Table 10 → render screen → optional snapshot → CA files on the portal → ARN recorded here. Exports are generated server-side (JSON/CSV) and sent as downloads.

## 8. Route inventory (from `next build`)

**API (5):** `GET /api/ca/companies`; `GET /api/firms/[code]/backup`; `GET /api/firms/[code]/returns`; `POST /api/import/preview`; `POST /api/import/commit`.

**Pages (21):** `/`, `/login`, `/ca`, `/ca/audit`, `/ca/firms/new`, `/ca/import`, `/ca/issued`, `/ca/restore`, `/ca/users`, `/firm/[code]`, `…/masters`, `…/reports`, `…/reports/bank`, `…/reports/cash`, `…/reports/group`, `…/reports/register`, `…/returns`, `…/vouchers`, `…/vouchers/new`, `…/vouchers/[id]`, `…/vouchers/[id]/edit`.

**Static:** `/icon.png` (brand mark used as favicon). The same mark is imported from `src/assets/logo.png` by `src/components/Brand.tsx` and the login card, so it ships as a hashed `/_next/static/media/logo.*.png` — not from `public/`, because a public directory makes Turbopack trace the shared data volume. Everything else renders dynamically (`ƒ`) because it reads the session cookie.

Contract detail for every API route: `API_CONTRACT.yaml`.

## 9. Operations

- **Deploy:** `deploy/ship.sh` packs source (excludes `node_modules`, `.next`, `data`, `backups`, `.env*`, `seed-credentials.txt`), builds on the box, health-checks, flips a symlink, prunes old releases; failure rolls back automatically. Data lives outside the release tree.
- **Backups:** hourly `VACUUM INTO` + gzip + integrity check on the box (installed by `deploy/bootstrap-server.sh`), 7-day rotation, optional S3 off-box copy. Client-firm JSON export is a separate, per-firm feature.
- **Restore:** `deploy/restore.sh` stops the app, parks the live DB, restores, integrity-checks, restarts. The same checks run locally in `scripts/restore-drill.mjs` (report in `RESTORE_DRILL.md`).
- **Config:** `NEXORA_DB_PATH` selects the database file (default `data/nexora.db`); `.env.example` lists names only.
- **Known single-node limits:** in-process login limiter; no horizontal scale; WAL must never sit on NFS/EFS. Exit path is documented in `deploy/RUNBOOK.md` §10.

## 10. Deviations from the blueprint

| # | Deviation | Why | Recorded in |
|---|---|---|---|
| 1 | SQLite + application-layer tenancy, not Postgres + RLS | Zero-cost pilot on one disk; service code Postgres-portable in shape | D1 |
| 2 | In-memory login limiter | One pm2 fork in R1 | D2 |
| 3 | Money as `REAL` + `round2()` | Speed of build; adequate at pilot scale | D8 |
| 4 | Import through route handlers, 25 MiB cap | Server actions cannot carry multi-MB bodies reliably | D4 |
| 5 | Demo SPA and walkthrough retained, labelled | Historical owner content; not shipped as product | O3 / D9 |