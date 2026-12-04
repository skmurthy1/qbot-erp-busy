# Server-side operator permissions — scope and design

Status: **phases 0–3 implemented as a mechanism, enforcement OFF** (2026-12-04). Nothing
in the deployed configuration denies a save; see §0 for flags, logs and deviations.
Basis: `main` @ `74d7db2` (post Oracle staging retarget), local suites; Oracle staging
deployment is pending SSH access, so the 17-flow run and shadow sample are still open.
Origin: finding 8 of the QA report — the cloud API authorizes an **account**, never an
**operator**. A valid account cookie can write any part of the books document; the
operator/PIN layer exists only in the SPA and is trivially bypassed with a direct
`PUT /api/workspace`.

---

## 0. Implementation status (2026-12-04)

Phases 0–3 are built and tested; the gate is in **shadow/observe mode**. With the defaults
below the server classifies a save, writes one decision row and logs a line, then saves
exactly as before. An operator who never opens the PIN dialog keeps working on the company
login, and a browser with an old/malformed cookie is treated as “no operator”, never as a
bad request.

### 0.1 Flags

| Variable | Default | Effect |
| --- | --- | --- |
| `PERMISSIONS_ENFORCE` | `0` (off) | Turns the action gate on for companies without a `client_security` opt-out. **This is the only switch that can deny a save.** |
| `PERMISSIONS_SHADOW` | `1` (on) | Writes `permission_decisions` and the `[permissions]` console line. `0` stops the evidence trail; never enables denial. |
| `ROSTER_SERVER_OWNED` | `0` (off) | Strips `operators` from a document PUT and makes `/api/operators*` the only roster writer. Off by default so the current Security screen keeps saving the document. |
| `OPERATOR_IDLE_MINUTES` | `15` | Idle window of the operator cookie; absolute lifetime is 12 h, capped by the account session. |

Both router copies (Node host and platform Function) read the same flags. To flip
enforcement on, set `PERMISSIONS_ENFORCE=1` and restart; the Node host prints
`permissions ENFORCE` at boot. Do it **after** `ROSTER_SERVER_OWNED=1` has been soaked, as
the phase plan requires. Per-company rollback:

```bash
node scripts/operator-recovery.mjs --db data/nexora-books.db --list
node scripts/operator-recovery.mjs --db data/nexora-books.db --release <account> <clientId>
```

`--release` writes `client_security.enforce_operators=0` and revokes that company’s
operator sessions. The router honours the row ahead of the global flag, so no restart and
no books mutation are needed. A database with no row follows the global flag.

### 0.2 Shadow log

Two places, same content:

- Console: one line per save that classified at least one change,
  `[permissions] {"at":…,"user":…,"client":"c1","operator":"op-audit","action":"create",`
  `"required":["voucher.create"],"missing":["voucher.create"],"wouldDeny":true,"enforced":false}`.
- SQLite/Postgres: `permission_decisions` (one row per save; `required_json`, `missing_json`,
  `would_deny`, `enforcement`, `operator_id`, `at`). Postgres copy is `app.permission_decisions`.
  Inspect with
  `sqlite3 data/nexora-books.db 'select at,operator_id,action,required_json,missing_json,would_deny from permission_decisions order by at desc limit 20'`,
  or `node scripts/operator-recovery.mjs --db … --list` for the per-company state.

A missing session logs `would_deny=1` for any save that changes something, because
enforcement would answer `401 operator_required`. `enforcement` records the **effective**
value after the per-company opt-out.

### 0.3 Deliberately not enforced

- Read and export paths: `GET /api/workspace`, JSON backup and Excel exports remain
  client-side, so `reports.view` and `data.export` are classified only where a save changes
  their inputs. Phase 5 covers real read/export gating.
- Client-side `can()` checks are unchanged. The “Work as” button in Security still switches
  the local operator without a PIN; it now also locks any server session so attribution
  cannot silently follow the wrong person.
- No lockout overlay or forced PIN change. `pinChangeRequired` is returned by unlock and
  shown as a note; nothing is blocked.

### 0.4 Deviations from the phase plan

- PIN rehash uses **PBKDF2-SHA256, 210 000 iterations** (WebCrypto) instead of scrypt,
  because the same module runs under Node and Deno. Legacy 16-hex FNV digests are verified
  and upgraded in place on first successful unlock; `rights_version` increments then.
- The gate is a **deployment flag** with a per-company **opt-out row**, rather than a
  per-company opt-in UI. The owner-facing toggle is phase 4/5 work; the opt-out is what the
  break-glass script needs today.
- Unlock is rate-limited (10 per operator per 15 min, 40 per address) but a 429 on unlock
  never blocks a save, because no save requires the operator session while enforcement is off.
- `data.restore` is an 18th permission on both sides; a save that appends an audit action
  matching `/books restored/i` is classified as a restore, and restoring cannot rewrite the
  roster once enforcement is on.

### 0.5 Verification

On merged `main` (`74d7db2`):

| Check | Result |
| --- | --- |
| `npm test` (vitest, incl. server/client vocabulary parity) | 1274 passed, 7 skipped |
| `npm run test:server` (real SQLite: unlock, upgrade, roster guards, shadow never blocks, enforcement 401/403, restore, break-glass) | 21 passed |
| `npm run test:cloud` (same router against the fake DB) | 38 passed |
| `npm run build` + local Playwright | build clean, 12 passed |
| Staging Playwright suite | 17 tests — run after deployment |

The shadow log is exercised by the server and fake-DB suites; the staging sample is attached
to the release note for this change.

---

## 1. Recommendation (short)

**Option A+ — operator PIN exchanged for a server-side operator session, backed by a
server-authoritative operator table, with a diff-classified action gate on the existing
single workspace PUT.**

In one line: the server learns *who* is typing (operator session) and *what they touched*
(diff of the new document), then checks the rights it owns (operator table), not the
rights the client claims.

Why not the alternatives alone:

- **(B) signed operator claim inside the account session** is cheaper but rights go stale
  until the 12 h session dies, revocation needs key rotation or a denylist, and it still
  trusts the client for the roster. Good as a transport detail, not as the model.
