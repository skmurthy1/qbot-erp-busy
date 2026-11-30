# Deploy log — Nexora Books

One entry per deployment of the `nexora-books` application. The static walkthrough site is a separate publication and is not logged here.

## Status: live — production on Hostinger (2026-11-29)

- Production host: Hostinger VPS, `189.72.183.121`, Ubuntu, running as `root`
  under pm2; app root `/root/nexora`. Coexists with an existing WordPress site
  behind Caddy in Docker (Caddy is the only public web server; nginx not used).
- Public URL today: <https://nexorasoftwares.online> (apex + `www`, Let's Encrypt
  via Caddy, cut over 2026-11-30). The sslip hostname still works as a fallback.
  `books.nexorabooks.tech` stays routed for when its DNS is added.
- Empty books by owner choice: 18-table schema, one CA administrator, no demo
  firms and no seeded super-login password in the image.
- The deploy kit is unchanged for Lightsail use; RUNBOOK §0 records the values
  and constraints that differ on this shared-Caddy box.

### 2026-11-29 — production (first deployment)

- Commit / tag: working tree at 820858c + deploy-kit fixes in the follow-up commit
- Host: Hostinger VPS, `189.72.183.121` (Ubuntu, 2 GB), app root `/root/nexora`
- URL: https://189-72-183-121.sslip.io
- Deployer: Qoder (owner-authorized, key-only SSH)
- Command: `DOMAIN=189-72-183-121.sslip.io SSH_TARGET=root@189.72.183.121 APP_ROOT=/root/nexora SKIP_NGINX=1 APP_BIND_HOST=172.17.0.1 ./deploy/ship.sh --bootstrap`
- Pre-deploy backup: n/a (empty books); post-deploy backup verified — `nexora-20261129-181751.db.gz`, `integrity_check=ok`, 18 tables, 1 user, restorable
- Smoke: login ✓ · CA Practice grid ✓ (0 firms, empty-books state) · HTTPS + HSTS/nosniff ✓ · port 3000 closed on public IP ✓ · WordPress 200 ✓ · tracker 200 ✓
- Credentials rotated: n/a — admin created with `scripts/create-ca-admin.ts` (random password, written to `first-admin.txt` mode 0600 on the server; owner must change it and delete that file)
- Rollback rehearsed: no (rollback path is `deploy/rollback.sh`; releases kept 3 deep)
- Notes: Caddy routes `sslip` and `books.nexorabooks.tech` to `host.docker.internal:3000`; app binds `172.17.0.1` only; hourly backup cron active (`0 * * * *`); pm2 boot unit enabled. `books.nexorabooks.tech` certificate pending DNS.

### 2026-11-30 — domain cutover

