// Live smoke check of the single sign-in door: the public menu labels and targets, where an account
// lands after signing in, and that the firm area offers no credentials form of its own.
// Read-only apart from one sign-in. BASE / LIVE_EMAIL / LIVE_PASSWORD override the defaults.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'https://cloudbills.in';
const EMAIL = process.env.LIVE_EMAIL ?? 'client@cloudbills.in';
const PASSWORD = process.env.LIVE_PASSWORD ?? 'Client@123';
const OUT = 'previews/2026-12-18-live-one-door';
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
  const staleFirmLink = await page.evaluate(
    () => !!document.querySelector('a[href*="firm/login"]'),
  );
  await page.locator('header').screenshot({ path: `${OUT}/header-${width}.png` });
  results.push({ width, headerText: headerText.slice(0, 260), loginLinks, staleFirmLink });
  await ctx.close();
}

const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
await page.goto(`${BASE}/?v=${Date.now()}#/erp/login`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#cloud-login-email', { timeout: 30000 });
await page.fill('#cloud-login-email', EMAIL);
await page.fill('#cloud-login-password', PASSWORD);
await page.getByRole('button', { name: 'Sign in', exact: true }).click();
await page.waitForURL(/#\/erp\/dashboard|#\/firm\/overview|#\/erp\/login/, { timeout: 45000 }).catch(() => {});
await sleep(3000);
console.log('signed-in url:', page.url().replace(BASE, ''));
console.log('heading:', (await page.locator('h1, h2').first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120));
console.log('alert:', (await page.locator('[role=alert]').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160));
await page.screenshot({ path: `${OUT}/after-signin.png` });
await ctx.close();

// Signed out, the console address is a signpost: no firm login ID field, no firm password field.
const doorCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const door = await doorCtx.newPage();
await door.goto(`${BASE}/?v=${Date.now()}#/firm`, { waitUntil: 'domcontentloaded' });
await door.waitForSelector('#cloud-gate-title', { timeout: 30000 }).catch(() => {});
console.log('gate:', (await door.locator('#cloud-gate-title').innerText().catch(() => '(none)')).trim());
console.log('gate copy:', (await door.locator('#cloud-gate-description').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120));
await door.screenshot({ path: `${OUT}/firm-gate.png` });
await door.evaluate(() => document.querySelectorAll('div.fixed.inset-0').forEach((el) => el.remove()));
await sleep(500);
console.log('door inputs:', (await door.$$eval('input', (els) => els.map((e) => e.id).join(','))).slice(0, 120) || '(none)');
console.log('door text:', (await door.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160));
await door.screenshot({ path: `${OUT}/firm-door.png` });
await doorCtx.close();

await browser.close();
console.log('shots:', OUT);
console.log(JSON.stringify(results, null, 2));
