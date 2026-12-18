// Two doors, kept apart: the client sign-in only ever opens books — even when the same email is
// written on a CA firm record — and the console opens only from its own page with the firm login ID.
// Run against a production-shaped local server (DEMO_MODE=0, cloud forced on with ?cloud=1).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';

const PORT = 3397;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ROOT = process.cwd();
const DB = `${ROOT}/data/proof-doors-e2e.db`;
const OUT = `${ROOT}/previews/2026-12-18-login-doors`;
const CA_EMAIL = 'caproof@local.test';
const CLIENT_EMAIL = 'clientproof@local.test';
const PASSWORD = 'KiranTextiles@26';
const FIRM_LOGIN_ID = 'PROOF-CA';
const FIRM_PASSWORD = 'ProofCafirm@26';

const fail = (message) => {
  throw new Error(message);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The digest shape from src/lib/credentials.ts, so the console door really authenticates.
const mix = (hash, value) => {
  const h = (hash ^ value) >>> 0;
  const m = Math.imul(h, 0x01000193) >>> 0;
  return (m ^ (m >>> 13)) >>> 0;
};
function stretch(salt, secret, rounds) {
  let a = 0x811c9dc5;
  let b = 0xdeadbeef;
  let c = 0x41c8cebe;
  let d = 0x9e3779b9;
  for (let i = 0; i < salt.length; i += 1) {
    a = mix(a ^ salt.charCodeAt(i), b);
    b = mix(b + salt.charCodeAt(i), c);
  }
  for (let round = 0; round < rounds; round += 1) {
    for (let i = 0; i < secret.length; i += 1) {
      const code = secret.charCodeAt(i) + round + i;
      a = mix(a ^ code, b);
      b = mix(b + code, c);
      c = mix(c ^ code, d);
      d = mix(d + code, a);
    }
  }
  return [a, b, c, d].map((w) => (w >>> 0).toString(16).padStart(8, '0')).join('');
}
function stableSalt(loginId) {
  const needle = loginId.trim().toLowerCase();
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < needle.length; i += 1) {
    a = mix(a ^ needle.charCodeAt(i), b);
    b = mix(b + needle.charCodeAt(i), a);
  }
  return ((a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0')).slice(0, 8);
}
const FIRM_SALT = 'cafe1234';
if (FIRM_SALT === stableSalt(FIRM_LOGIN_ID)) fail('salt would read as a seeded credential');
const FIRM_DIGEST = `nx1$2048$${FIRM_SALT}$${stretch(FIRM_SALT, FIRM_PASSWORD, 2048)}`;

rmSync(DB, { force: true });
mkdirSync(`${ROOT}/data`, { recursive: true });
mkdirSync(OUT, { recursive: true });

const server = spawn(process.execPath, ['server/index.mjs'], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: '127.0.0.1',
    DB_PATH: DB,
    PUBLIC_DIR: `${ROOT}/dist`,
    APP_ORIGINS: ORIGIN,
    DEMO_MODE: '0',
    TRUST_PROXY: '0',
  },
  stdio: 'ignore',
});

// A firm record that the console door can open: an issued digest, active, no forced change.
// `ownerEmail` is written on purpose — the client door has to ignore it.
const firmRecord = (email) => ({
  id: 'cf-proof',
  name: 'Proof & Associates',
  ownerName: 'CA Proof',
  mobile: '9886600000',
  email: '',
  loginId: FIRM_LOGIN_ID,
  passwordDigest: FIRM_DIGEST,
  active: true,
  createdAt: '2026-12-18',
  maxClients: 50,
  ownerEmail: email,
});

