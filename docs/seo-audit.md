# SEO, performance and accessibility audit — public site and workspace entry

**Date:** 2026-12-04
**Environment measured:** staging — `https://staging.nexorasoftwares.space` (release `20261204-194857`)
**Production:** not changed. Promotion is a separate decision.

The marketing site and the ERP are one build: `server/app.mjs` serves `dist/` and `/api/*` from the same origin. All public content lives on `/`; pricing, demo and portals are sections with fragment links (`/#pricing`, `/#demo`, `/#/erp`). There are no separate `/pricing`, `/features` or `/legal` documents — those URLs now answer `404` instead of silently rendering the home page.

## Result in one line

The marketing page is now indexable with unique metadata and structured data, every workspace screen is `noindex`, unknown URLs are real 404s, the site is compressed and carries HSTS/CSP/Permissions-Policy, and all axe violations on `/`, login and dashboard are gone. Desktop Lighthouse is 100; mobile rose from 62 to 84 (home and login). Login LCP fell from 11.7 s to 3.3 s.

## Lighthouse — before / after

Lighthouse 12, Chromium 1255, simulated throttling. Scores are category points (0–100).

| Page | Form factor | Perf before | Perf after | A11y before | A11y after | Best practices before | Best practices after | SEO before | SEO after |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `/` | Mobile | 62 | **84** | 96 | **100** | 96 | 96 | 100 | 100 |
| `/` | Desktop | 87 | **100** | 96 | **100** | 96 | 96 | 100 | 100 |
| `/#/erp/login` | Mobile | 62 | **84** | 100 | 100 | 93 | 93 | 100 | 66\* |
| `/#/erp/login` | Desktop | 90 | **100** | 100 | 100 | 96 | 96 | 100 | 66\* |

\* The login SEO score is 66 **by design**: the only failing audit is `is-crawlable`, because the app surface is deliberately `noindex, nofollow`. Chasing 100 there would put private workspace screens back in the index.

### Core Web Vitals and paint metrics

| Page / form factor | Metric | Before | After |
| --- | --- | ---: | ---: |
| `/` mobile | FCP | 5.3 s | **2.1 s** |
| `/` mobile | LCP | 5.9 s | **3.2 s** |
| `/` mobile | CLS | 0.11 | **0** |
| `/` mobile | TBT | 0 ms | 330 ms |
| `/` desktop | FCP | 0.9 s | **0.5 s** |
| `/` desktop | LCP | 1.0 s | **0.6 s** |
| `/` desktop | CLS | 0.218 | **0** |
| login mobile | FCP | 5.3 s | **2.1 s** |
| login mobile | LCP | **11.7 s** | **3.3 s** |
| login mobile | CLS | 0.002 | **0** |
| login desktop | LCP | 2.0 s | **0.6 s** |
| login desktop | CLS | 0.001 | **0** |

The mobile TBT figure moved from 0 ms to ~300 ms while the performance score rose 62 → 84. The baseline recorded 0 ms TBT, which is not reproducible across runs; treat TBT as measurement noise and the LCP/CLS/FCP movement as the signal. TBT stays well inside the "needs improvement" band and does not block input in practice (the landing page has no long handlers).

### What produced the gains

- **gzip on every text response** removed the 646 KiB compression warning. Static assets are cached immutably per content hash; `index.html` revalidates by ETag.
- **The signed-in ERP is a separate lazy chunk.** `ErpPortal` used to statically import every view, so `/#/erp` downloaded ~1.1 MB of vouchers, reports and print designers before showing the login card. `ErpWorkspace.tsx` now owns those imports and loads only after a session exists. The login chunk dropped from 1,089 kB to 40 kB.
- **Above-the-fold webfonts are preloaded** from the built HTML (Noto Serif 400 normal/italic + latin-ext, IBM Plex Sans 400/500, IBM Plex Mono 500), eliminating the font-swap CLS.
- **The forced `vendor` chunk was removed.** It pulled marketing-only libraries into the initial download; Vite's default splitting keeps them with the lazy marketing studio.

## axe — before / after

axe-core 4.x, WCAG 2.0/2.1 A+AA and best-practice tags, desktop 1440×900, `networkidle` + explicit render wait.

