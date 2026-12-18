// Does an already-signed-in CA account reach the console, or does a restored session bounce it to
// the client books? Signs in once, then reloads each address with the same cookies and localStorage.
// Read-only apart from sign-in. Usage: LIVE_PASSWORD=… node scripts/warm-ca-session-repro.mjs
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'https://cloudbills.in';
const EMAIL = process.env.LIVE_EMAIL ?? 'cafirm@cloudbills.in';
const PASSWORD = process.env.LIVE_PASSWORD;
if (!PASSWORD) throw new Error('Set LIVE_PASSWORD — the live demo password stays out of the repo.');
const OUT = process.env.OUT_DIR ?? 'previews/2026-12-19-warm-ca-session';
const WIDTH = Number(process.env.WIDTH ?? 1440);
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const heading = async (page) =>
  (await page.locator('h1').first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 90);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: WIDTH, height: 900 } });
const page = await ctx.newPage();

const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

const step = async (label, hash) => {
  await page.goto(`${BASE}/?v=${stamp()}${hash}`, { waitUntil: 'domcontentloaded' });
  await sleep(4000);
  console.log(`${label.padEnd(26)} ${page.url().replace(BASE, '')} :: ${await heading(page)}`);
  await page.screenshot({ path: `${OUT}/${label.replace(/[^a-z0-9]+/gi, '-')}.png` });
};

await step('1-fresh-signin', '#/erp/login');
const form = await page.locator('#cloud-login-email').count();
if (form) {
  await page.fill('#cloud-login-email', EMAIL);
  await page.fill('#cloud-login-password', PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await sleep(6000);
  console.log(`1b-after-form            ${page.url().replace(BASE, '')} :: ${await heading(page)}`);
  await page.screenshot({ path: `${OUT}/1b-after-form.png` });
}

await step('2-reload-login', '#/erp/login');
await step('3-reload-firm', '#/firm');
await step('4-reload-root', '#/');
await step('5-reload-erp', '#/erp/dashboard');

const local = await page.evaluate(() => {
  const out = {};
  for (const key of Object.keys(window.localStorage)) {
    if (!/nexora|cloud|state/i.test(key)) continue;
    const raw = window.localStorage.getItem(key) ?? '';
    try {
      const doc = JSON.parse(raw);
      const st = doc.state ?? doc;
      out[key] = {
        erpSession: st.erpSession ?? null,
        caFirmSession: st.caFirmSession ?? null,
        firms: (st.caFirms ?? []).map((f) => `${f.id}:${f.email}:${f.active}`).join('|'),
      };
    } catch {
      out[key] = raw.slice(0, 80);
    }
  }
  return out;
});
console.log('local storage:', JSON.stringify(local, null, 2).slice(0, 1600));

await browser.close();