async function signup(page, email, business) {
  await page.goto(`${ORIGIN}/?cloud=1#/erp/signup`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#signup-email', { timeout: 30000 });
  await page.fill('#signup-business', business);
  await page.fill('#signup-owner', 'Proof Owner');
  await page.fill('#signup-mobile', '9886655443');
  await page.fill('#signup-email', email);
  await page.fill('#signup-password', PASSWORD);
  await page.getByRole('button', { name: /create|start/i }).first().click();
  const reached = await page.waitForURL(/#\/erp\/dashboard/, { timeout: 40000 }).then(
    () => true,
    () => false,
  );
  if (!reached) {
    const text = await page.locator('body').innerText();
    fail(`signup for ${email} stayed on ${page.url()}: ${text.replace(/\s+/g, ' ').slice(0, 400)}`);
  }
  await sleep(2000);
}

async function signInCloud(page, email) {
  await page.goto(`${ORIGIN}/?cloud=1#/erp/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#cloud-login-email', { timeout: 30000 });
  await page.fill('#cloud-login-email', email);
  await page.fill('#cloud-login-password', PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await sleep(4000);
  return page.url();
}

async function signInFirm(page) {
  await page.goto(`${ORIGIN}/?cloud=1#/firm/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#firm-login-id', { timeout: 30000 });
  await page.evaluate(() => document.querySelectorAll('div.fixed.inset-0').forEach((el) => el.remove()));
  await page.fill('#firm-login-id', FIRM_LOGIN_ID);
  await page.fill('#firm-password', FIRM_PASSWORD);
  await page.getByRole('button', { name: 'Open CA console' }).click();
  await sleep(3000);
  return page.url();
}

function setDoc(email, mutate) {
  const db = new DatabaseSync(DB);
  const row = db
    .prepare('select w.user_id, w.doc from workspaces w join users u on u.id = w.user_id where u.username = ?')
    .get(email);
  if (!row) fail(`no workspace for ${email}`);
  const doc = JSON.parse(row.doc);
  mutate(doc);
  db.prepare('update workspaces set doc = ? where user_id = ?').run(JSON.stringify(doc), row.user_id);
  db.close();
}

try {
  for (let i = 0; i < 40 && !existsSync(DB); i += 1) await sleep(250);
  await sleep(1000);

  const browser = await chromium.launch();
  const openPage = async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    return { context, page: await context.newPage() };
  };

  {
    const { page, context } = await openPage();
    await signup(page, CA_EMAIL, 'CA Proof Practice');
    await context.close();
  }
  {
    const { page, context } = await openPage();
    await signup(page, CLIENT_EMAIL, 'Client Proof Traders');
    await context.close();
  }
  setDoc(CA_EMAIL, (doc) => {
    doc.caFirms = [firmRecord(CA_EMAIL)];
  });

  // Door one: a CA's own email, written on his firm record, still opens only the books.
  const caSession = await openPage();
  const caBooksUrl = await signInCloud(caSession.page, CA_EMAIL);
  const caBooksHeading = (await caSession.page.locator('h1, h2').first().innerText().catch(() => '')).trim();
  await caSession.page.screenshot({ path: `${OUT}/ca-books-1440.png` });
  console.log('CA email at client door ->', caBooksUrl.replace(ORIGIN, ''), '| heading:', caBooksHeading);

  // Door two: the same browser, the console page, the firm login ID.
  const firmUrl = await signInFirm(caSession.page);
  const firmHeading = (await caSession.page.locator('h1, h2').first().innerText().catch(() => '')).trim();
  await caSession.page.screenshot({ path: `${OUT}/ca-console-1440.png` });
  console.log('firm ID at CA door     ->', firmUrl.replace(ORIGIN, ''), '| heading:', firmHeading);
  await caSession.context.close();

  {
    const { page, context } = await openPage();
    const clientUrl = await signInCloud(page, CLIENT_EMAIL);
    await page.screenshot({ path: `${OUT}/client-dashboard-1440.png` });
    console.log('client email           ->', clientUrl.replace(ORIGIN, ''));
    await context.close();
  }

  // The two buttons on the public site, from the bundle this release ships.
  for (const width of [1440, 1024, 390]) {
    const site = await browser.newContext({ viewport: { width, height: 900 } });
    const sitePage = await site.newPage();
    await sitePage.goto(`${ORIGIN}/`, { waitUntil: 'networkidle' });
    await sitePage.waitForSelector('header', { timeout: 30000 });
    await sitePage.screenshot({ path: `${OUT}/header-${width}.png`, clip: { x: 0, y: 0, width, height: 260 } });
    await sitePage.goto(`${ORIGIN}/portals`, { waitUntil: 'networkidle' });
    await sitePage.waitForSelector('#portals', { timeout: 30000 });
    await sitePage.locator('#portals').screenshot({ path: `${OUT}/portals-${width}.png` });
    await sitePage.goto(`${ORIGIN}/`, { waitUntil: 'networkidle' });
    await sitePage.waitForSelector('footer', { timeout: 30000 });
    await sitePage.locator('footer').screenshot({ path: `${OUT}/footer-${width}.png` });
    await site.close();
  }

  const firmLogin = await openPage();
  await firmLogin.page.goto(`${ORIGIN}/?cloud=1#/firm/login`, { waitUntil: 'domcontentloaded' });
  await firmLogin.page.waitForSelector('#firm-login-id', { timeout: 30000 });
  await firmLogin.page.evaluate(() =>
    document.querySelectorAll('div.fixed.inset-0').forEach((el) => el.remove()),
  );
  await firmLogin.page.screenshot({ path: `${OUT}/firm-login-1440.png` });
  await firmLogin.context.close();

  await browser.close();

  const ok =
    caBooksUrl.includes('#/erp/dashboard') &&
    firmUrl.includes('#/firm/overview') &&
    /Proof & Associates/.test(firmHeading) &&
    !caBooksHeading.includes('Proof & Associates');
  console.log(ok ? 'PROOF PASS' : 'PROOF FAIL');
  process.exitCode = ok ? 0 : 1;
} finally {
  server.kill('SIGTERM');
}