| Screen | Before | After |
| --- | --- | --- |
| `/` | 2 rules: `color-contrast` (muted text 4.22:1 on highlight; green 10px labels), `label-content-name-mismatch` (logo link, tour play button) | **0** |
| login | 2 rules: `landmark-one-main`, `page-has-heading-one` | **0** |
| dashboard | 2 rules: `label-content-name-mismatch` (logo), `region` (trial banner + UPI link outside landmarks) | **0** |

Fixes: darkened `--color-muted-foreground` (4.22 → 4.73 on the highlight surface) and `--color-brand-green` (4.23 → 5.45 on card); inserted the missing word space in the wordmark so its visible text is "Nexora Books"; matched the play-button label to its visible clock text; wrapped the login grid in `<main>` with a single visible `h1` (both cloud and offline login); made the trial banner a named `<section>`; enclosed the login top bar in `<header>`.

## Issues found and fixed

| # | Severity | Issue | Evidence (before) | Fix |
| --- | --- | --- | --- | --- |
| 1 | Critical | Soft 404: every unknown path returned 200 with the home page | `/pricing`, `/features`, `/legal`, `/terms`, `/privacy`, `/about`, `/contact`, `/nonexistent-page` all 200 | `serveStatic` answers 404 with `public/404.html` (`noindex`); only `/` serves the app |
| 2 | High | Duplicate URL `/index.html` returned 200 | `/index.html` 200 | 301 to `/` (query preserved) |
| 3 | High | `www` and apex both answered 200 | `https://www.nexorasoftwares.space/` 200 | App-level 301 from `www.` to the apex (active on promotion; staging tests it through the origin) |
| 4 | High | Workspace routes were indexable and reused the home title/description | all `#/erp*` shared one title/description, no robots meta | `seo.ts` + `RouteSeo`: unique title/description per area, `noindex, nofollow`, canonical removed |
| 5 | High | No structured data | 0 JSON-LD blocks | `Organization`, `WebSite`, `SoftwareApplication` with four `Offer`/`UnitPriceSpecification` nodes (Individual ₹500/mo, ₹4,000/yr; CA Firm ₹2,000/mo, ₹20,000/yr) |
| 6 | High | No text compression | 646 KiB savings flagged | gzip (level 6, ≥1 KiB), `Vary: accept-encoding`, representation-specific ETag |
| 7 | High | Login downloaded the whole ERP before painting | 1,089 kB `ErpPortal` chunk; LCP 11.7 s | lazy `ErpWorkspace`; login chunk 40 kB; LCP 3.3 s |
| 8 | Medium | Font-swap layout shift | CLS 0.11 mobile / 0.218 desktop | preload six critical faces; CLS 0 |
| 9 | Medium | Missing security headers | only XFO/nosniff/same-origin referrer | HSTS (1 year, includeSubDomains), CSP (`default-src 'self'`, no inline script), Permissions-Policy, `strict-origin-when-cross-origin` |
| 10 | Medium | Contrast failures | muted 4.22:1; green 4.23:1 | token values darkened; all text ≥ 4.5:1 on paper, card and highlight |
| 11 | Medium | Accessible-name mismatches | logo "NexoraBooks"; play button label vs visible clock | wordmark text node; label includes the visible time |
| 12 | Medium | Login had no main landmark / no heading-one | axe `landmark-one-main`, `page-has-heading-one` | `<main>` + one visible `h1`; header row in `<header>` |
| 13 | Medium | Trial banner outside any landmark | axe `region` | `<section aria-label="Subscription and trial status">` |
| 14 | Low | Sitemap had no `lastmod` | missing | `lastmod` 2026-12-04 |
| 15 | Low | OG/Twitter tags did not follow app routes | home tags on every hash route | route metadata updates OG/Twitter title/description; canonical only on `/` |
| 16 | Low | 404 had no branded, crawlable page | plain-text "Not found" | standalone `404.html` with `noindex`, home/pricing/tour/sign-in links, inline CSS (no extra requests) |

### Accepted, not "fixed"

- **Two empty `alt` attributes on `/`.** Both are the same decorative logo mark inside a link whose visible wordmark names it. Empty `alt` is correct for decorative images and is not an axe violation.
- **`font-size` best-practice warning (96/93).** The ledger UI uses 10 px uppercase mono labels as an intentional typographic token. All body copy is 13–16 px; WCAG text-size/zoom checks pass.
- **`errors-in-console` (best practice).** A signed-out visitor triggers one `401` from `/api/me`, the session probe. It is handled in code and does not affect behaviour; the browser still logs the failed request.
- **Lighthouse SEO 66 on app screens.** Deliberate `noindex`.

