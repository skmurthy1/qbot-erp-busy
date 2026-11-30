# Order brief — Nexora Books R1

- **Order:** NB-R1-PROD
- **Release:** Nexora Books R1 — keyboard-first GST billing and accounting for CA practices
- **Build under order:** `nexora-books/` (Next.js 16 App Router · SQLite · Vitest)
- **Plan of record:** `../MILESTONES.md` (gates G1–G7, milestones M0–M8)
- **Status:** brief complete. O1 resolved (Hostinger VPS, deployed 2026-11-29); O2–O4 still with the owner.

## 1. What is being delivered

A single web application that a CA practice runs on its own server:

1. **CA console** — create client firms, issue and manage logins, see the practice-wide audit trail, import legacy Tally/BUSY books, restore a firm backup, switch between client companies with Ctrl+G.
2. **Client workspace** — chart of accounts, ledgers, units, items, GST rates; sales, purchase, receipt, payment, journal, credit/debit note and contra vouchers; voucher alter and cancel with a written reason; Day Book, ledger, cash, bank, group summary and register reports.
3. **GST returns** — GSTR-1, GSTR-3B and HSN workings computed from the posted vouchers, Rule 88A set-off, JSON/CSV export, snapshot of each return, and an ARN register for what the CA filed on the portal.
4. **Data safety** — per-firm JSON backup export, a company-store restore screen, an appended restore drill, and a server-side backup/restore kit (`deploy/backup.sh`, `deploy/restore.sh`, `scripts/restore-drill.mjs`).

R1 **prepares and exports** returns. It never calls GSTN and holds no GSTN credentials.

## 2. Who it is for

- **Primary:** a CA firm's own practice — one admin, staff, and the client firms they keep books for.
- **Secondary:** a firm's own accountant/owner login scoped to one company.
- **Not in R1:** a direct-to-trader SaaS with self-signup, e-invoicing, or portal filing.

## 3. Constraints of this order

| Constraint | Consequence |
|---|---|
| No GSTN connectivity by design | Returns are files; the CA files them on the portal. |
| Single-node SQLite with WAL | Host must provide a persistent disk. Serverless-only is disqualified. |
| No spend without the owner's T3 card | Nothing is provisioned from the build machine. |
| One codebase only | R1 ships `nexora-books`. The legacy Vite SPA and the static walkthrough stay separately, demo-labelled. |
| Keyboard-first desktop product | Every screen must also survive 320 px without horizontal page scroll (Charter C4). |

## 4. Acceptance script (repeatable by a second person)

Run on a clean checkout with `NEXORA_DB_PATH` pointing at a throwaway file.

```bash
npm ci
npm run db:reset        # schema + seed; writes seed-credentials.txt (gitignored)
npm run build && npm start
```

| # | Step | Expected result |
|---|---|---|
| 1 | Sign in with the CA admin from `seed-credentials.txt` | Lands on the CA console; the login page shows no credential hint |
| 2 | Wrong password ×5, then a 6th time | First five say "Email or password is incorrect"; sixth is refused with "Too many sign-in attempts. Try again in 15 minutes." |
| 3 | Ctrl+G, choose **Sharma Electronics Pvt Ltd** | Firm workspace opens; topbar shows firm, GSTIN and six nav links |
| 4 | Open **GST Returns → April 2026** | GSTR-1 output tax **₹6,480** (CGST 3,240 + SGST 3,240); ITC **₹7,200**; net payable **₹0**; carried forward **₹720**; HSN tax **₹6,480**; Table 4 + zero-rated + exempt **₹36,000** |
| 5 | Snapshot the GSTR-3B, mark it filed with a test ARN, reopen it | Snapshot and both events appear in the register; the undo is audited with a reason |
| 6 | Post a fresh sales voucher, then cancel it with a reason | Series number continues; cancelling removes equal Dr and Cr; a second cancel is refused; the returns no longer count it |
| 7 | Reports → Register, Cash, Bank, Group summary | Each totals agree with the vouchers; trial balance Dr = Cr |
| 8 | CA console → Audit | Hash chain verifies; the import, filings and lifecycle events are present |
| 9 | Backup the firm (API `/api/firms/<code>/backup` or `scripts/export-backup.ts`) | JSON bundle downloads; restoring it creates/refreshes the firm without touching other firms |
| 10 | `node scripts/restore-drill.mjs` | Exit 0; integrity ok; 0 FK violations; every table count matches; postings Dr = Cr |

The 185-test suite is the machine-checkable half of this script; see `TEST_REPORT.md`.

## 5. Definition of done for the order

All of: M3 green (done in this tree), M4 signed (done in this tree, owner accepts mediums in `DECISIONS.md`), M5 drill executed (done) **and** backup cron installed on the chosen host (**done 2026-11-29**, hourly, first artifact verified restorable), M6 acceptance run by the owner's CA (pending O4), M7 cutover card approved, M8 handover vault complete (production fields filled 2026-11-29).

Items marked pending require the owner's host, account or CA. They cannot be completed from the build machine and are not represented as done anywhere in these documents.

## 6. Sign-off

| Role | Name | Signature / date |
|---|---|---|
| Owner (scope + exclusions, O2/O3) | | **PENDING** |
| CA who signs GST outputs (O4) | | **PENDING** |
| Director (plan) | | Pending owner decisions |