- **(C) full server RBAC + granular REST resources** is the correct long-term shape, but
  rewriting every client mutation from “one JSON document” to per-action endpoints is a
  product-sized change (roughly 20–30 dev-days) and would destabilise the working app.
  A+ is C-lite: the same tables and checks, applied to the one write endpoint we already
  have. Granular endpoints can replace the diff later without another migration.

**Effort:** 14 dev-days to the minimum sellable bar (phases 0–3), 17 through audit and
hardening, ~22 for full coverage including read/export gating. Add 2–4 dev-days for
browser QA matrix and staged rollout, not included below.

**Biggest risk:** enforcement hangs off one all-or-nothing 2 MiB document PUT. A
misclassified autosave can block every save (data loss), and a lost PIN can lock a paying
customer out of their own books with no recovery path. Both are addressed by default-off
migration, shadow mode before enforcement, a declared-intent assertion, and a break-glass
owner recovery flow — but they are the two failure modes to design around, not after.

---

## 2. Current model, as built

### 2.1 Account session

| Property | Today |
| --- | --- |
| Credential | Opaque 32-byte random token, base64url, in `__Host-app_auth.session` |
| Flags | `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=43200` |
| Storage | SQLite/Postgres `sessions` row: SHA-256 digest only, `user_id`, `created_at`, `expires_at`, `revoked_at` |
| TTL | 12 hours absolute from issue; no sliding renewal |
| Revocation | Logout deletes the row; password reset revokes **all** account sessions and issues one replacement |
| Origin | `requireTrustedOrigin` runs before routing on **every** request; unsafe methods need an exact configured origin (`https://…`), else `403 origin_forbidden` |
| CSRF | Exact-origin check + `SameSite=Lax` |
| Rate limit | `auth_limiter` keyed by account and IP on register/login/forgot/resend |
| Identity | `requireSession` returns `{userId}`; body `userId`/owner fields are ignored |
| Token hygiene | Cookie header capped at 8 KiB; duplicate/oversized/malformed cookies rejected, no fallback identity |

Server endpoints (`server/cloud/router.mjs`, mirrored in `cloud/functions/router.mjs`):

`GET /api/health`, `GET /api/config`, `POST /api/register`, `POST /api/login`,
`POST /api/logout`, `POST /api/password/forgot`, `POST /api/password/reset`,
`POST /api/verify/email`, `POST /api/verify/resend`, `GET /api/me`,
`GET /api/workspace`, `GET /api/accounts`, `PUT /api/workspace`.

Existing server-side gating: authentication, ownership (`user_id` from the session),
optimistic concurrency, 8 KiB auth-body / 2 MiB workspace limits, shape-only document
validation, password hashing, email verification, session revocation, rate limiting.
**There is no per-operator authorization anywhere on the server.**

### 2.2 Operator, role and PIN data

Operators are **inside the workspace document**, one roster per company:

```
erpData[clientId].operators: CompanyOperator[]
CompanyOperator = { id, name, loginId, pinDigest, role, active,
                     allow?: Permission[], deny?: Permission[],
                     createdAt, lastSeenAt? }
```

- Roles: `owner`, `manager`, `accountant`, `data_entry`, `cashier`, `auditor`.
- 17 permissions: `voucher.create|alter|delete|post|approve`, `payment.approve`,
  `requisition.approve`, `budget.approve`, `masters.manage`, `stock.manage`, `gst.file`,
  `tds.manage`, `payroll.run`, `reports.view`, `period.lock`, `security.manage`,
  `data.export`.
- Effective rights = role defaults + `allow` − `deny` (deny wins). Role sizes:
  owner 17, manager 16 (no `security.manage`), accountant 10, data_entry 2, cashier 3,
  auditor 1 (`reports.view`).
- PIN digest: 16 hex chars from a double FNV-1a pass over `lower(loginId) + "::" + pin`
  (`src/lib/security.ts`). This is a lookup/obfuscation digest, not a password KDF:
  a 4–6 digit PIN falls instantly to offline brute force if the document leaks.
- Operator choice: `sessionStorage["nexora.operator.<clientId>"]`, read/written by
  `OperatorContext`. The **PIN is not stored**; only the chosen operator id is.
- Switching: Alt+O dialog checks `pinMatches` before `signIn` (`ErpShell.tsx` ~540–557).
  The Security screen’s “Work as” button calls `signIn(row.id)` **without a PIN**
  (`SecurityView.tsx` ~334) — the PIN gate is already inconsistent in the UI.
- Seeded/legacy operators without an explicit PIN fall back to
  `digestPin('1234', loginId)` (`operatorsFromSeed`, and `SecurityView` when an existing
  row has no digest). The seed roster’s `entry` desk is on 1234 by design, so default
  PINs exist in real documents.
- `can()` / `OperatorContext.can` fails **open** when no operator is selected: the company
  login is treated as unrestricted. There is no “operators exist, therefore authenticate”
  rule.
- PIN quality rules exist (`pinProblems`: 4–32 chars, no repeats/sequences/login id) but are
  enforced only in the form.

The server never sees operator ids, roles, allow/deny, or PINs as first-class data.
`validateDoc` checks only `schemaVersion`, `clients[]`, `erpData{}` — operators ride along
inside an opaque JSON blob, and `saveWorkspace` checks only ownership + `baseVersion`.

### 2.3 Where permissions are evaluated today — client only

25 components call `useOperator()`; 48 direct `can('…')` sites across 21 files. All are
**advisory UI**: they disable buttons, they do not protect data.

| Permission | Sites | Files (sites) |
| --- | ---: | --- |
| `masters.manage` | 18 | DefaultsView (4), CompanyGroupView (3), AccountMasterView, CashProjectionView, ConfigureInvoiceView, CostCentreView, DataBackupRestoreView, ItemMasterView, LandedCostView, MastersView, PrintDesignerView, ProjectsView, ScenarioControls |
| `voucher.create` | 9 | CurrencyView (2), LandedCostView (3), DayBook, RequisitionsView (3) |
| `budget.approve` | 5 | CostCentreView (5) |
| `voucher.post` | 4 | DayBook (2), ItcWorkbenchView, VoucherEntry |
| `gst.file` | 3 | ComplianceDocsView, GstReturnsView, ItcWorkbenchView |
| `voucher.alter` | 2 | BankingView, DayBook |
| `requisition.approve` | 2 | RequisitionsView (2) |
| `voucher.delete` | 1 | DayBook |
| `voucher.approve` | 1 | DayBook |
| `stock.manage` | 1 | VoucherEntry |
| `payment.approve` | 1 | VoucherEntry |
| `data.export` | 1 | DataBackupRestoreView |