- Change: `nexorasoftwares.online` A `@` `2.57.91.91` → `189.72.183.121` (TTL 300), edited in Hostinger hPanel → DNS Zone; `www` was already a CNAME to the apex and followed automatically.
- Caddy: site block staged in the compose file and the live Caddyfile on 2026-11-29, reloaded after propagation; certificates issued for `nexorasoftwares.online` and `www.nexorasoftwares.online` (issuer Let's Encrypt, valid to 2027-02-27).
- Smoke: https://nexorasoftwares.online/login 200 + HSTS/nosniff/Referrer-Policy ✓ · http → 308 https ✓ · `www` 200 ✓ · CA login lands on `/ca` with the empty practice grid ✓
- Notes: early requests hit a stale CDN edge (hcdn headers); once the public resolver returned the VPS, all responses came from the app. Both sslip and `books.*` remain routed.

### 2026-11-30 — brand logo + build-trace fix

- Change: the owner's brand mark added to the login card (`login-logo`) and every topbar (`Brand` component). It is imported from `src/assets/logo.png` and emitted as a hashed `/_next/static/media/logo.*.png`; `src/app/icon.png` is the favicon. No `public/` directory.
- Build fix: the first attempt made Turbopack trace the per-release `data` symlink and abort the build ("Symlink data/nexora.db could not be resolved"). Releases now carry **no** `data` symlink; pm2 passes `NEXORA_DB_PATH=/root/nexora/data/nexora.db` (`deploy/ecosystem.config.js`), and the build uses a throwaway `$REL/.build/nexora.db`. `better-sqlite3` now waits 15 s for the WAL lock (19 build workers open the fresh file at once).
- Smoke: https://nexorasoftwares.online/login 200, logo 200 `image/png` 1990 B, `/icon.png` 200 · topbar logo + "Nexora Books" visible on `/ca` · running process holds `/root/nexora/data/nexora.db` (+WAL/SHM) · release has no `data` dir · DB left untouched (17 tables) · health 307 → login.
- Rollback: not needed; previous release kept by the pruner.

### 2026-11-30 — credential mail (Gmail SMTP) + reset-redirect fix

- Commits: `47826b9` (reset/create/issue no longer swallow the `NEXT_REDIRECT` from the one-time screen) and `4f0257e` (mailer).
- Mail: `src/lib/server/mailer.ts` sends each one-time password from `skmurthy1@gmail.com` over `smtp.gmail.com:465` using a 16-character app password. The secret lives in `/root/nexora/env.secrets` (mode 600, beside `releases/`), parsed into pm2's `env` by `deploy/ecosystem.config.js`; it is never in a release, git, or a command line. Missing secret = mail off, screen still shows the password.
- Smoke (live): reset a temporary admin through `POST /ca/users` → 303 `/ca/issued`, screen read "emailed to skmurthy1@gmail.com"; Gmail accepted (`250 … gsmtp`); `pm2 env 0` carries `NEXORA_SMTP_PASS`; temporary admin, its sessions and audit rows removed afterwards; DB back to 2 users, `foreign_key_check` clean.
- Incident: first ship used `APP_BIND_HOST=172.0.0.1` (typo) — Next could not bind, health failed, and the rollback inherited the same env, so the site was down for about four minutes (07:28–07:32 UTC). Recovery: `pm2 reload ecosystem.config.js --update-env` with the correct `172.17.0.1`, then a clean ship. `deploy/ship.sh` now refuses to upload unless `APP_BIND_HOST` is an address on the target (`ip -o -4 addr show | grep -qw`).
- Rollback: exercised by the incident; no data loss (DB untouched throughout).

### 2026-11-30 — public landing page at `/`

- Commit: `5d5d238` (release `20261130103803`)
- Change: `/` answered a signed-out visitor with a 307 to `/login`, so the domain opened on a password box and said nothing about the product. It now serves a public page — headline, a sample balanced trial balance (11,91,200.00 both sides), the four capabilities and three sign-in buttons — while a signed-in user is still redirected to `/ca` or `/firm/<code>` exactly as before.
- Smoke (live): `https://nexorasoftwares.online/` 200 + HSTS/nosniff/Referrer-Policy ✓ · hero, sample table and CTA text present in the HTML ✓ · `/login` 200 ✓ · `/ca` 307 → login when signed out ✓ · port 3000 closed on the public IP ✓ · process holds `data/nexora.db` ✓ · DB unchanged (17 tables, 2 users) ✓ · hourly backup `20261130-100001` integrity=ok ✓
- Note: verified at 1440 px and 390 px locally (topbar keeps the brand and Sign in on one line; hero stacks under 860 px).
- Rollback: not needed.

### 2026-11-30 — sign-out lands on the front page

- Commit: `55fdcf1` (release `20261130110024`)
- Change: `logoutAction` redirected to `/login`, so pressing Sign out dropped the user on the password box they had just left now that `/` is public. It now redirects to `/`. The login card also carries a "Back to overview" link.
- Smoke (live): `/` 200 · `/login` 200 and contains "Back to overview" ✓ · health check passed on the new release · DB untouched.
- Local evidence: a temporary CA admin was created, signed in through the real form (303 → `/`, `/ca` 200), the Sign out form returned 303 `Location: /`, after which `/` served the landing page and `/ca` returned 307 → login. Temporary user, its sessions and audit rows were removed; local `foreign_key_check` clean, 5 users.
- Rollback: not needed.

## Entry template

When a deployment happens, append:

```
### <date> — <environment: staging | production>
- Commit / tag: r1.0.0-rc1
- Host: <provider, region, instance, static IP>
- URL: https://<domain>
- Deployer: <name>
- Command: ./deploy/ship.sh [--bootstrap]
- Pre-deploy backup: <file + integrity result>
- Smoke: login ✓ · trial balance Dr=Cr ✓ · returns 2026-04 ✓ · HTTPS redirect ✓ · port 3000 closed ✓
- Credentials rotated: yes/no (method: CA reset flow | rotate-credentials.ts)
- Rollback rehearsed: yes/no
- Notes:
```

## First deploy checklist (from M6/M7)

1. O1 card approved (host + any spend, incl. renewal).
2. `./deploy/ship.sh --bootstrap` on a fresh Ubuntu 24.04 instance; certificate issued.
3. `./deploy/ship.sh` for the release; health check passes; symlink flips.
4. Seed or create the CA admin deliberately; rotate the seeded password; delete `seed-credentials.txt` on the server.
5. Acceptance script (`docs/ORDER_BRIEF.md` §4) run by the owner's CA (O4) on staging.
6. Pre-cutover backup verified; rollback rehearsed; then production.

None of these steps has been performed yet; they require the owner's AWS account and host.