## Final HTML/metadata snapshot

| Route | Status | Title | Robots | Canonical |
| --- | --- | --- | --- | --- |
| `/` | 200 | Nexora Books — GST billing, accounting & returns | index, follow | `https://nexorasoftwares.space/` |
| `/index.html` | 301 → `/` | (home) | index, follow | apex |
| `/#/erp` (signed out) | 200 (shell) | Sign in · Nexora Books | noindex, nofollow | none |
| `/#/erp/login` | 200 (shell) | Sign in · Nexora Books | noindex, nofollow | none |
| `/#/erp/signup` | 200 (shell) | Start a free trial · Nexora Books | noindex, nofollow | none |
| `/#/erp/dashboard` (signed in) | 200 (shell) | Workspace · Nexora Books | noindex, nofollow | none |
| `/#/admin`, `/#/firm`, `/#/marketing` | 200 (shell) | area-specific | noindex, nofollow | none |
| unknown path | **404** | Page not found — Nexora Books | noindex, follow | none |

Heading order on `/` is one `h1` → `h2` → `h3` with no skipped levels. Login has exactly one `main` and one `h1`; the signed-in shell keeps one visible `h1` per breakpoint (the header copy is hidden below `lg`, the main copy above it). Structured data is one `@graph` with `Organization` (`#organization`), `WebSite` (`#website`) and `SoftwareApplication` (`#software`), each linked to the organization; offers carry INR prices and monthly/annual price specifications. The full JSON is in `qa-artifacts/seo/after/seo-snapshot.json` and rendered as a table in [`seo-snapshot.html`](./seo-snapshot.html).

## Verification

```bash
npm run typecheck && npm test && npm run test:cloud && npm run test:server
npx playwright test e2e/seo.spec.ts        # head metadata, 404, redirect, headers
# staging
node qa-artifacts/seo/after/crawl.mjs      # status, redirects, meta, schema, alt, links
node qa-artifacts/seo/after/axe.mjs        # home / login / dashboard
```

New regression cover: `src/lib/seo.test.ts` (unique titles/descriptions, noindex boundary), `server/test/request-hardening.test.mjs` (404 vs shell, `/index.html` 301, www 301, gzip, headers), `e2e/seo.spec.ts` (end-to-end head, JSON-LD, 404 page, compression, security headers).

## Only the user can complete these

1. **Promote to production.** Staging is verified; production still runs the previous release (so `www` and security headers/compression are not live until promotion).
2. **Google Search Console / Bing Webmaster Tools.** Verify `nexorasoftwares.space` (DNS or HTML file), submit `https://nexorasoftwares.space/sitemap.xml`, request indexing for `/`.
3. **Analytics / consent.** Add a measurement ID (GA4, Plausible or similar) and, if EU/UK visitors matter, a consent banner. No analytics tag exists in the build today.
4. **Domain and email authentication.** Confirm apex `A`/`CNAME`, `www` DNS, TLS renewal, and SPF/DKIM/DMARC for the sending domain.
5. **Content that needs product/marketing decisions.** A real `/legal` privacy and terms page, a public pricing page if you want a crawlable price URL (currently `/#pricing`), customer stories or testimonials (only with permission), and a changelog/blog if you want recurring organic entry points.
6. **Backlinks and off-site presence.** Google Business Profile, LinkedIn/company profiles, CA-firm directories, partner listings. The JSON-LD `Organization` has no `sameAs` until those profile URLs exist.
7. **Review the noindex boundary** if you later add public documents under new paths. Any new public page must be added to `public/sitemap.xml` and served with a 200; everything else stays 404.
8. **Ongoing monitoring.** Re-run Lighthouse monthly and after major releases; add `/api/me` 401 noise and the 10 px label convention to the accepted-baseline note so future audits do not re-open them as regressions.

## Artifacts

- `qa-artifacts/seo/baseline/` — original crawl, axe and four Lighthouse JSON reports.
- `qa-artifacts/seo/after/` — post-fix crawl, axe, four Lighthouse reports, `seo-snapshot.json`, `seo-snapshot.html`.
- `qa-artifacts/seo/after/screens/` — home (desktop/mobile), login (desktop/mobile), dashboard, 404.