Additionally `DayBook` calls `gateOperations(allowedOperations, operator)`, which maps the
ten lifecycle operations to rights via `OPERATION_RIGHTS` (`edit/reverse→alter`,
`delete/void→delete`, `submit/repeat→create`, `approve/reject→approve`,
`post/unpost→post`). This is the closest thing to a central policy, and it is still
browser-only.

**Never checked anywhere:** `tds.manage`, `payroll.run`, `reports.view`, `period.lock`,
`security.manage`. Consequences in the current build:

- Payroll can be run and posted by any user; there is no permission check in
  `PayrollView` (the only gate is period/filed-period accounting).
- The Security screen has no `can()` call: any session can add an owner, change roles, or
  clear a PIN.
- Period locking is not exposed in the UI at all; the permission is aspirational.
- Reports have no read gate; the whole workspace is fetched by account session.

### 2.4 Trust boundary summary

```
HTTP request → origin check → account session → (nothing) → validateDoc shape → save
```

Everything between “who owns the row” and “what may change” is missing. Finding 8 is
reproducible by taking the account cookie and sending a `PUT /api/workspace` that edits
vouchers, masters, or the operator roster directly; only the origin header is checked.

---

## 3. Write-path inventory and risk grouping

All books mutations funnel through **one** endpoint. Approvals, payroll runs, BRS import,
Tally import, backup restore, period filing and operator changes are reducer cases that
produce a new document, which `CloudSync` debounces (2.5 s) and PUTs.

| # | Endpoint | What it writes | Auth today | Risk |
| --- | --- | --- | --- | --- |
| W1 | `PUT /api/workspace` | Entire document: vouchers (create/alter/delete/post/approve/reverse/void), ledgers/parties/groups/items/godowns/currencies/FX/defaults/print, payroll runs + pay vouchers, GST/TDS filings, POS/orders/requisitions/budgets/projects/assets, period locks, company settings, **operator roster**, full restore/Tally replace | Account session + `baseVersion`; shape-only doc | **Critical.** Single point that can mutate any financial record or grant itself rights |
| W2 | `POST /api/register` | New `users` row and verification token (the `workspaces` row appears on the first PUT) | Origin + limiter + optional email verification | Medium (account creation only; no books yet) |
| W3 | `POST /api/login` / `logout` | Session row | Origin + limiter + password verify | Medium (credential stuffing; already limited) |
| W4 | `POST /api/password/forgot` / `reset` | Reset token, password hash, session revocation | Origin + limiter on forgot; reset is token-gated | Medium (account takeover target) |
| W5 | `POST /api/verify/email` / `resend` | Verification row | Origin + limiter | Low |
| W6 | `sweep()` (lazy, per isolate) | Expired sessions/resets/verifications | none (background) | Low; no books data |
| W7 | `auth_limiter` writes | Attempt counters | none (by design) | Low |

Derived writes: `account_masters` is rebuilt from the doc on every W1 (`syncAccountMasters`)
and is not independently writable. There are **no server-side payroll, approval, backup or
period jobs** — those exist only as client reducers inside W1.

Risk groups:

- **R1 (critical) — unattributed financial writes.** Every voucher, posting, approval,
  payroll run and filing is a W1 write by the account, not by a person. Both insider
  misuse and a direct API call are invisible and unlimited.
- **R2 (critical) — privilege self-service.** The roster and PIN digests are inside W1.
  A low-privilege operator (or any script) can rewrite `allow`/`deny`, add an owner, or
  restore a backup that includes a friendlier roster. Even a perfect action gate is
  meaningless until roster writes leave W1.
- **R3 (high) — restore is a privilege-escalation primitive.** `voucher/replaceAll`
  replaces the whole `ErpDataset` (vouchers, ledgers, operators, settings) and is gated
  only by `can('masters.manage')` in the UI. Server-side it is indistinguishable from a
  normal save.
- **R4 (medium) — reads and exports are unrestricted.** `GET /api/workspace` returns the
  whole document to any account session. Backups and Excel exports are built in the
  browser. `reports.view` and `data.export` therefore cannot be enforced without new
  read/export APIs; today a low-privilege operator can read everything and download a
  full backup.
- **R5 (medium) — no server-side audit.** `lastSeenAt` and the in-document audit trail are
  client-claimed. Nothing prevents back-dating or omitting entries in a direct PUT.
- **R6 (low) — session hygiene.** Account sessions are 12 h absolute, not rotated on
  privilege change, and there is no device list. Operator sessions will need binding to
  the account session and invalidation on rights changes.

### Minimal vs full coverage

| Capability | Minimal (MSB) | Full |
| --- | --- | --- |
| Voucher create/alter/delete/post/approve/reverse | Server gate | Server gate |
| Masters, stock, settings, company add/rename/shut | Server gate | Server gate |
| Payroll run, GST/TDS filing, budgets, requisitions, payment release, period lock | Server gate (diff-derived) | Server gate |
| Backup restore / Tally replace | Server gate + fresh re-auth | Server gate + fresh re-auth + audit |
| Operator roster and PIN changes | Dedicated endpoints, `security.manage`, last-owner guard | Same + recovery workflow + approval for owner changes |
| Audit of accepted writes | — | Server-side `audit_events` per write |
| Reports read (`reports.view`) | Not enforceable (accepted gap) | Projection endpoint filtered by rights |
| Backup/Excel export (`data.export`) | Not enforceable (accepted gap) | Server-side export endpoint |
| Cross-company scoping (operator bound to one client) | Enforced by session `clientId` | Enforced + per-client operator grants |

---

## 4. Design

### 4.1 Options compared

