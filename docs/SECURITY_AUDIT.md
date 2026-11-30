# Security audit — Nexora Books R1

- **Scope:** `nexora-books/` application, its five API routes, the deploy kit, and the release artifact definition
- **Method:** every auth path read in source (not assumed), live login-limit run, dependency audit, ignore/tracked-file scan, deploy-kit review
- **Result:** **0 critical, 0 high open.** Three medium risks accepted in writing (`DECISIONS.md` D2, D7, D8); two low notes (D10, no CSP yet).

## 1. Authentication

| Control | Implementation | Evidence |
|---|---|---|
| Password storage | scrypt, 16-byte random salt, 64-byte key, `scrypt$salt$hash`; comparison with `timingSafeEqual` | `src/lib/server/password.ts` |
| Session token | random UUID (v4), stored in `sessions` with expiry, joined to the user on every request | `src/lib/server/session.ts` |
| Session cookie | `httpOnly: true`, `sameSite: 'lax'`, `secure: process.env.NODE_ENV === 'production'`, `path: '/'` | `session.ts` cookie write |
| Logout | Deletes the session row and clears the cookie | `logout()` |
| Inactive user | Login and `getSession` reject `isActive = 0` | `session.ts` |
| Login error | Single message "Email or password is incorrect" — no account existence oracle | `session.ts` |
| Rate limiting | See §2 | `rateLimit.ts` + 9 tests + live run |

## 2. Login throttling

Fixed windows keyed `email|ip` (5/15 min), `email` across IPs (10/15 min), `ip` (30/15 min). Only failures increment; success clears identity and account; expired windows prune. Client IP is taken from nginx `X-Real-IP`; `X-Forwarded-For` is not trusted.

Live evidence (running app, 2026-11-29): attempts 1–5 returned the generic error; attempt 6 returned `Too many sign-in attempts. Try again in 15 minutes.`

**Accepted limitation (D2):** counters are in-process. Correct for the single pm2 fork (D11). A multi-instance deployment requires a shared store first. A restart clears counters — a determined attacker gets a fresh budget per restart, which is acceptable for an internal tool behind TLS.

## 3. Authorization matrix — API routes (audited one by one)

All five routes require a valid session. CA-side = `ca_admin` or `ca_staff`.

| Route | Session | Role rule | Firm scope rule | Writes? |
|---|---|---|---|---|
| `GET /api/ca/companies` | required | CA-side only, else 403 | query limited to `session.caFirmId` | no |
| `GET /api/firms/[code]/backup` | required | any role | CA-side: firm.caFirmId = session's; client: firm = `defaultClientFirmId`; else 403 | no (read/export) |
| `GET /api/firms/[code]/returns` | required | any role | same firm rule as backup | no |
| `POST /api/import/preview` | required | CA-side only, else 403 | parsing only; no firm touched | no |
| `POST /api/import/commit` | required | CA-side only, else 403 | firm is created under `session.caFirmId` | yes, only with `confirm=true`, else 409 |

Unknown firm codes return 404; unauthorized firms return 403 without revealing data. Backup and returns responses carry `cache-control: no-store`; backup is sent as an attachment.

**Pages and actions:** every `/firm/[code]` route and its server actions call `requireFirmAccess` (verified call sites in the layout, all 12 firm pages, and the firm actions file). CA console queries are scoped in SQL by `session.caFirmId`. Firm-role write actions check role in the service layer.

## 4. Audit trail

Append-only `audit_events`, each row hashing the previous row's hash plus a canonical payload (SHA-256). Login, logout, voucher create/alter/cancel, import, filings, snapshots and credential issues record events. `/ca/audit` verifies the chain on load and reports the first break; the import, lifecycle and filing harnesses all end with "audit hash chain still verifies".

**Scope note (D12):** this detects casual tampering; it is not a certified EDP audit product. Database write access can rewrite the chain from a chosen point — file permissions, off-box backups and disk snapshots are the real defence.

## 5. Transport and headers

From `deploy/nginx-nexora.conf` and `deploy/ecosystem.config.js`:

- TLS 1.2/1.3, certificate from Let's Encrypt (or Lightsail managed TLS).
- `Strict-Transport-Security: max-age=31536000; includeSubDomains`.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`.
- App bound to `127.0.0.1:3000`; nginx is the only public listener. The runbook includes the `ss -ltnp` check that port 3000 is not reachable externally.
- Static assets: long-lived immutable cache; HTML/app responses not cached.
- **Low finding:** no Content-Security-Policy is set. The app serves only its own assets and uses no third-party scripts, so the residual risk is low; add a report-only CSP at first deploy and tighten it.

## 6. Dependencies, secrets, artifact

| Check | Result |
|---|---|
| `npm audit --omit=dev` | **0 vulnerabilities** (2026-11-29) |
| `seed-credentials.txt` | ignored by `.gitignore:5`; **not tracked** |
| `.env*` | ignored (`:6`), with `!.env.example`; example lists **names only** |
| `data/`, `*.db` | ignored (`:3`) — the database and backups never enter git |
| Tracked files matching seed/`.env`/`.db` | none |
| Release tarball (`deploy/ship.sh`) | excludes `node_modules`, `.next`, `data`, `backups`, `.env*`, `*.log`, `seed-credentials.txt` |
| Login page copy | "Logins are issued by your CA firm." — no password, no reference to the seed file |
| GSTN credentials | none exist; no outbound GSTN client in the codebase |

**Tooling note (honest):** `gitleaks` is not installed on this machine, so the M1 secret scan used equivalent grep/ignore/tracked-file checks above rather than the named tool. Run gitleaks on the pushed branch as the final pre-tag step.

## 7. Findings register

| # | Severity | Finding | Disposition |
|---|---|---|---|
| 1 | Medium | Money stored as `REAL` | Accepted in writing — D8; owner countersign; exit = integer paise or Postgres `numeric` |
| 2 | Medium | In-process rate limiter resets on restart / not multi-instance | Accepted — D2; shared store before scaling |
| 3 | Medium | Rotation script leaves no audit rows | Accepted limitation — D7; use CA reset flow in production |
| 4 | Low | No CSP header | Add report-only CSP at first deploy |
| 5 | Low | Login email placeholder `ca.admin@nexora.test` | Cosmetic — D10; replace before public launch |
| 6 | Info | gitleaks not executed locally | Run on pushed branch at M1 |

No open critical or high items. Nothing in the application accepts a path from the user into the filesystem, evaluates user code, or renders user HTML unescaped; imports are parsed as text/XML and normalized, and the import parser rejects oversized bodies with 413.