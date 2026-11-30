# R1 scope freeze

- **Order:** NB-R1-PROD · **Build:** `nexora-books/` · **Frozen:** 2026-11-29
- **Status:** scope as built, ready for owner signature; exclusions need O2 and the demo labelling needs O3

This document states exactly what R1 contains and what it deliberately does not. After sign-off, anything not listed as in scope needs a written re-scope (T2 + owner visibility) before code is written.

## 1. In scope (built and verified against this tree)

### CA practice administration

| Capability | Where |
|---|---|
| Create a client firm with GSTIN, state, books-begin date | `/ca/firms/new` |
| Issue logins (5 roles), deactivate, reset password | `/ca/users`, `/ca/issued` |
| Practice-wide audit trail with hash-chain verification and filters | `/ca/audit` |
| Legacy import: preview, read issues, commit to a new firm | `/ca/import` → `/api/import/preview`, `/api/import/commit` |
| Restore a firm from its JSON backup | `/ca/restore` |
| Company switcher (Ctrl+G) | `/api/ca/companies` |

### Client workspace

| Capability | Where |
|---|---|
| Dashboard with receivables/payables, cash, tax position | `/firm/[code]` |
| Account groups, ledgers, units, items, GST rates | `/firm/[code]/masters` |
| Voucher entry: sales, purchase, receipt, payment, journal, credit note, debit note, contra | `/firm/[code]/vouchers/new` |
| Voucher register, view, alter, cancel-with-reason | `/firm/[code]/vouchers`, `…/[id]`, `…/[id]/edit` |
| Day Book / register, cash book, bank book, group summary, trial balance | `/firm/[code]/reports/*` |
| Keyboard model: command palette, Ctrl+G, voucher-entry shortcuts, help bar | app shell |

### GST returns (prepare and export only)

| Capability | Where |
|---|---|
| GSTR-1: B2B/B2C sections, Table 10 documents, HSN summary | `/firm/[code]/returns` |
| GSTR-3B: outward, ITC, Rule 88A set-off, net payable / carried forward | same |
| Return snapshot per period + filing register with ARN, undo with reason | same, `return_snapshots`, `return_filings` |
| JSON / CSV export of all return views | `/api/firms/[code]/returns` |

### Data safety

| Capability | Where |
|---|---|
| Per-firm JSON backup export | `/api/firms/[code]/backup`, `scripts/export-backup.ts` |
| Company-store restore | `/ca/restore` |
| Online-consistent backup (VACUUM INTO) + gzip + restore drill | `deploy/backup.sh`, `scripts/restore-drill.mjs` |
| Schema baseline migration | `drizzle/0000_*.sql`, `npm run db:migrate` |

## 2. R2 exclusions (confirm with O2)

These are absent by design and must not be added to R1:

- RCM / LUT activation — returns engine treats them as not applicable (`returnsService.ts`).
- Debit notes linked to the original invoice (they post as independent documents).
- Stock journal entry screen (stock quantities on items exist; the journal screen does not).
- e-invoice / IRN, e-way bill.
- GSTR-2B download or matching.
- Bill-wise (invoice-reference) ledgers, TDS, payroll, cost centres, multi-currency, approval workflow.
- Rule 42/43 ITC reversal.
- Any GSTN API call — there is no credential, no client, no outbound connection.

## 3. Known seams inside R1 scope

| Seam | Effect | Disposition |
|---|---|---|
| RCM/LUT hardcoded false | A firm under reverse charge must adjust 3B by hand | Documented limitation, R2 |
| Debit note not linked to its invoice | GSTR-1 Table 9B groups notes, not invoice pairs | Documented limitation, R2 |
| Money stored as SQLite `REAL`, rounded with `round2()` | Drift conceivable at very large scale | Medium risk accepted in `DECISIONS.md` (D8) |
| Login rate limiter is in-process | Correct for one pm2 fork; needs a shared store before multi-instance | `DECISIONS.md` (D2) |
| Rotation script writes no audit rows | Use the CA reset flow in production | `DECISIONS.md` (D7) |

## 4. Freeze rule

1. Any new work request is logged in `DECISIONS.md` with date and requester.
2. In-scope defects are fixed inside the release branch.
3. Anything touching the exclusion list stops until a re-scope is signed.
4. The demo sites stay labelled; they are not the product (O3).

## 5. Signature

| Item | Owner decision | Date |
|---|---|---|
| In-scope list above is what I ordered | O2 (accept R2 exclusions) | **PENDING** |
| Demo Vite SPA + walkthrough stay labelled, not shipped as product | O3 | **PENDING** |
| GST outputs accepted by a named CA before production | O4 | **PENDING** |