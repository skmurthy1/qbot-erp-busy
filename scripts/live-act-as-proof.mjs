// On live: a practice opens a client's books from its console, and the console rule must not yank it
// back out — the sign-in door and a hash-only click at that door both stay inside the client while the
// visit is an act-as, and leaving it returns to the console. Read-only apart from signing in and the
// audit row the visit itself writes. Usage: LIVE_PASSWORD=… node scripts/live-act-as-proof.mjs
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'https://cloudbills.in';
const EMAIL = process.env.LIVE_EMAIL ?? 'cafirm@cloudbills.in';
const PASSWORD = process.env.LIVE_PASSWORD;
if (!PASSWORD) throw new Error('Set LIVE_PASSWORD — the live demo password stays out of the repo.');
const CLIENT = process.env.LIVE_CLIENT ?? 'ZUVVE PVT LTD';
const OUT = 'previews/2026-12-19-live-act-as';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const text = async (page, selector) =>
  (await page.locator(selector).first().innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
const report = async (page, label) => {
  const url = page.url().replace(BASE, '').replace(/\?v=[a-z0-9]+/i, '');
  const heading = await text(page, 'h1');
  const banner = await page
  .locator('body')
  .innerText()
  .then((all) => (all.match(/CA firm access[^\n]*/i) ?? [''])[0])
  .catch(() => '');
  console.log(`${label.padEnd(22)} ${url} :: ${heading}${banner ? ` :: ${banner.slice(0, 60)}` : ''}`);
  await page.screenshot({ path: `${OUT}/${label}.png` });
  return url;
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const notes = [];

await page.goto(`${BASE}/?v=${stamp()}#/erp/login`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#cloud-login-email', { timeout: 30000 });
await page.fill('#cloud-login-email', EMAIL);
await page.fill('#cloud-login-password', PASSWORD);
await page.getByRole('button', { name: 'Sign in', exact: true }).click();
await page.waitForURL(/#\/firm\/overview/, { timeout: 45000 }).catch(() => {});
await sleep(2500);
notes.push(['sign-in lands', await report(page, '1-console')]);

const row = page.locator('tr', { hasText: CLIENT }).first();
await row.getByRole('button', { name: /open/i }).click();
await page.waitForSelector('#act-as-reason', { timeout: 20000 });
await page.selectOption('#act-as-reason', 'REQUEST');
await page.getByRole('button', { name: /open books/i }).click();
await page.waitForURL(/#\/erp\/dashboard/, { timeout: 45000 }).catch(() => {});
await sleep(3000);
notes.push(['act-as inside', await report(page, '2-act-as')]);

// The trap that broke the console rule: a hash-only visit to the sign-in door while the practice is
// deliberately inside a client. It must stay in those books.
await page.evaluate(() => {
  window.location.hash = '#/erp/login';
});
await sleep(4000);
notes.push(['door while acting', await report(page, '3-door-in-act-as')]);

await page.getByRole('button', { name: /back to ca firm/i }).click();
await page.waitForURL(/#\/firm/, { timeout: 30000 }).catch(() => {});
await sleep(2500);
notes.push(['left the client', await report(page, '4-back-to-console')]);

const stored = await page.evaluate(() => {
  const doc = JSON.parse(window.localStorage.getItem('nexora.state.v1') ?? '{}');
  const st = doc.state ?? doc;
  return {
    erpSession: st.erpSession ?? null,
    impersonation: st.impersonation ?? null,
    firm: (st.caFirmSession ?? {}).caFirmId ?? null,
  };
});
console.log('storage after exit  ', JSON.stringify(stored));

await browser.close();

const ok =
  notes[0][1].includes('#/firm/overview') &&
  notes[1][1].includes('#/erp/dashboard') &&
  notes[2][1].includes('#/erp/dashboard') &&
  notes[3][1].includes('#/firm/clients') &&
  !stored.erpSession &&
  !stored.impersonation &&
  stored.firm === 'cf-vidya';
console.log(ok ? 'PROOF PASS' : 'PROOF FAIL');
process.exitCode = ok ? 0 : 1;
