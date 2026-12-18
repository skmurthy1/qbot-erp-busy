// Live smoke check of the two doors: the header labels, where a client account lands, and that the
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'https://cloudbills.in';
const EMAIL = process.env.LIVE_EMAIL ?? 'client@cloudbills.in';
const PASSWORD = process.env.LIVE_PASSWORD ?? 'Client@123';
const OUT = 'previews/2026-12-18-live-unified';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch();
const results = [];

for (const width of [1440, 390]) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('header', { timeout: 30000 });
  const headerText = (await page.locator('header').innerText()).replace(/\s+/g, ' ');
  const loginLinks = await page.locator('header a').evaluateAll((els) =>
    els
      .filter((a) => /login|sign in/i.test(a.textContent ?? ''))
      .map((a) => `${(a.textContent ?? '').trim()} -> ${a.getAttribute('href')}`),
  );
  await page
    .locator('header')
    .screenshot({ path: `${OUT}/header-${width}.png` });
  results.push({ width, headerText: headerText.slice(0, 260), loginLinks });
  await ctx.close();
}

const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
await page.goto(`${BASE}/#/erp/login`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#cloud-login-email', { timeout: 30000 });
await page.fill('#cloud-login-email', EMAIL);
await page.fill('#cloud-login-password', PASSWORD);
await page.getByRole('button', { name: 'Sign in', exact: true }).click();
await page.waitForURL(/#\/erp\/dashboard|#\/firm|#\/erp\/login/, { timeout: 45000 }).catch(() => {});
await sleep(3000);
const url = page.url();
const heading = (await page.locator('h1, h2').first().innerText().catch(() => '')).trim();
const alert = (await page.locator('[role=alert]').innerText().catch(() => '')).trim();
await page.screenshot({ path: `${OUT}/after-signin.png` });
console.log('signed-in url:', url.replace(BASE, ''));
console.log('heading:', heading.replace(/\s+/g, ' ').slice(0, 120));
console.log('alert:', alert.replace(/\s+/g, ' ').slice(0, 160));

// With a session in hand, the firm-ID door is still reachable for a practice that has no email claim.
await page.goto(`${BASE}/#/firm/login`, { waitUntil: 'domcontentloaded' });
await sleep(1500);
console.log('firm login url:', page.url().replace(BASE, ''));
console.log(
  'firm inputs:',
  (await page.$$eval('input', (els) => els.map((e) => e.id).join(','))).slice(0, 120),
);

await browser.close();
console.log('shots:', OUT);
console.log(JSON.stringify(results, null, 2));

// firm-ID console page still renders its own form. Read-only apart from one sign-in.