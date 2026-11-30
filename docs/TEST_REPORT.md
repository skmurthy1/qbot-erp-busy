# Test report — Nexora Books R1

- **Build:** `nexora-books/` · **Measured:** 2026-11-29, 22:07 local
- **Host:** Windows 10.0.26200, Node 26.13.0, npm 11.20.0 (target runtime is Node 24 on Ubuntu 24.04)
- **Tag:** `r1.0.0-rc1` points at the commit containing this report. The suite is re-run on that commit before tagging; see §8 for the provenance procedure.

## 1. Tool versions

| Tool | Version |
|---|---|
| Node.js | 26.13.0 (measured) |
| npm | 11.20.0 |
| Next.js | 16.4.6 |
| React / React DOM | 19.3.1 |
| TypeScript | 5.9 (strict) |
| Vitest | 5.1.2 |
| Drizzle ORM / drizzle-kit | 0.45.4 / 0.31.11 |
| better-sqlite3 | 13.2.0 |

## 2. Gate commands and results

```
npm run typecheck   → next typegen && tsc --noEmit, exit 0, no diagnostics
npm test            → 9 files passed, 185 tests passed, 0 failed (248 ms)
npm run build       → next build succeeded, exit 0, all app routes emitted
npm audit --omit=dev → found 0 vulnerabilities
```

`typecheck` runs `next typegen` first because Next 16's generated `next-env.d.ts`
references `.next/types`; without it a fresh clone (CI) has no route types to
check against.

No console errors and no failed HTTP requests were observed in the browser pass (§5).

## 3. Unit and domain suite (185 tests, 9 files)

| File | Tests | Covers |
|---|---|---|
| `src/lib/domain/__tests__/domain.test.ts` | 44 | money, GST line tax, postings, books, date |
| `src/lib/domain/__tests__/returns.test.ts` | 29 | GSTR-1/3B/HSN workings, Rule 88A set-off |
| `src/lib/domain/__tests__/importers.test.ts` | 25 | Tally XML and BUSY `.DAT` parsers |
| `src/lib/domain/__tests__/books.test.ts` | 24 | ledger/group/trial balance |
| `src/lib/domain/__tests__/keys.test.ts` | 18 | keyboard model and command palette bindings |
| `src/lib/domain/__tests__/snapshot.test.ts` | 17 | return snapshots and immutability |
| `src/lib/domain/__tests__/lifecycle.test.ts` | 13 | alter/cancel rules and reasons |
| `src/lib/server/__tests__/rateLimit.test.ts` | 9 | login throttle, windows, clearing, pruning |
| `src/lib/server/__tests__/importHttp.test.ts` | 6 | body reader, size rule, confirm flag |
| **Total** | **185** | |

Domain tests never touch a database; the whole run finishes in ~250 ms.

## 4. Database harnesses (real seeded database, executed)

| Harness | Result | Highlights |
|---|---|---|
| `check-reports.ts` | **53/53** | audit filters and scope, user register, idle logins, cash book, group opening = prior closing |
| `check-imports.ts` | **68/68** | Tally file: per-FY series `JV/PUR/RCP/2026-27/0001`, no duplicate numbers, variance rows, opening Dr/Cr 157,000.00, returns see imported invoices, audit chain verifies |
| `check-lifecycle.ts` | **30/30** | cancel removes equal Dr/Cr (171,440.00), second cancel refused, returns exclude cancelled, Table 10 ranges, audit chain verifies |
| `check-filings.ts` | **45/45** | ARN evidence, calendar reopen, undo refused twice, cross-firm undo refused, hash-chained events |
| `check-returns.ts` (Sharma, 2026-04) | **5/5 measures, Δ 0** | GSTR-1 6,480 · 3B 6,480 · ITC 7,200 · HSN 6,480 · Table 4 + zero/exempt 36,000; payable 0, carried forward 720 |

`check-returns.ts` previously defaulted to a firm code that no longer exists (`sharma-traders`); the default now points at the seeded firm it was written for (`sharma-electronics-pvt-ltd`). The harness fails loudly on an unknown code.

## 5. Responsive and browser gate

Playwright/Chromium against `npm run dev`, 10 core screens × 3 widths = **30/30 cells pass**:

| Widths | 320 · 768 · 1440 |
|---|---|
| Screens | CA console, firm dashboard, masters, vouchers, new voucher, returns, register, cash book, bank book, group summary |
| Checks | `document.documentElement.scrollWidth <= viewport width` (no horizontal page scroll) |

- Console errors: **0**. Failed HTTP requests: **0**.
- Two real defects were found and fixed: a 404 (fixed by serving the brand mark as `src/app/icon.png`) and 320 px horizontal overflow (wide tables now scroll inside their own box; topbar and keybar wrap/scroll).
- Hover-only affordances: none found; every action is a visible link or button.

## 6. Login limiter, executed against the running app

Six sequential sign-ins for a throwaway address:

| Attempt | Response |
|---|---|
| 1–5 | "Email or password is incorrect" |
| 6 | "Too many sign-in attempts. Try again in 15 minutes." |

Unit coverage (9 tests) additionally proves: identity scope blocks at 5, account scope blocks across IPs at 10, client scope blocks an address spray at 30, windows release on time, success clears identity + account, keys normalise case/space, pruning bounds memory, and the message never leaks the email or account existence.

## 7. Build output

`next build` emits the 5 API handlers and 21 page routes listed in `ARCHITECTURE.md` §8, plus the static `/icon.png`. All app routes are dynamic (`ƒ`) because they read the session cookie — expected, not a regression.

## 8. Provenance and remaining evidence

- **M1 procedure:** tag `r1.0.0-rc1` is created from the commit that contains this report; the tree is verified clean, then a build is produced from `git archive` of the tag with `npm ci`, `npm run build`, `npm test`. The tag build result is reported to the owner with the release. No source code differs between the measured tree and the tag — the only later changes are this `docs/` folder and the one-line harness default above (scripts are not part of the app build).
- **CI:** `.github/workflows/nexora-books.yml` at the repository root runs typecheck → test → build on push/PR touching `nexora-books/**`. **First run pending:** it executes when the branch is pushed to GitHub; this machine has not pushed.
- **Not covered here, by design:** staging acceptance (M6) and the CA's sign-off of GST outputs (O4) require the owner's host and CA. No claim is made that they passed.
- **Migrations:** baseline generated (`drizzle/0000_*.sql`, 17 tables) and `DB_SCHEMA.sql` dumped from the live database; migrate script wired.