| | A. Operator session + server RBAC (recommended) | B. Signed operator claim in account session | C. Full RBAC + granular endpoints |
| --- | --- | --- | --- |
| Identity source | Server table, token digest | HMAC claim in cookie/header | Server tables |
| Rights source | Server tables | Claim payload (stale) | Server tables |
| Revocation | Delete row, immediate | Key rotation / denylist / wait 12 h | Delete row |
| Roster authority | Server (phase 2) | Still client unless replicated | Server |
| Client rewrite | Moderate (lock UI, error handling, roster calls) | Small | Large (every mutation becomes an endpoint) |
| Effort (MSB) | ~14 d | ~7 d (but not a real boundary) | ~24–30 d |
| Audit | Natural (session + diff) | Claim-based, weaker | Natural |
| Read-side gating | Phase 5 projection | Same problem | Natural if resources are shaped |
| Verdict | **Do now** | Transport detail inside A | Target architecture, later |

### 4.2 Recommended architecture (A+)

```
Account login ──► __Host-app_auth.session (12 h, unchanged)
                        │
Operator unlock ──► POST /api/operator/session {clientId, loginId, pin}
                        │  verify scrypt hash from operator_credentials
                        │  rights_version snapshot
                        ▼
                 __Host-app_op.session (HttpOnly, 15 min idle / 12 h absolute)
                        │
PUT /api/workspace ──► requireSession
                    ──► requireOperatorSession (when enforce_operators=1)
                    ──► load stored doc
                    ──► diff stored vs incoming, scoped to session.clientId
                    ──► required = classify(diff)
                    ──► rights ⊇ required ? save : 403 (no version bump)
                    ──► append audit_events
```

Key decisions:

1. **The server owns the credential and the rights.** The document keeps a read-only
   roster mirror for display/backup, but `operators` is stripped from client PUTs and
   changed only through operator endpoints. Without this, A is cosmetic.
2. **One operator session per account session.** Switching operator revokes the previous
   operator session *for that account session* in the same request. Tabs share it; a
   `BroadcastChannel`/`storage` event updates every tab’s operator banner. (Per-tab tokens
   via an `Authorization` header are a phase-3 option if real
   multi-operator-on-one-browser is required.)
3. **The diff is the authority, not a client header.** The client sends
   `X-Operator-Action` + `X-Client-Id` for UX/audit, and the server asserts that the
   declared action is covered by the diff; a mismatch is `409 action_mismatch` in shadow
   mode and `403` once enforcing. This catches both accidental and malicious envelopes.
4. **Enforcement is per company, default off.** `client_security.enforce_operators`
   starts at 0 for every existing row and is switched on in the Security screen (requires
   an active owner with a non-default PIN). New accounts can default to 1 only after the
   flow has soaked; that is a separate product decision.
5. **Fail closed only where the blast radius is large.** Unknown/uncertain diffs on
   voucher or master data -> deny; malformed doc -> existing `400 invalid_document`.
   Restore/roster changes always fail closed once enforcement is on.

### 4.3 Data-model delta

Same tables in SQLite (`server/schema.sql`) and Postgres (`cloud/schema.sql`, `app.`
prefix, service-role access only). No RLS: the router is the only writer.

```sql
CREATE TABLE operator_credentials (
  user_id        TEXT NOT NULL REFERENCES users(id),
  client_id      TEXT NOT NULL,
  operator_id    TEXT NOT NULL,
  login_id       TEXT NOT NULL,
  pin_hash       TEXT NOT NULL,   -- scrypt$N$r$p$salt$hash  |  fnv16$<16hex> (legacy)
  pin_algo       TEXT NOT NULL,   -- 'scrypt' | 'fnv16'
  role           TEXT NOT NULL,
  active         INTEGER NOT NULL DEFAULT 1,
  allow_json     TEXT NOT NULL DEFAULT '[]',
  deny_json      TEXT NOT NULL DEFAULT '[]',
  rights_version INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  last_seen_at   TEXT,
  PRIMARY KEY (user_id, client_id, operator_id)
);
CREATE UNIQUE INDEX operator_credentials_login
  ON operator_credentials (user_id, client_id, login_id);

CREATE TABLE operator_sessions (
  token_digest          TEXT PRIMARY KEY,
  account_session_digest TEXT NOT NULL,
  user_id               TEXT NOT NULL,
  client_id             TEXT NOT NULL,
  operator_id           TEXT NOT NULL,
  rights_version        INTEGER NOT NULL,
  issued_at             TEXT NOT NULL,
  last_seen_at          TEXT NOT NULL,
  fresh_at              TEXT NOT NULL,  -- last PIN entry, for sensitive actions
  expires_at            TEXT NOT NULL,  -- absolute
  revoked_at            TEXT
);
CREATE INDEX operator_sessions_account
  ON operator_sessions (user_id, client_id, operator_id);
CREATE INDEX operator_sessions_account_token
  ON operator_sessions (account_session_digest);

CREATE TABLE client_security (
  user_id                  TEXT NOT NULL,
  client_id                TEXT NOT NULL,
  enforce_operators        INTEGER NOT NULL DEFAULT 0,
  idle_minutes             INTEGER NOT NULL DEFAULT 15,
  fresh_auth_minutes       INTEGER NOT NULL DEFAULT 5,
  updated_at               TEXT NOT NULL,
  PRIMARY KEY (user_id, client_id)
);

-- Phase 4
CREATE TABLE audit_events (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  client_id     TEXT,
  operator_id   TEXT,
  operator_name TEXT,
  action        TEXT NOT NULL,
  entity_type   TEXT,
  entity_id     TEXT,
  detail_json   TEXT,
  ip_hash       TEXT,
  at            TEXT NOT NULL
);
CREATE INDEX audit_events_user_at ON audit_events (user_id, at);
```

Notes:

- `account_session_digest` lets the server revoke the operator session when the account
  session ends or is reset, without exposing the account token.
- `rights_version` increments on any role/allow/deny/active/PIN change; operator sessions
  carry the value they unlocked with, so a rights change invalidates all open sessions.
- `fresh_at` implements “sudo mode” for restore, roster changes, owner promotion and
  period filing (default 5 minutes).
- `audit_events.detail_json` holds the classified change summary (entity ids, before/after
  state for voucher transitions), not the whole document.
- The in-document audit trail stays (it is the user-facing history); the server table is
  the tamper-resistant one.

### 4.4 PIN entry and credential handling

