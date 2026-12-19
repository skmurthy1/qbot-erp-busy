// Renders and checks the public privacy policy page from the built dist/.
import { chromium } from 'playwright';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNexoraServer } from '../server/app.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'previews', '2026-12-19-privacy-policy');
const dir = mkdtempSync(join(tmpdir(), 'privacy-proof-'));
mkdirSync(OUT, { recursive: true });

const checks = [];
const ok = (name, pass, detail = '') => {
  checks.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} · ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const instance = createNexoraServer({
  publicDir: join(ROOT, 'dist'),
  dbPath: join(dir, 'proof.db'),
  appOrigins: ['http://127.0.0.1'],
});
await new Promise((resolve, reject) => {
  instance.server.once('error', reject);
  instance.server.listen(0, '127.0.0.1', resolve);
});
const port = instance.server.address().port;
const base = `http://127.0.0.1:${port}`;

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));

  const response = await page.goto(`${base}/privacy`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('h1');
  await sleep(400);

  ok('GET /privacy answers 200', response.status() === 200, String(response.status()));
  ok('title is the privacy document', /^Privacy policy · CloudBills$/.test(await page.title()), await page.title());
  ok('canonical is https://cloudbills.in/privacy',
    (await page.locator('link[rel="canonical"]').getAttribute('href')) === 'https://cloudbills.in/privacy');
  ok('og:url matches the canonical',
    (await page.locator('meta[property="og:url"]').getAttribute('content')) === 'https://cloudbills.in/privacy');
  ok('robots is indexable', /^index/.test(await page.locator('meta[name="robots"]').getAttribute('content')));
  ok('exactly one h1', (await page.locator('h1').count()) === 1);
  ok('h1 says Privacy policy', (await page.locator('h1').innerText()).trim() === 'Privacy policy');

  const text = await page.locator('main').innerText();
  ok('all 11 sections are rendered', (await page.locator('main section[id] h2').count()) === 11,
    String(await page.locator('main section[id] h2').count()));
  ok('carries the Google Limited Use sentence', /CloudBills’ use and transfer to any other app of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements\./.test(text.replace(/’/g, '’')));
  ok('describes the drive.file scope', text.includes('drive.file'));
  ok('names the real contact address', text.includes('nexorasoftwares@gmail.com') && text.includes('+91 81975 90985'));
  ok('says the backup file is not encrypted', /not encrypted/i.test(text));
  ok('footer has the Privacy policy link', (await page.locator('footer a[href="/privacy"]').count()) === 1);

  // In-page anchor: TOC link jumps without leaving the page.
  await page.locator('aside a[href="#google-drive"]').click();
  await sleep(500);
  const hash = await page.evaluate(() => location.hash);
  ok('TOC anchor sets the hash', hash === '#google-drive', hash);
  ok('page stays on the privacy document after the anchor',
    (await page.locator('h1').innerText()).trim() === 'Privacy policy' && new URL(page.url()).pathname === '/privacy');
  const inView = await page.locator('#google-drive-title').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.top < window.innerHeight;
  });
  ok('anchor target scrolls into view', inView);
  await page.screenshot({ path: join(OUT, 'privacy-anchor-google-drive-1440.png') });

  // Footer link from the home page opens the privacy page through the SPA router.
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('footer');
  await page.locator('footer a[href="/privacy"]').scrollIntoViewIfNeeded();
  await sleep(300);
  await page.locator('footer').screenshot({ path: join(OUT, 'home-footer-1440.png') });
  await page.locator('footer a[href="/privacy"]').click();
  await sleep(500);
  ok('footer link routes to /privacy', new URL(page.url()).pathname === '/privacy' && (await page.locator('h1').innerText()).trim() === 'Privacy policy', page.url());

  // Width sweep.
  await page.goto(`${base}/privacy`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('h1');
  for (const width of [1440, 1280, 1024, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await sleep(500);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(`no horizontal overflow at ${width}px`, overflow <= 0, `${overflow}px`);
    await page.screenshot({ path: join(OUT, `privacy-${width}.png`), fullPage: true });
  }

  ok('no console or page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  await context.close();
} finally {
  await browser.close();
  await instance.close();
  rmSync(dir, { recursive: true, force: true });
}

const failed = checks.filter((c) => !c.pass);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed · screenshots in ${OUT}`);
process.exit(failed.length ? 1 : 0);
