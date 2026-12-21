// Renders the live (Razorpay-backed) subscription screen and checkout from dist/, at every
// supported width, and keeps the screenshots plus a pass/fail ledger under previews/.
// A second un-armed server is rendered alongside as the control: without gateway keys the
// screen must still look and behave exactly like the demo checkout it replaced.
import { chromium } from 'playwright';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNexoraServer } from '../server/app.mjs';
import { GATEWAY_KEY_ID, GATEWAY_SECRET, FAKE_CHECKOUT_JS, stubRazorpayGateway } from '../e2e/fake-gateway.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'previews', '2026-12-21-razorpay-live');
const LIVE_PORT = 4198;
const DEMO_PORT = 4199;
const dir = mkdtempSync(join(tmpdir(), 'razorpay-proof-'));
mkdirSync(OUT, { recursive: true });
process.env.NEXORA_REGISTER_IP_LIMIT = '300';

const checks = [];
const ok = (name, pass, detail = '') => {
  checks.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} · ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function start(port, razorpay) {
  const instance = createNexoraServer({
    publicDir: join(ROOT, 'dist'),
    dbPath: join(dir, `proof-${port}.db`),
    appOrigins: [`http://127.0.0.1:${port}`],
    demoMode: false,
    razorpayKeyId: razorpay ? GATEWAY_KEY_ID : null,
    razorpayKeySecret: razorpay ? GATEWAY_SECRET : null,
    razorpayFetch: razorpay ? stubRazorpayGateway() : null,
  });
  return new Promise((resolve, reject) => {
    instance.server.once('error', reject);
    instance.server.listen(port, '127.0.0.1', () => resolve(instance));
  });
}

const live = await start(LIVE_PORT, true);
const demo = await start(DEMO_PORT, false);
const browser = await chromium.launch();
const problems = [];
// Every cold boot probes for an existing session before the sign-up form runs, so these two
// statuses are expected on a fresh database and say nothing about the checkout.
const BOOTSTRAP_PROBES = ['/api/me', '/api/workspace'];

async function signUp(page, port) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await page.route('**checkout.razorpay.com/v1/checkout.js', (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_CHECKOUT_JS }),
  );
  await page.goto(`http://127.0.0.1:${port}/?cloud=1#/erp/signup`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Business name').fill(`Ledger Live ${stamp}`);
  await page.getByLabel('Owner name').fill('Asha Rao');
  await page.getByLabel('Mobile').fill(`9${String(Date.now()).slice(-9)}`);
  await page.getByLabel('Email').fill(`rzp-${stamp}@example.in`);
  await page.getByLabel('Password', { exact: true }).fill('V9k!Qz2#Lm7@Rt4');
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await page.locator('h1:visible', { hasText: 'Overview' }).first().waitFor({ timeout: 30_000 });
  await page.goto(`http://127.0.0.1:${port}/?cloud=1#/erp/subscription`, {
    waitUntil: 'domcontentloaded',
  });
  await page.locator('h1:has-text("My subscription"):visible').first().waitFor();
  await sleep(500);
}

const openCheckout = async (page) => {
  await page.getByRole('button', { name: /Convert to paid plan/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Continue to payment' }).click();
  await sleep(300);
  return dialog;
};

/**
 * Saves the invoice the customer downloads and renders it on its own, because the GST document is
 * the copy that actually leaves the app.
 */
const renderInvoice = async (page, dialog, name) => {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 20_000 }),
    dialog.getByRole('button', { name: 'Download invoice' }).click(),
  ]);
  const file = join(OUT, `${name}.html`);
  await download.saveAs(file);
  const html = readFileSync(file, 'utf8');
  const sheet = await page.context().newPage();
  await sheet.setContent(html, { waitUntil: 'load' });
  await sheet.screenshot({ path: join(OUT, `${name}.png`), fullPage: true });
  await sheet.close();
  return html;
};