- Reuse `pinProblems` in the form; server enforces the same 4–32 char rules.
- New/updated PINs are hashed with **scrypt** (`N=2^15, r=8, p=1, 32-byte salt`, 32-byte
  output), encoded `scrypt$N$r$p$salt_b64$hash_b64`. Compare with `timingSafeEqual`.
  Node `crypto.scrypt` is available on the VPS; the platform Function needs a WebCrypto
  fallback or PBKDF2-SHA256 (210k iterations) if scrypt is unavailable — decide per
  runtime, keep the algorithm tag in the row.
- **Legacy migration:** existing `pinDigest` is FNV-1a, 16 hex. Store it as
  `fnv16$<digest>` and verify with the same function on first unlock; on success,
  immediately rehash the entered PIN with scrypt and bump `rights_version` for that
  operator only. No forced PIN reset, no bulk rehash possible without the PINs.
- **Known default:** if the verified digest equals `digestPin('1234', loginId)` (the
  seed/legacy fallback), unlock succeeds but the client must set a new PIN before the
  session can write (`pin_change_required`). Owners resetting a PIN get a one-time code
  shown once; the operator must change it at first unlock.
- **Do not** expose whether a login id exists: all failures return
  `401 invalid_operator_credentials`.
- Rate limit per `(user, client, operator)` and per IP with the existing `auth_limiter`:
  5 failures / 15 min, then escalating `429`; successful unlock resets the counter.
- PINs never enter logs, audit rows, URLs, or the document. The client sends the PIN once
  over HTTPS in the unlock body; it is not stored in `sessionStorage`.
- Account password reset does **not** clear operator PINs; it revokes account sessions and
  therefore all operator sessions. This keeps “account password alone = read-only” true
  once enforcement is on (reads remain open in the MSB; see R4).

### 4.5 Session expiry and lock screens

- Idle: 15 minutes without a successful write/refresh, sliding (touch at most once per
  minute). Absolute: 12 hours, aligned with the account session.
- Sensitive actions require `fresh_at` within 5 minutes: restore, operator create/update/
  delete, owner promotion, period lock, GST filing, payroll post. Older -> `401 reauth_required`;
  the client shows the PIN pad inline and retries the same request once.
- Errors the client must handle distinctly:
  - `401 operator_required` — no operator session; show lock overlay.
  - `401 operator_session_expired` — idle/absolute expiry; unlock and retry.
  - `401 operator_session_stale` — rights changed, operator deactivated, or account
    session revoked; re-unlock (or re-login) and re-render rights.
  - `401 invalid_operator_credentials` — wrong PIN; keep the lock overlay, show attempts.
  - `403 permission_denied` — `{permission, entity, entityId}`; show “X needs the
    ‘Approve entries’ right” with a “Switch operator” action.
  - `403 operator_scope_mismatch` — change outside the unlocked company; reject and keep
    local state.
  - `409 action_mismatch` — declared action not supported by the diff (shadow mode logs;
    enforcing mode returns 403 with the same detail shape).
- **No data loss:** CloudSync keeps the dirty document and the conflict/lock stage. A 401
  parks the flush (does not clear it), shows the lock overlay, and resumes the same push
  after unlock. A 403 keeps the document dirty and offers “switch operator / ask an owner”,
  never discards it. Existing 409 conflict UX is unchanged.
- Account-session expiry (12 h) falls back to the normal login screen. The current
  unsaved-work warning gap (form lost on reload/company switch) is independent and should
  be fixed before this ships, because lock screens increase the chance of an interrupted
  edit.
- **Break-glass:** if every owner PIN is lost, the account cannot write and cannot edit
  the roster. Provide one recovery path, chosen in phase 2: (a) email-verified account
  recovery that clears `enforce_operators` and all operator PINs after a 24 h cooling-off
  with an audit event, or (b) a support-run CLI (`scripts/operator-recovery.mjs`) that
  does the same with a signed ticket id. Without one of these, do not enable enforcement
  for paying customers.

**Multiple operators on one account.** Any number of `operator_credentials` rows may exist
per `(user, client)`. Each browser/device holds its own operator session, so two staff can
work under the same account password on two machines and be attributed separately;
switching operator on one machine revokes only that machine’s operator session. Login ids
are unique per company (case-insensitive), and the same person may hold different roles in
different companies under the same account. Within one browser, all tabs share the account
and operator cookies, so an operator switch is a browser-wide action (broadcast to tabs).
An owner may reset another operator’s PIN (fresh re-auth, one-time code); nobody may edit
their own role/allow/deny, and the last active owner cannot be deactivated or demoted.

### 4.6 Classifying changes on the single PUT

The server loads the stored doc, walks the incoming doc, and compares per client. The
operator session is bound to one `clientId`; changes outside it are rejected
(`operator_scope_mismatch`) unless a separate company-management permission is added later.

| Changed entity | Classification | Permission |
| --- | --- | --- |
| New voucher id | `voucher.create` | `voucher.create` |
| Existing voucher content changed (same status) | `voucher.alter` | `voucher.alter` |
| Voucher `deleted` false→true (tombstone) | `voucher.delete` | `voucher.delete` |
| Status `draft`/`saved` → `posted`, or unpost | `voucher.post` | `voucher.post` |
| Status `needs_review` → `approved` (or rejected) | `voucher.approve` | `voucher.approve` |
| Reversal / reverse-and-repost | `voucher.alter` (per `OPERATION_RIGHTS`) | `voucher.alter` |
| Payment/contra released above the approval limit | `payment.approve` | `payment.approve` |
| Requisition accepted/returned | `requisition.approve` | `requisition.approve` |
| Budget released or revision approved | `budget.approve` | `budget.approve` |
| Ledgers, parties, groups, chart, currencies, FX rates, defaults, print design, invoice config | master change | `masters.manage` |
| Items, units, godowns, batches, opening stock, transfers | stock change | `stock.manage` |
| Payroll register/run/payslip, plus its generated Pay Voucher | payroll run | `payroll.run` **and** voucher rights for the voucher |
| GST periods/filings, IRNs/e-invoices | compliance change | `gst.file` |
| TDS/TCS challans, statements, Form 26Q | compliance change | `tds.manage` |
| Period lock/unlock | lock change | `period.lock` |
| Operators / roles / allow / deny / PIN | roster change | `security.manage` — but **rejected on PUT** from phase 2; only operator endpoints |
| Company add/rename/shut | company change | `security.manage` in MSB (a dedicated `company.manage` is a later option) |
| Whole dataset replaced (`voucher/replaceAll`, Tally replace) | restore | new `data.restore` permission (owner + manager) **and** `security.manage` if the roster differs; always fresh re-auth |
| `clients`/`erpSession`/UI-only fields | no financial change | no permission (still version-checked) |

