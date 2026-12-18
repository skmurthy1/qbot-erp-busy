// Proof of the unified sign-in against a production-shaped local server (DEMO_MODE=0, cloud forced
// on with ?cloud=1). Three outcomes: a firm that claims the email opens the console, an account
// with no firm claim opens the books, and a claim that cannot open stops with a message instead of
// dropping a CA into client books.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';

const PORT = 3397;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ROOT = process.cwd();
const DB = `${ROOT}/data/proof-unilogin-e2e.db`;
const OUT = `${ROOT}/previews/2026-12-18-unified-login`;
const CA_EMAIL = 'caproof@local.test';
const CLIENT_EMAIL = 'clientproof@local.test';
const PASSWORD = 'KiranTextiles@26';

const fail = (message) => {
  throw new Error(message);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

rmSync(DB, { force: true });
mkdirSync(`${ROOT}/data`, { recursive: true });
mkdirSync(OUT, { recursive: true });

const server = spawn(
  process.execPath,
  ['server/index.mjs'],
  {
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
  },
);

// A firm record the console can open: an issued (non-seeded) digest and a matching owner email.
const firmRecord = (email, overrides = {}) => ({
  id: 'cf-proof',
  name: 'Proof & Associates',
  ownerName: 'CA Proof',
  mobile: '9886600000',
  email: '',
  loginId: 'PROOF-CA',
  passwordDigest: 'nx1$600000$0011223344556677$9a',
  active: true,
  createdAt: '2026-12-18',
  maxClients: 50,
  ownerEmail: email,
  ...overrides,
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

async function signIn(page, email) {
  await page.goto(`${ORIGIN}/?cloud=1#/erp/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#cloud-login-email', { timeout: 30000 });
  await page.fill('#cloud-login-email', email);
  await page.fill('#cloud-login-password', PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await sleep(4000);
  return page.url();
}

async function setDoc(email, mutate) {
  const db = new DatabaseSync(DB);
  const row = db
    .prepare(
      'select w.user_id, w.doc from workspaces w join users u on u.id = w.user_id where u.username = ?',
    )
    .get(email);
  if (!row) fail(`no workspace for ${email}`);
  const doc = JSON.parse(row.doc);
  mutate(doc);
  db.prepare('update workspaces set doc = ? where user_id = ?').run(JSON.stringify(doc), row.user_id);
  db.close();
}

function peekDoc(email) {
  const db = new DatabaseSync(DB, { readOnly: true });
  const row = db
    .prepare(
      'select w.doc from workspaces w join users u on u.id = w.user_id where u.username = ?',
    )
    .get(email);
  db.close();
  if (!row) return 'MISSING';
  const doc = JSON.parse(row.doc);
  return JSON.stringify(
    (doc.caFirms || []).map((f) => ({
      id: f.id,
      loginId: f.loginId,
      ownerEmail: f.ownerEmail,
      active: f.active,
    })),
  );
}

try {
  for (let i = 0; i < 40 && !existsSync(DB); i += 1) await sleep(250);
  await sleep(1000);

  const browser = await chromium.launch();
  // Each step gets its own profile: a signed-in browser refuses to open the signup form again.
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

  await setDoc(CA_EMAIL, (doc) => {
    doc.caFirms = [firmRecord(CA_EMAIL)];
  });

  const { page, context } = await openPage();
  await page.goto(`${ORIGIN}/?cloud=1#/erp/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#cloud-login-email', { timeout: 30000 });
  await page.fill('#cloud-login-email', CA_EMAIL);
  await page.fill('#cloud-login-password', PASSWORD);
  await page.screenshot({ path: `${OUT}/signin-1440.png` });
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await sleep(4000);
  const caUrl = page.url();
  const caHeading = (await page.locator('h1, h2').first().innerText().catch(() => '')).trim();
  await page.screenshot({ path: `${OUT}/ca-console-1440.png` });
  console.log('CA sign-in  ->', caUrl.replace(ORIGIN, ''), '| heading:', caHeading);

  await context.close();
  const clientSession = await openPage();
  const clientUrl = await signIn(clientSession.page, CLIENT_EMAIL);
  await clientSession.page.screenshot({ path: `${OUT}/client-dashboard-1440.png` });
  console.log('client sign-in ->', clientUrl.replace(ORIGIN, ''));
  await clientSession.context.close();

  // The same account, but now its firm claim is paused: it must stop, not open the books.
  await setDoc(CLIENT_EMAIL, (doc) => {
    doc.caFirms = [firmRecord(CLIENT_EMAIL, { id: 'cf-blocked', loginId: 'BLOCKED-CA', active: false })];
  });
  console.log('stored claim before blocked run:', peekDoc(CLIENT_EMAIL));
  const blockedSession = await openPage();
  const blockedUrl = await signIn(blockedSession.page, CLIENT_EMAIL);
  const blockedError = (await blockedSession.page
    .locator('[role=alert]')
    .innerText()
    .catch(() => '')).trim();
  console.log(
    'paused firm  ->',
    blockedUrl.replace(ORIGIN, ''),
    '| alert:',
    blockedError.replace(/\s+/g, ' ').slice(0, 140),
  );
  await blockedSession.page.screenshot({ path: `${OUT}/blocked-alert-1440.png` });
  await blockedSession.context.close();

  // The single-door copy on the public site, from the same bundle the release will ship.
  for (const width of [1440, 390]) {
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

  console.log('shots:', OUT);
  console.log('stored claim after blocked run:', peekDoc(CLIENT_EMAIL));

  await browser.close();

  const ok =
    caUrl.includes('#/firm') &&
    /Proof & Associates/.test(caHeading) &&
    clientUrl.includes('#/erp/dashboard') &&
    blockedUrl.includes('#/erp/login') &&
    /CA firm/.test(blockedError);
  console.log(ok ? 'PROOF PASS' : 'PROOF FAIL');
  process.exitCode = ok ? 0 : 1;
} finally {
  server.kill('SIGTERM');
}
