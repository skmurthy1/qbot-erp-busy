// Renders and checks the two payment-gateway policy pages plus the footer contact block from dist/.
import { chromium } from 'playwright';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNexoraServer } from '../server/app.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'previews', '2026-12-21-payment-policies');
const dir = mkdtempSync(join(tmpdir(), 'policies-proof-'));
mkdirSync(OUT, { recursive: true });

const checks = [];
const ok = (name, pass, detail = '') => {
  checks.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} · ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ADDRESS =
  '1st Floor, KSM Complex, 399/1, K Channasandra Main Rd, Sakamma Muniyappa Layout, Horamavu Post, Kalkere, Bengaluru, Karnataka 560043';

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

const PAGES = [
  {
    path: '/terms',
    h1: 'Terms of service',
    title: 'Terms of service · CloudBills',
    sections: 15,
    anchor: 'plans-and-payment',
    phrases: [
      'no card is charged automatically',
      '₹500 a month',
      'CloudBills does not submit anything to the GST portal or the IRP',
      'courts at Bengaluru, Karnataka',
    ],
  },
  {
    path: '/refund',
    h1: 'Cancellation & refund policy',
    title: 'Cancellation & refund policy · CloudBills',
    sections: 12,
    anchor: 'money-back',
    phrases: [
      'within 7 days of that payment',
      'initiated to the original payment method within 5–7 business days',
      'No physical goods are shipped',
      'There is no auto-renewal',
    ],
  },
];

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));

  for (const entry of PAGES) {
    const response = await page.goto(`${base}${entry.path}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('h1');
    await sleep(400);

    ok(`GET ${entry.path} answers 200`, response.status() === 200, String(response.status()));
    ok(`${entry.path} title`, (await page.title()) === entry.title, await page.title());
    ok(
      `${entry.path} canonical`,
      (await page.locator('link[rel="canonical"]').getAttribute('href')) ===
        `https://cloudbills.in${entry.path}`,
    );
    ok(
      `${entry.path} og:url matches the canonical`,
      (await page.locator('meta[property="og:url"]').getAttribute('content')) ===
        `https://cloudbills.in${entry.path}`,
    );
    ok(
      `${entry.path} robots is indexable`,
      /^index/.test(await page.locator('meta[name="robots"]').getAttribute('content')),
    );
    ok(`${entry.path} has one h1`, (await page.locator('h1').count()) === 1);
    ok(
      `${entry.path} h1 says “${entry.h1}”`,
      (await page.locator('h1').innerText()).trim() === entry.h1,
      (await page.locator('h1').innerText()).trim(),
    );
    const count = await page.locator('main section[id] h2').count();
    ok(`${entry.path} renders all ${entry.sections} sections`, count === entry.sections, String(count));
    ok(`${entry.path} carries no FAQ schema`, (await page.locator('script[data-route-ld]').count()) === 0);

    const text = await page.locator('main').innerText();
    for (const phrase of entry.phrases) {
      ok(`${entry.path} states “${phrase.slice(0, 42)}…”`, text.includes(phrase));
    }
    ok(
      `${entry.path} publishes the business identity`,
      text.includes(ADDRESS) && text.includes('29AOYPM2785A2ZD'),
    );
    ok(
      `${entry.path} links the contact details`,
      (await page.locator('main a[href="mailto:cs@cloudbills.in"]').count()) > 0 &&
        (await page.locator('main a[href="tel:+918880522522"]').count()) > 0,
    );

    await page.locator(`aside a[href="#${entry.anchor}"]`).click();
    await sleep(500);
    const hash = await page.evaluate(() => location.hash);
    ok(`${entry.path} TOC anchor sets the hash`, hash === `#${entry.anchor}`, hash);
    ok(
      `${entry.path} stays on the document after the anchor`,
      (await page.locator('h1').innerText()).trim() === entry.h1 &&
        new URL(page.url()).pathname === entry.path,
    );
    const inView = await page.locator(`#${entry.anchor}-title`).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= 0 && r.top < window.innerHeight;
    });
    ok(`${entry.path} anchor target scrolls into view`, inView);
    await page.screenshot({ path: join(OUT, `${entry.path.slice(1)}-top-1440.png`), fullPage: true });
  }

  // The three documents cross-link to each other below the body.
  await page.goto(`${base}/terms`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('h1');
  await page.locator('main a[href="/refund"]').scrollIntoViewIfNeeded();
  await page.locator('main a[href="/refund"]').click();
  await sleep(500);
  ok(
    'terms cross-link opens the refund policy',
    new URL(page.url()).pathname === '/refund' &&
      (await page.locator('h1').innerText()).trim() === 'Cancellation & refund policy',
    page.url(),
  );

  // Footer: contact block plus the four policy links, on the home page.
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('footer');
  await page.locator('footer').scrollIntoViewIfNeeded();
  await sleep(400);
  const footerText = await page.locator('footer').innerText();
  ok('footer carries the street address', footerText.includes(ADDRESS));
  ok('footer carries the GSTIN', footerText.includes('29AOYPM2785A2ZD'));
  ok('footer carries the email and phone', footerText.includes('cs@cloudbills.in') && footerText.includes('+91 88805 22522'));
  for (const [href, label] of [
    ['/terms', 'Terms of service'],
    ['/refund', 'Refund & cancellation'],
    ['/privacy', 'Privacy policy'],
    ['/about#about-support', 'Contact'],
  ]) {
    ok(
      `footer links ${label}`,
      (await page.locator(`footer a[href="${href}"]`).count()) === 1 &&
        footerText.includes(label),
    );
  }
  await page.locator('footer').screenshot({ path: join(OUT, 'home-footer-1440.png') });

  await page.locator('footer a[href="/terms"]').click();
  await sleep(500);
  ok(
    'footer link routes to /terms',
    new URL(page.url()).pathname === '/terms' &&
      (await page.locator('h1').innerText()).trim() === 'Terms of service',
    page.url(),
  );

  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('footer');
  await page.locator('footer a[href="/about#about-support"]').click();
  await sleep(700);
  const supportInView = await page.locator('#about-support').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.top < window.innerHeight;
  });
  ok(
    'footer Contact opens the About support block',
    new URL(page.url()).pathname === '/about' && supportInView,
    page.url(),
  );
  await page.screenshot({ path: join(OUT, 'about-contact-from-footer-1440.png') });

  // Pricing page: the three policies sit under the plan buttons, before checkout.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${base}/pricing`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#pricing a[href="/#/erp/signup"]');
  await sleep(400);
  const pricing = page.locator('#pricing');
  for (const [href, label] of [
    ['/terms', 'Terms of service'],
    ['/refund', 'Refund & cancellation policy'],
    ['/privacy', 'Privacy policy'],
  ]) {
    const link = pricing.locator(`a[href="${href}"]`);
    ok(
      `pricing links ${label}`,
      (await link.count()) === 1 &&
        (await link.innerText()).trim() === label &&
        await link.isVisible(),
    );
  }
  const pricingHrefs = await pricing.locator('a').evaluateAll((els) =>
    els.map((el) => el.getAttribute('href')),
  );
  ok(
    'pricing shows the plan buttons before the policies',
    pricingHrefs.slice(0, 2).every((href) => href === '/#/erp/signup') &&
      pricingHrefs.slice(2).sort().join(',') === '/privacy,/refund,/terms',
    pricingHrefs.join(' → '),
  );
  const pricingText = await pricing.innerText();
  ok(
    'pricing states the manual renewal and 7-day money-back',
    pricingText.includes('no card is charged automatically') &&
      pricingText.includes('refundable within 7 days'),
  );
  await pricing.screenshot({ path: join(OUT, 'pricing-block-1440.png') });
  await pricing.locator('a[href="/refund"]').click();
  await sleep(500);
  ok(
    'pricing policy link routes to /refund',
    new URL(page.url()).pathname === '/refund' &&
      (await page.locator('h1').innerText()).trim() === 'Cancellation & refund policy',
    page.url(),
  );

  // Width sweep on both documents, the pricing page and the footer block.
  for (const entry of [...PAGES, { path: '/pricing', h1: 'Plans that fit the firm.' }]) {
    for (const width of [1440, 1280, 1024, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(`${base}${entry.path}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('h1');
      await sleep(400);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      ok(`${entry.path} has no horizontal overflow at ${width}px`, overflow <= 0, `${overflow}px`);
      await page.screenshot({ path: join(OUT, `${entry.path.slice(1)}-${width}.png`), fullPage: true });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}/pricing`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#pricing a[href="/terms"]');
  await sleep(400);
  await page.locator('#pricing').screenshot({ path: join(OUT, 'pricing-block-390.png') });

  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('footer');
  await page.locator('footer').scrollIntoViewIfNeeded();
  await sleep(400);
  await page.locator('footer').screenshot({ path: join(OUT, 'home-footer-390.png') });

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