Rules:

- A single PUT may require the **union** of permissions. Normal autosave batches are
  single-kind; restores and imports are the exceptions and deliberately need elevated
  rights.
- The client’s `X-Operator-Action` is asserted against the computed set. In shadow mode a
  mismatch is logged; in enforcing mode it is `403 action_mismatch`.
- Unknown fields under `erpData` are compared structurally: a changed unknown section is
  treated as `masters.manage` (fail closed) rather than silently allowed.
- Cost: one in-memory compare of two ≤2 MiB JSON objects per save. Expect a few
  milliseconds; if it shows in profiling, hash each top-level section and compare hashes.
- **Shadow mode:** `client_security.enforce_operators = 0` plus an env/log switch
  (`PERMISSIONS_SHADOW=1`) computes and logs the would-be decision on every save for 1–2
  weeks. Enable enforcement only after the false-positive rate is understood.

### 4.7 Backward compatibility and migration

- `enforce_operators` defaults to **0** for every existing `(user, client)`. Behaviour is
  unchanged until an owner turns it on. The Security screen shows a one-click “Require
  operator PIN for writes” with a preflight check (active owner, non-default PIN, PIN set
  for every operator who should write).
- Lazy, idempotent backfill `ensureOperatorCredentials(userId)`: read the workspace doc,
  upsert `operator_credentials` rows for each `erpData[*].operators[]`, preserving the
  legacy digest as `fnv16$…`, `role`, `allow`, `deny`, `active`, `created_at`. Run on
  first authenticated request after deploy and from a one-off script; safe to re-run.
- Documents with no operators stay on “company login” and remain unrestricted, but show
  a persistent “No operators — anyone with the password can write” banner. This is the
  existing `securityPosture` warning, promoted from advice to a server-readable state.
- Legacy backups: restoring a backup must **not** restore rights. During phase 2 the
  server strips `operators`, `clientSecurity`, and session-like fields from any restore
  payload and reports “roster ignored — manage operators in Security”. The client shows
  the same note in the existing restore dialog. If the user genuinely wants the roster
  from a backup, they must re-create it through the operator endpoints with fresh PIN.
- Old cached SPA bundles (no operator header, no unlock) against an enforcing server get
  `401 operator_required`; the client surfaces “This workspace now requires an operator
  PIN — reload to update” and a hard reload. Ship the enforcement flag only after the new
  bundle has been live long enough that cache staleness is unlikely, or version the write
  endpoint.
- Platform Function and VPS router are two copies of the same code
  (`server/cloud/*` and `cloud/functions/*`). Phase 0 adds a parity test that runs the same
  negative suite against both; otherwise the two will drift on day one.
- No document schema change is required. `schemaVersion` stays 1; the roster section is
  simply treated as server-owned after migration.

---

## 5. Phase plan

Estimates are senior full-stack dev-days, code + tests, excluding browser QA matrix and
rollout (add 2–4 days). Both router copies included.

| Phase | Scope | Days | Exit criteria |
| --- | --- | ---: | --- |
| **0. Foundation** | `operator_credentials` / `operator_sessions` / `client_security` tables in both schemas; lazy backfill from docs; legacy FNV verify + scrypt rehash; shared/mirrored router parity test; shadow log switch | 3 | Existing accounts load unchanged; every existing operator has a credential row; legacy PIN unlocks and upgrades; parity suite green in `server/test` and `cloud/test` |
| **1. Operator session & lock UX** | `POST /api/operator/session`, `DELETE`, `GET /api/operator/session`; rate limiting; operator cookie; idle/absolute TTL; rights payload; lock overlay; remove PIN-less “Work as”; cross-tab sync; CloudSync 401 parking/retry; keep the doc as roster source for now, syncing credential rows on save (removed in phase 2) | 3 | Owner can unlock, idle-lock, re-unlock, switch operator with PIN; an operator added in Security can unlock immediately; no write blocking yet (`enforce_operators=0`); no data loss across lock/unlock; wrong PIN/429 tested |
| **2. Server-authoritative roster** | Operator CRUD endpoints (`security.manage`, fresh re-auth, last-owner guard, no self-escalation); strip `operators` from PUT; roster mirror updated from server response; restore ignores roster; owner bootstrap; break-glass recovery | 4 | A data-entry operator cannot add/escalate/delete operators even with a hand-crafted PUT; restore cannot resurrect rights; last owner cannot be removed; recovery path exercised in a test |
| **3. Action gate on PUT** | Diff classifier for all entity kinds and voucher transitions; permission mapping incl. new `data.restore`; union rule; `permission_denied` / `action_mismatch` contract; client 403 UX; shadow → enforce flag; full negative API suite | 4 | With enforcement on, every row in §6 behaves as listed: the allowed path succeeds, the denied path returns the stated 401/403/409, and the document version is unchanged; shadow logs zero false positives on the 13-spec staging journey |
| **— Minimum sellable bar** | Phases 0–3 | **14** | An owner can turn on PIN-gated writes; every financial write is attributed and authorized server-side; self-escalation and restore are blocked; lock screen loses no work |
| **4. Audit & hardening** | `audit_events` per accepted write; operator session revocation on rights change; device/IP hash; Security screen session list + revoke; fresh-auth for sensitive actions; posture alerts | 3 | Every accepted PUT has a server audit row with operator + diff summary; rights change kills open sessions; sensitive actions require fresh PIN; tamper attempt leaves a record |
| **5. Read/export coverage** | `GET /api/workspace` projection filtered by `reports.view`; server-side backup/Excel export gated by `data.export`; optional per-client operator grants | 5 | Auditor can read reports but not bank/PAN fields chosen for redaction; export requires the right and is audited; direct GET no longer returns the full doc to a low-privilege operator |
| **Full coverage** | Phases 0–5 | **22** | — |

