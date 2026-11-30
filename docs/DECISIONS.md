# Decision record — Nexora Books R1

Append-only. Every entry states what was chosen, what was rejected, and what it costs. Dates are local build dates. "Owner countersign" means the decision is documented here but formal acceptance happens with the M7 card or the O2/O3 sign-off.

| # | Date | Decision | Status |
|---|---|---|---|
| D1 | 2026-11-29 | SQLite + application-layer tenancy | Accepted |
| D2 | 2026-11-29 | Login rate limiting: fixed window, in-process | Accepted |
| D3 | 2026-11-29 | Import via route handlers, 25 MiB cap | Accepted |
| D4 | 2026-11-29 | Returns are prepared and exported; no GSTN | Accepted (order constraint) |
| D5 | 2026-11-29 | Voucher series advanced atomically in the posting transaction | Accepted |
| D6 | 2026-11-29 | CSRF posture: SameSite=Lax cookie + Next action origin checks, no token | Accepted |
| D7 | 2026-11-29 | Rotation script writes no audit rows | Accepted limitation |
| D8 | 2026-11-29 | Money as SQLite `REAL` + `round2()` | Accepted — medium, owner countersign |
| D9 | 2026-11-29 | Legacy Vite SPA and walkthrough retained, labelled demo | Open — O3 |
| D10 | 2026-11-29 | Login input placeholder uses a fake `.test` address | Accepted — revisit before production |
| D11 | 2026-11-29 | One pm2 fork, one writer | Accepted |
| D12 | 2026-11-29 | Audit trail is a SHA-256 hash chain "lite" | Accepted — scope note |

---

## D1 — SQLite with application-layer tenancy

**Chosen:** one SQLite file (WAL) per installation; tenancy enforced by `requireFirmAccess` and by scoping practice queries on `session.caFirmId`.

**Rejected:** the blueprint's Postgres + row-level security, and per-client database files.

**Why:** R1 must run at near-zero cost on one persistent disk; synchronous Drizzle calls keep voucher posting simple; the schema is written to stay Postgres-portable.

**Cost:** a tenancy bug is a code bug, not a database guarantee. Mitigations: the guard is required on every firm route (verified in `SECURITY_AUDIT.md`), foreign codes fail closed, and the audit/import/lifecycle harnesses exercise cross-firm access. Moving to Postgres + RLS is the documented exit path (`deploy/RUNBOOK.md` §10).

## D2 — Login rate limiting

**Chosen:** fixed-window counters keyed three ways — identity `email|ip` (5 attempts / 15 min), account `email` across IPs (10 / 15 min), client `ip` (30 / 15 min). Only failures count; a success clears identity and account. Clock is injectable for tests.

**Rejected:** no limiter; sliding log; database-backed counters.

**Why:** cheap, deterministic, and stops both a single-account guesser and an address spray. Fixed windows let one extra burst through at a window boundary — acceptable for an internal practice tool.

**Cost:** counters live in process memory. Correct for one pm2 fork (D11); nonsense behind multiple instances or a restart. Before any multi-instance deployment, move the counters to a shared store. `X-Real-IP` from nginx is used; `X-Forwarded-For` is not trusted.

**Evidence:** 9 unit tests; live run — attempts 1–5 return the generic error, attempt 6 returns "Too many sign-in attempts. Try again in 15 minutes." (`TEST_REPORT.md` §4).

## D3 — Import through route handlers

**Chosen:** `POST /api/import/preview` and `POST /api/import/commit`, multipart or JSON, 25 MiB cap, `confirm=true` required to write.

**Rejected:** a server action; streaming parser.

**Why:** a Tally "Masters and Transactions" export for a busy year is several megabytes; route handlers carry that reliably and keep preview/commit error shapes identical. The CA must read the preview before anything is written.

**Cost:** two extra endpoints and a hand-written body reader (`importHttp.ts`) with its own tests.

## D4 — No GSTN connectivity

**Chosen:** compute, snapshot, export; the CA files on the portal and records the ARN here.

**Why:** the order forbids it, and no GSTN credentials exist. This is a feature: nothing to leak, no API deprecation risk, no filing liability for the software.

## D5 — Voucher numbering

