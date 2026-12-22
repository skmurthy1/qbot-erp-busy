// Public-site UX proof: the marketing pages carry no workspace cloud badge over their
// buttons, every primary call to action opens the free-trial signup instead of the gated
// workspace, phones show a Sign in link in the header, and shortcut chips never start a
// wrapped line with a stray separator.
import { chromium } from 'playwright';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNexoraServer } from '../server/app.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'previews', '2026-12-23-landing-ux');
const dir = mkdtempSync(join(tmpdir(), 'landing-ux-'));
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
  appOrigins: ['http://127.0.0.1:4199'],
  demoMode: false,
});
await new Promise((resolve, reject) => {
  instance.server.once('error', reject);
  instance.server.listen(4199, '127.0.0.1', resolve);
});
const base = 'http://127.0.0.1:4199';

const browser = await chromium.launch();
try {
  const widths = [1440, 1280, 1024, 768, 390];
  for (const width of widths) {
    const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 } });
    const page = await context.newPage();
    for (const route of ['/', '/pricing']) {
      await page.goto(`${base}${route}?cloud=1`, { waitUntil: 'networkidle' });
      await sleep(800);
      const at = `${route} @${width}`;
      ok(`${at}: no workspace cloud badge`, (await page.locator('[aria-label^="Cloud status:"]').count()) === 0);

      const covered = await page.evaluate(() => {
        const hits = [];
        for (const cta of document.querySelectorAll('a, button')) {
          if (!/Start 7-day trial/i.test(cta.textContent ?? '')) continue;
          const r = cta.getBoundingClientRect();
          for (const el of document.body.querySelectorAll('*')) {
            const style = getComputedStyle(el);
            if (style.position !== 'fixed' || style.visibility === 'hidden' || style.display === 'none') continue;
            const b = el.getBoundingClientRect();
            if (b.width < 8 || b.height < 8) continue;
            if (b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top) {
              hits.push(el.getAttribute('aria-label') || el.className.toString().slice(0, 60));
            }
          }
        }
        return hits;
      });
      ok(`${at}: no floating element sits on a plan button`, covered.length === 0, covered.join(' | '));

      ok(
        `${at}: header shows a Sign in link`,
        (await page.locator('header a[href="/#/erp/login"]:visible').count()) >= 1,
      );
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      ok(`${at}: no horizontal overflow`, overflow <= 0, `${overflow}px`);
    }
    await context.close();
  }

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  await page.goto(`${base}/?cloud=1`, { waitUntil: 'networkidle' });
  await sleep(600);
  const primary = page.locator('main a', { hasText: 'Start the free trial' }).first();
  ok(
    'hero primary button is Start the free trial → signup',
    (await primary.getAttribute('href')) === '/#/erp/signup',
    (await primary.getAttribute('href')) ?? 'missing',
  );

  for (const route of ['/', '/demo', '/pricing', '/product', '/compare', '/compare/tally', '/about']) {
    await page.goto(`${base}${route}?cloud=1`, { waitUntil: 'networkidle' });
    const gated = await page.locator('a[href="/#/erp"], a[href="#/erp"]').count();
    ok(`${route}: no link drops the visitor on the sign-in gate`, gated === 0, `${gated} link(s)`);
  }

  await page.goto(`${base}/?cloud=1`, { waitUntil: 'networkidle' });
  await sleep(400);
  await page.screenshot({ path: join(OUT, 'home-1440.png') });
  await page.setViewportSize({ width: 1024, height: 900 });
  await sleep(400);
  await page.screenshot({ path: join(OUT, 'home-1024.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await sleep(400);
  await page.screenshot({ path: join(OUT, 'home-390.png') });
  const chipsOk = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('div.flex-wrap')].filter(
      (row) => row.querySelector('kbd') && [...row.children].every((chip) => chip.querySelector('kbd')),
    );
    return rows.length > 0 && rows.every((row) => [...row.children].every((chip) => chip.firstElementChild?.tagName === 'KBD'));
  });
  ok('the shortcut chips start every wrapped line with its key, not a separator', chipsOk);

  await page.goto(`${base}/pricing?cloud=1`, { waitUntil: 'networkidle' });
  await sleep(600);
  await page.screenshot({ path: join(OUT, 'pricing-390.png'), fullPage: true });
  await page.locator('article', { hasText: 'Individual' }).first().screenshot({ path: join(OUT, 'pricing-card-390.png') });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${base}/demo?cloud=1`, { waitUntil: 'networkidle' });
  await sleep(600);
  await page.screenshot({ path: join(OUT, 'demo-1440.png'), fullPage: true });

  // Regression guard: the workspace console still carries its cloud badge.
  await page.goto(`${base}/?cloud=1#/erp`, { waitUntil: 'domcontentloaded' });
  await sleep(1200);
  ok(
    'the workspace console keeps its cloud status button',
    (await page.locator('[aria-label^="Cloud status:"]').count()) === 1,
  );
  await context.close();
} finally {
  await browser.close();
  await instance.close();
  rmSync(dir, { recursive: true, force: true });
}

const failed = checks.filter((c) => !c.pass);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed · screenshots in ${OUT}`);
process.exit(failed.length ? 1 : 0);