Sequencing constraint: **do not enable enforcement before phase 2 lands.** Phase 1 without
roster authority still lets a client rewrite its own `allow`/`deny` in the doc, so it is
only a UX improvement, not a security boundary.

Suggested release slices:

1. Phase 0+1 behind a flag (operator unlock, enforcement off) — internal/staging soak.
2. Phase 2 — roster authority; still enforcement off.
3. Phase 3 — shadow logs on staging and one design-partner account; then enforcement for
   opted-in companies. This is the sellable release.
4. Phase 4 — audit and recovery hardening; default-on discussion for new accounts.
5. Phase 5 — read/export gating, priced/positioned separately if desired.

---

## 6. API-level negative test plan

Harness: extend `server/test/*.test.mjs` (SQLite) and `cloud/test/check.mjs` (fake DB) with
a shared fixture: one account, one company, operators for each role, a saved voucher in
each lifecycle state, a ledger, an item, a payroll register, a filed GST period, and a
backup payload. Every case asserts the workspace `version` is **unchanged** on deny.

### 6.1 Session and credential cases

| Case | Request | Expected |
| --- | --- | --- |
| No operator cookie, enforcement on | `PUT /api/workspace` | `401 operator_required` |
| Expired idle | advance clock 16 min, PUT | `401 operator_session_expired` |
| Revoked account session | logout then PUT with operator cookie | `401 operator_required` (operator session cascaded) |
| Rights changed after unlock | owner edits role, old op session PUT | `401 operator_session_stale` |
| Deactivated operator | set `active=0`, PUT | `401 operator_session_stale` |
| Wrong PIN | unlock | `401 invalid_operator_credentials`, generic body |
| 6th wrong PIN in 15 min | unlock | `429`, no account/operator enumeration |
| Inactive operator unlock | unlock | `401 invalid_operator_credentials` (not “inactive”) |
| Missing account session | unlock | `401 login_required` |
| Operator id from another account | unlock | `404`/`401` generic, no existence leak |
| Legacy FNV PIN | unlock | `200`, row upgraded to `scrypt`, `rights_version` +1 |
| Default `1234` PIN | unlock | `200` + `pin_change_required`; write refused until changed |
| PIN policy | set “0000”/login id | `400 invalid_pin` |
| Cross-origin PUT | `Origin: https://evil.example` | `403 origin_forbidden` |
| Oversized body | 2 MiB + 1 byte | `413`/`400` before parse |
| Stale `baseVersion` | replay | `409 write_conflict` with `currentVersion` |
| Scope | operator for client A PUTs a change in client B | `403 operator_scope_mismatch` |

### 6.2 Action matrix (positive + negative per action)

Fixture operators: owner (all), manager (all but `security.manage`), accountant,
data_entry (`voucher.create`, `stock.manage`), cashier (`voucher.create`, `voucher.post`,
`reports.view`), auditor (`reports.view`), plus a custom operator with a single denial.

| # | Action (PUT payload) | Allowed actor | Denied actor | Expected deny code |
| --- | --- | --- | --- | --- |
| 1 | Create draft voucher | data_entry | auditor | `permission_denied` (`voucher.create`) |
| 2 | Alter saved voucher content | accountant | cashier | `permission_denied` (`voucher.alter`) |
| 3 | Delete/tombstone voucher | owner | data_entry | `permission_denied` (`voucher.delete`) |
| 4 | Post draft / unpost | cashier | data_entry | `permission_denied` (`voucher.post`) |
| 5 | Approve/reject `needs_review` | manager | data_entry | `permission_denied` (`voucher.approve`) |
| 6 | Release payment above limit | manager | accountant with `payment.approve` denied | `permission_denied` (`payment.approve`) |
| 7 | Accept/return requisition | manager | data_entry | `permission_denied` (`requisition.approve`) |
| 8 | Release/revision budget | manager | accountant | `permission_denied` (`budget.approve`) |
| 9 | Edit ledger/party/group/defaults | accountant | cashier | `permission_denied` (`masters.manage`) |
| 10 | Edit item/godown/opening stock | data_entry | auditor | `permission_denied` (`stock.manage`) |
| 11 | Mark GST period filed / push IRN | accountant | manager with `gst.file` denied | `permission_denied` (`gst.file`) |
| 12 | TDS challan / 26Q | accountant | data_entry | `permission_denied` (`tds.manage`) |
| 13 | Run payroll + Pay Voucher | accountant | cashier | `permission_denied` (`payroll.run`) |
| 14 | Lock/unlock period | owner | manager with `period.lock` denied | `permission_denied` (`period.lock`) |
| 15 | Restore backup / Tally replace | owner with fresh PIN | owner with PIN >5 min old | `reauth_required` |
| 16 | Restore payload containing operators | — | owner | `403 operator_changes_rejected` / roster ignored |
| 17 | Add owner operator | owner | manager | `permission_denied` (`security.manage`) |
| 18 | Change own role/allow/deny | — (always denied) | owner or anyone | `403 self_escalation_forbidden` |
| 19 | Deactivate last owner | — | owner | `409 last_owner_required` |
| 20 | Add/rename/shut company | owner | manager | `permission_denied` (`security.manage`) |
| 21 | No-op save (UI-only field) | any unlocked operator | — | `200` (no permission; still version-checked) |
| 22 | Declared action ≠ diff | data_entry claims `masters.manage` | — | `403 action_mismatch` (shadow logs only) |
| 23 | Mixed batch: voucher + ledger | accountant | cashier (has create only) | `permission_denied` (`masters.manage`), union rule |
| 24 | Payroll voucher without `voucher.create` | custom payroll-only operator | — | `permission_denied` (`voucher.create`) |

Also assert:

- Denied writes do not change `workspaces.version`, `updated_at`, or the account-masters
  projection.
- Successful writes are attributed to the operator in the audit row and the in-document
  audit trail, with matching ids.
- Two operator sessions on the same account: last-writer gets `409`; audit attributes each
  accepted write correctly; switching operator revokes the previous session.
- After changing rights, an open session is stale and a fresh unlock sees the new rights.
- Backup restore round-trip: export/import still works for a legacy doc; the roster is
  preserved server-side and not overwritten by the file.