**Chosen:** `PREFIX/FY/NNNN`, sequence held in `voucher_series` and advanced with `UPDATE … RETURNING` inside the same synchronous transaction that inserts the voucher. A gap checker exists in `numbering.ts`.

**Rejected:** deriving the next number from `COUNT(*)` or array length (the prototype's bug: collides under concurrency and GSTR-1 Table 10 is legally load-bearing).

**Cost:** altering a cancelled voucher still consumes issue only through the same path; no gaps are possible by construction, and the harness proves uniqueness per file/FY.

## D6 — CSRF posture without tokens

**Chosen:** session cookie `SameSite=Lax`, `HttpOnly`, `Secure` in production; POST APIs accept only same-origin JSON/multipart (no CORS headers issued); server actions rely on Next's origin check.

**Why:** `Lax` withholds the cookie from cross-site POSTs, which is the attack surface here. Tokens would add per-form plumbing without a demonstrated gap.

**Cost:** a future need for cross-site embedding or a `SameSite=None` cookie would require tokens.

## D7 — Credential rotation writes no audit rows

**Chosen:** `scripts/rotate-credentials.ts` regenerates passwords and deletes sessions, and is documented as demo-only.

**Why:** it predates the audit surface and is meant for disposable pilot data.

**Cost:** rotating a real practice's admin password through this script leaves no audit trace. In production use the CA reset flow in `/ca/users` instead. Recorded as a limitation, not silently fixed, because the correct replacement is a product decision.

## D8 — Money as REAL (medium risk, accepted)

**Chosen:** amounts are SQLite `REAL`, with `round2()` applied at domain boundaries and before display/posting comparisons.

**Rejected:** integer paise; Postgres `numeric`.

**Why:** fast to build; the pilot's volumes are small; all arithmetic funnels through `money.ts`.

**Cost:** binary floating point cannot represent every paise exactly. Sums of many lines can drift in the last digits; Dr = Cr is checked after rounding. **Owner countersign required.** Recommended exit: integer paise columns or Postgres `numeric` before R2 volumes.

## D9 — Demo surfaces stay, labelled

**Chosen:** R1 ships `nexora-books` only. The legacy Vite SPA prototype and the static walkthrough remain in the repository tree as demo content.

**Why:** they are earlier owner work; discarding them is the owner's call. The walkthrough's mock OTP/payment must never be presented as product behaviour.

**Status:** open — owner decision O3. Until signed, no release artifact links to them as the product.

## D10 — Login placeholder address

**Chosen:** the login email input keeps a placeholder of the form `ca.admin@nexora.test`. No password hint, no mention of `seed-credentials.txt`.

**Why:** `.test` is a reserved, non-routable domain; it communicates the shape of an address without advertising a real account.

**Cost:** cosmetic; change to a neutral label before a public launch. Recorded so the next person does not mistake it for a seeded account.

## D11 — One process, one writer

**Chosen:** pm2 fork mode, one instance; `next start -H 127.0.0.1`.

**Why:** SQLite writers serialise anyway; the rate limiter is in-process; one process makes memory state coherent.

**Cost:** no zero-downtime multi-instance scaling. `pm2 reload` restarts briefly; see the downtime table in the runbook.

## D12 — Audit trail is a hash chain, not a certified EDP audit

**Chosen:** append-only `audit_events`, each row committing to the previous row's SHA-256. Verification walks the chain.

**Why:** the Companies (Accounts) Amendment Rules 2021 Rule 3(1)(d) expectation for an edit log is met in spirit; a certified EDP audit product is out of R1 scope.

**Cost:** an attacker with database write access can rewrite the whole chain from a point. The control detects casual tampering; backups and file permissions are the real defence.

---

## Open decision log

| Date | Request | Requester | Disposition |
|---|---|---|---|
| 2026-11-29 | Add CI at repository root (`nexora-books.yml`) | build | In scope, M3 deliverable |
| 2026-11-29 | Host/spend (O1) | owner | **Resolved** — Hostinger VPS `189.72.183.121`, shared with existing Caddy/Docker sites; app binds `172.17.0.1:3000` |
| — | R2 exclusions (O2), demo labelling (O3), CA signer (O4) | owner | **Awaiting owner** |