try {
  for (const width of [1440, 1280, 1024, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => problems.push(`pageerror ${width}: ${error.message}`));
    page.on('console', (message) => {
      // The generic resource text carries no URL; the response listener below records the same
      // failure with the endpoint, which is what makes it possible to judge it.
      const text = message.type() === 'error' ? message.text() : '';
      if (text && !text.startsWith('Failed to load resource')) problems.push(`console ${width}: ${text}`);
    });
    page.on('response', (response) => {
      if (response.status() < 400) return;
      if (BOOTSTRAP_PROBES.some((path) => response.url().endsWith(path))) return;
      problems.push(`http ${width}: ${response.status()} ${response.url()}`);
    });
    await signUp(page, LIVE_PORT);
    if (width === 1440) {
      const banner = await page.locator('body').innerText();
      ok('the trial banner does not promise automatic billing', !banner.includes('bills at'));
      ok('the trial banner prices the plan', banner.includes('Pay ₹500 per month when you convert'), '');
    }
    await page.screenshot({ path: join(OUT, `${width}-01-subscription.png`), fullPage: true });
    const dialog = await openCheckout(page);
    await page.screenshot({ path: join(OUT, `${width}-02-checkout.png`) });
    await dialog.getByRole('button', { name: /^Pay / }).click();
    await page.locator('#e2e-rzp-sheet').waitFor({ timeout: 20_000 });
    await sleep(400);
    await page.screenshot({ path: join(OUT, `${width}-03-gateway-window.png`) });
    if (width === 1440) {
      ok(
        'the gateway window is opened with the published key id',
        (await page.locator('#e2e-rzp-key').innerText()) === GATEWAY_KEY_ID,
      );
      ok(
        'the amount comes from the server catalogue (₹500 = 50000 paise)',
        (await page.locator('#e2e-rzp-amount').innerText()) === '50000',
      );
    }
    await page.locator('#e2e-rzp-pay').click();
    await dialog.getByText('Payment successful').waitFor({ timeout: 20_000 });
    await sleep(300);
    await page.screenshot({ path: join(OUT, `${width}-04-receipt.png`) });
    if (width === 1440) {
      const reference = (await dialog.getByText(/^Razorpay · pay_/).first().innerText()).trim();
      ok('the receipt carries the gateway payment reference', reference.startsWith('Razorpay · pay_'), reference);
      ok(
        'the receipt says the payment was verified, not simulated',
        (await dialog.getByText('Razorpay · payment verified').count()) === 1,
      );
      const receiptText = await dialog.innerText();
      ok(
        'the receipt carries the gateway reference rather than a demo stamp',
        receiptText.includes('pay_order_e2e_1') && !receiptText.includes('pay_demo'),
      );
      const invoiceHtml = await renderInvoice(page, dialog, '1440-06-invoice-live');
      ok(
        'the downloaded invoice names the gateway reference',
        invoiceHtml.includes('Reference pay_order_e2e_1'),
      );
      ok(
        'the downloaded invoice never calls itself a demo',
        !invoiceHtml.includes('demo invoice') &&
          !invoiceHtml.includes('demo billing') &&
          !invoiceHtml.includes('>Demo<'),
      );
      await dialog.getByRole('button', { name: 'Done' }).click();
      await sleep(800);
      await page.screenshot({ path: join(OUT, '1440-05-billing-history.png'), fullPage: true });
      ok(
        'the invoice is in the billing history with the same reference',
        (await page.getByRole('cell', { name: reference }).count()) === 1,
        reference,
      );
    } else {
      await dialog.getByRole('button', { name: 'Done' }).click();
      await sleep(500);
    }
    if (width === 1440) {
      const bodyText = await page.locator('main').innerText();
      ok('no auto-renew switch is offered on a live deployment', (await page.getByRole('switch', { name: 'Auto-renew' }).count()) === 0);
      ok('no saved-card list is offered on a live deployment', !bodyText.includes('Add a new payment method'));
      ok('the screen names the gateway', bodyText.includes('Pay with Razorpay'));
      ok('the screen stops calling billing a demo', !bodyText.includes('demo billing'));
    }
    await context.close();
  }

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await signUp(page, DEMO_PORT);
  const demoBanner = await page.locator('body').innerText();
  ok(
    'without keys the trial banner still describes automatic billing',
    demoBanner.includes('bills at ₹500 per month'),
  );
  await page.screenshot({ path: join(OUT, '00-demo-control-subscription.png'), fullPage: true });
  const dialog = await openCheckout(page);
  await page.screenshot({ path: join(OUT, '00-demo-control-checkout.png') });
  const demoText = await dialog.innerText();
  ok('without keys the checkout still collects its own methods', demoText.includes('Add a new payment method'));
  ok('without keys the demo gateway copy is unchanged', demoText.includes('Demo gateway · no money moves'));
  ok('without keys the auto-renew switch is still there', (await page.getByRole('switch', { name: 'Auto-renew' }).count()) === 1);
  await dialog.getByLabel('UPI ID').fill('asha@okhdfcbank');
  await dialog.getByRole('button', { name: /^Pay / }).click();
  await dialog.getByText('Payment successful').waitFor({ timeout: 20_000 });
  const demoInvoice = await renderInvoice(page, dialog, '00-demo-control-invoice');
  ok('without keys the downloaded invoice still says demo', demoInvoice.includes('demo invoice'));
  await dialog.getByRole('button', { name: 'Done' }).click();
  await sleep(500);
  await context.close();
} finally {
  await browser.close();
  await live.close();
  await demo.close();
  rmSync(dir, { recursive: true, force: true });
}

ok(
  'no console, runtime or unexpected HTTP errors while paying',
  problems.length === 0,
  problems.slice(0, 3).join(' | '),
);
const failed = checks.filter((entry) => !entry.pass);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed · ${OUT}`);
process.exit(failed.length === 0 ? 0 : 1);