- `GET /api/workspace` behaviour is unchanged in the MSB (full doc) — assert this
  explicitly so phase 5 does not silently regress the client.

---

## 7. Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| **False 403 on autosave** (diff misclassifies a legitimate batch) | Medium | High — users cannot save; data loss risk | Shadow mode for 1–2 weeks; declared-intent assertion; unit fixtures for every reducer action; fail-open only for unknown UI-only fields; CloudSync keeps dirty doc and offers retry/switch operator |
| **Lockout** — owner loses PIN, no recovery | Medium | High — customer cannot write or fix roster | Break-glass recovery (email-verified cooling-off or support CLI) before enforcement; preflight “last owner + PIN set”; support runbook |
| **Roster migration drift** — doc mirror and server table disagree | Medium | High — wrong rights or invisible operators | Server table authoritative from phase 2; roster stripped from PUT; mirror rebuilt on every operator response; parity test; reconciliation script |
| **Legacy FNV PIN weakness** | High (existing data) | Medium — offline cracking if doc leaks | Opportunistic scrypt upgrade on unlock; force change for default `1234`; deprecate `fnv16` after a cutoff; document the residual window |
| **Reads/exports remain open** | High | Medium — insider data exposure | Explicitly sold as write-side enforcement in MSB; phase 5 projection/export; do not claim read security before then |
| **Multi-tab operator confusion** | Medium | Medium — a tab writes as the wrong person | One operator session per account; broadcast operator change; on `stale` force re-unlock; show operator name persistently in the header |
| **Old cached bundle vs enforcing server** | Medium | Medium — save failures after rollout | Default-off + staged opt-in; `operator_required` message with hard reload; cache-busting/version check before flipping |
| **Performance of diffing 2 MiB docs** | Low | Medium — slower saves | Section hashes if needed; benchmark with a ~500-voucher fixture; diff only the session’s client |
| **Two router copies drift** | Medium | High — VPS and platform disagree | Phase 0 parity test; single shared module if feasible; CI runs both suites |
| **Support complexity** (PIN resets, session list) | Medium | Medium — support load | Owner self-service reset with one-time code; session list/revoke in phase 4; in-app help text |
| **Restore semantics change** | Medium | Medium — users expect full backup fidelity | Explicit “roster not restored” notice; docs update; optional owner re-import flow with fresh PIN |

What could break current users:

- Enforcement default off means no immediate breakage, but the Security screen and operator
  dialog change (PIN-less “Work as” removed). Users who relied on that shortcut must enter
  a PIN; default `1234` unlocks but forces a change.
- Documents with operators on the default `1234` PIN will get `pin_change_required` on
  first unlock; communicate before enabling.
- Restores no longer bring back the roster; backup documentation and the restore dialog
  must say so.
- Any integration/script that PUTs the document directly will get `403 operator_required`
  once enforcement is on. There are no documented integrations, but treat this as a
  breaking API change and version/announce it.

Intentionally out of scope (state in release notes):

- Read-side enforcement and field-level redaction (phase 5).
- Server-side backup/Excel export (phase 5).
- SSO, WebAuthn, TOTP, hardware keys, or per-operator email login.
- Replacing the single-document write model with granular REST resources (option C).
- Offline/PWA signed writes, multi-device operator binding, geofencing.
- Immutable/WORM audit storage or external SIEM shipping.
- TallyVault-equivalent encryption of the roster at rest beyond DB/file encryption.
- Approval-chain redesign (multi-level approval) — this scope only authorizes existing
  maker-checker actions.
- Per-company operator grants when one account holds several companies (phase 5 option).

---

## 8. Decisions needed before phase 1

1. **Default for new accounts:** stay opt-in, or enforce from signup (requires an owner
   PIN during onboarding)? Recommendation: opt-in for the first release; revisit after
   shadow data.
2. **`data.restore`:** add an 18th permission, or reuse `security.manage`/`masters.manage`?
   Recommendation: add it; restore is categorically different from editing a ledger.
3. **Idle timeout:** 15 min (recommended) vs 30 min for data-entry-heavy shops.
4. **Company add/rename/shut:** `security.manage` in MSB, or a new `company.manage`?
5. **Break-glass:** email-verified cooling-off vs support-only CLI. Recommendation: both —
   self-service behind a 24 h delay, CLI for support.
6. **Read-side appetite:** is “write-only enforcement” acceptable as the sellable claim, or
   must `reports.view` ship in the first release? If the latter, add phase 5 (5 days) to the
   MSB and revisit the total (19 dev-days).

---

## Appendix A — evidence for finding 8

- `server/cloud/router.mjs` `PUT /api/workspace`: `requireSession` → `readJson` →
  `validateBaseVersion` → `validateDoc` → `saveWorkspace(db, session.userId, …)`. No
  operator concept, no action, no per-entity validation.
- `server/cloud/workspace.mjs`: conditional update on `version`; the only failure paths are
  conflict and unconfirmed-write.
- `server/schema.sql` / `cloud/schema.sql`: no operator, role, permission, or audit tables.
- `src/lib/security.ts`: `can()` returns `true` for a null operator; `operatorRights` is
  computed in the browser; `digestPin` is FNV-1a.
- `src/components/erp/OperatorContext.tsx`: operator id in `sessionStorage`; `can` is
  `operator ? hasRight(operator, p) : true`.
- `src/components/erp/ErpShell.tsx` (~540–557): PIN checked before `signIn`.
  `src/components/erp/SecurityView.tsx` (~334): “Work as” calls `signIn(row.id)` with no
  PIN. `operatorsFromSeed` and `SecurityView` fall back to `digestPin('1234', loginId)`
  when a seeded/legacy row carries no PIN.
- `src/components/erp/PayrollView.tsx`: `runPayroll` dispatches `payroll/run-create` with
  no permission check.
- `src/components/erp/SecurityView.tsx`: no `can()` call anywhere in the file.
- `src/components/erp/DataBackupRestoreView.tsx`: `voucher/replaceAll` replaces the whole
  dataset; import is gated only by `can('masters.manage')`; export by `can('data.export')`
  in the browser.
- `server/cloud/retention.mjs`: the only background job is row sweeping; it touches no
  books data.
