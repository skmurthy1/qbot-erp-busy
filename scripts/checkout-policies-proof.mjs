// Renders the in-app subscription screen and checkout dialog from dist/ and checks the policy note.
import { chromium } from 'playwright';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNexoraServer } from '../server/app.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'previews', '2026-12-21-payment-policies');
const dir = mkdtempSync(join(tmpdir(), 'checkout-proof-'));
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
const base = `http://127.0.0.1:4199`;
const stamp = Date.now().toString(36);

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  const failingRequests = [];
  page.on('response', (response) => {
    if (response.status() >= 400) failingRequests.push(`${response.status()} ${response.url()}`);
  });

  await page.goto(`${base}/?cloud=1#/erp/signup`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Business name').fill(`Proof Retail ${stamp}`);
  await page.getByLabel('Owner name').fill('Asha Rao');
  await page.getByLabel('Mobile').fill(`9${String(Date.now()).slice(-9)}`);
  await page.getByLabel('Email').fill(`checkout-${stamp}@example.in`);
  await page.getByLabel('Password', { exact: true }).fill('V9k!Qz2#Lm7@Rt4');
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await page.waitForSelector('h1:has-text("Overview")', { timeout: 30_000 });

  await page.goto(`${base}/?cloud=1#/erp/subscription`, { waitUntil: 'domcontentloaded' });
  await page.locator('h1:has-text("My subscription"):visible').first().waitFor();
  await sleep(600);

  const note = page.getByText('By paying you agree to our');
  ok('subscription screen shows the policy note', await note.isVisible());
  for (const [href, label] of [
    ['/terms', 'Terms of service'],
    ['/refund', 'Refund & cancellation policy'],
    ['/privacy', 'Privacy policy'],
  ]) {
    const link = note.locator(`a[href="${href}"]`);
    ok(
      `subscription note links ${label} in a new tab`,
      (await link.count()) === 1 &&
        (await link.innerText()).trim() === label &&
        (await link.getAttribute('target')) === '_blank' &&
        /noopener/.test(await link.getAttribute('rel')),
    );
  }
  const cardOrder = await note
    .locator('xpath=ancestor::section[1]')
    .locator('a, button')
    .evaluateAll((els) => els.map((el) => el.getAttribute('href') ?? el.textContent?.trim() ?? ''));
  ok(
    'pay button sits above the note on the screen',
    cardOrder.findIndex((text) => text.includes('Convert to paid')) <
      cardOrder.findIndex((text) => text === '/terms'),
    cardOrder.slice(0, 4).join(' → '),
  );
  await note.locator('xpath=ancestor::section[1]').screenshot({
    path: join(OUT, 'subscription-card-1440.png'),
  });

  await page.getByRole('button', { name: /Convert to paid plan/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Continue to payment' }).click();
  await dialog.getByRole('button', { name: /^Pay / }).waitFor();
  await sleep(400);
  const dialogNote = dialog.getByText('By paying you agree to our');
  ok('checkout dialog shows the policy note', await dialogNote.isVisible());
  const footerOrder = await dialogNote.locator('xpath=..').evaluate((el) =>
    [...el.querySelectorAll('a,button')].map((node) => node.getAttribute('href') ?? node.textContent?.trim()),
  );
  ok(
    'pay button sits directly above the note in the dialog',
    footerOrder[0] === 'Back' &&
      String(footerOrder[1]).startsWith('Pay') &&
      footerOrder.slice(2).join(',') === '/terms,/refund,/privacy',
    footerOrder.join(' → '),
  );
  await dialog.screenshot({ path: join(OUT, 'checkout-dialog-1440.png') });
  await page.keyboard.press('Escape');
  await sleep(300);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}/?cloud=1#/erp/subscription`, { waitUntil: 'domcontentloaded' });
  await page.locator('h1:has-text("My subscription"):visible').first().waitFor();
  await sleep(600);
  let overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok('subscription screen has no horizontal overflow at 390px', overflow <= 0, `${overflow}px`);
  await page.locator('p:has-text("By paying you agree to our"):visible').screenshot({
    path: join(OUT, 'subscription-note-390.png'),
  });

  await page.getByRole('button', { name: /Convert to paid plan/ }).click();
  const mobileDialog = page.getByRole('dialog');
  await mobileDialog.getByRole('button', { name: 'Continue to payment' }).click();
  await mobileDialog.getByRole('button', { name: /^Pay / }).waitFor();
  await sleep(400);
  overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok('checkout dialog has no horizontal overflow at 390px', overflow <= 0, `${overflow}px`);
  await mobileDialog.screenshot({ path: join(OUT, 'checkout-dialog-390.png') });

  const benign = failingRequests.filter(
    (entry) => !/\/api\/me\b|\/api\/workspace\b|\/favicon|icons\//.test(entry),
  );
  ok(
    'no unexpected console errors or failing requests',
    benign.length === 0 && errors.every((text) => !/Error:/.test(text)),
    [...benign, ...errors.filter((text) => /Error:/.test(text))].slice(0, 3).join(' | '),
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
