// One sign-in form decides the destination: the email written on a CA firm record opens the console,
// any other account email opens that company's books, restoring a workspace keeps that decision (a
// saved day-book session cannot bounce a practice back into a client), and the firm area itself offers
// no credentials form of its own. Run against a production-shaped local server (DEMO_MODE=0).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';

const PORT = 3397;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ROOT = process.cwd();
const DB = `${ROOT}/data/proof-doors-e2e.db`;
const OUT = `${ROOT}/previews/2026-12-18-one-door`;
const CA_EMAIL = 'caproof@local.test';
const CLIENT_EMAIL = 'clientproof@local.test';
const PASSWORD = 'KiranTextiles@26';
const FIRM_LOGIN_ID = 'PROOF-CA';
const FIRM_PASSWORD = 'ProofCafirm@26';

const fail = (message) => {
  throw new Error(message);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The digest shape from src/lib/credentials.ts, so the record looks like a real issued one.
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

// The retired door must not survive in the bundle the release actually serves. Landing and firm code
// ship in lazy chunks, so every asset is read rather than the ones index.html lists.
const staleFirmDoor = readdirSync(`${ROOT}/dist/assets`)
  .filter((name) => name.endsWith('.js'))
  .filter((name) => readFileSync(`${ROOT}/dist/assets/${name}`, 'utf8').includes('#/firm/login'))
  .map((name) => name.replace(/-[A-Za-z0-9_-]{8}\.js$/, ''));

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

// A practice record whose own email field is the sign-in identity.
const firmRecord = (email) => ({
  id: 'cf-proof',
  name: 'Proof & Associates',
  ownerName: 'CA Proof',
  mobile: '9886600000',
  email,
  loginId: FIRM_LOGIN_ID,
  passwordDigest: FIRM_DIGEST,
  active: true,
  createdAt: '2026-12-18',
  maxClients: 50,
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
    // The workspace a practice is handed carries the books it opened last. Restoring that document is
    // what put the CA in a client day book instead of the console, so the proof plants it on purpose.
    doc.erpSession = { clientId: doc.clients[0].id, impersonatedByAdmin: false };
  });

  // The practice's own email at the one form: the console opens, not the books.
  const caSession = await openPage();
  const caConsoleUrl = await signInCloud(caSession.page, CA_EMAIL);
  const caConsoleHeading = (await caSession.page.locator('h1, h2').first().innerText().catch(() => '')).trim();
  await caSession.page.screenshot({ path: `${OUT}/ca-console-1440.png` });
  console.log('CA email at the form  ->', caConsoleUrl.replace(ORIGIN, ''), '| heading:', caConsoleHeading);

  // Two warm ways back to the sign-in door, because a menu link and a refresh are different
  // navigations: a hash change never reloads the page, so the stored workspace is not read again.
  // Neither one may hand the practice a client day book.
  await caSession.page.goto(`${ORIGIN}/?cloud=1&r=1#/erp/login`, { waitUntil: 'domcontentloaded' });
  await sleep(6000);
  const reloadUrl = caSession.page.url().replace(ORIGIN, '').replace('/?cloud=1&r=1', '');
  const reloadHeading = (await caSession.page.locator('h1, h2').first().innerText().catch(() => '')).trim();
  await caSession.page.screenshot({ path: `${OUT}/ca-refresh-door-1440.png` });
  console.log('CA refresh at the door->', reloadUrl, '| heading:', reloadHeading);

  await caSession.page.evaluate(() => {
    window.location.hash = '#/erp/login';
  });
  await sleep(4500);
  const clickUrl = caSession.page.url().replace(ORIGIN, '');
  const clickHeading = (await caSession.page.locator('h1, h2').first().innerText().catch(() => '')).trim();
  await caSession.page.screenshot({ path: `${OUT}/ca-menu-click-1440.png` });
  console.log('CA link at the door   ->', clickUrl, '| heading:', clickHeading);
  // An act-as visit is the practice choosing to be inside a client, so the same warm path must leave
  // those books open instead of pulling it back to the console.
  setDoc(CA_EMAIL, (doc) => {
    doc.erpSession = { clientId: doc.clients[0].id, impersonatedByAdmin: true };
    doc.impersonation = {
      clientId: doc.clients[0].id,
      startedAt: new Date().toISOString(),
      source: 'cafirm',
      caFirmId: 'cf-proof',
      reason: 'REQUEST · Client request — the owner asked us to look',
      actorName: 'CA Proof',
    };
  });
  await caSession.page.goto(`${ORIGIN}/?cloud=1&a=1#/firm/overview`, { waitUntil: 'domcontentloaded' });
  await sleep(6000);
  await caSession.page.evaluate(() => {
    window.location.hash = '#/erp/login';
  });
  await sleep(4500);
  const actAsUrl = caSession.page.url().replace(ORIGIN, '');
  const actAsHeading = (await caSession.page.locator('h1, h2').first().innerText().catch(() => '')).trim();
  await caSession.page.screenshot({ path: `${OUT}/ca-act-as-1440.png` });
  console.log('CA acting as a client ->', actAsUrl, '| heading:', actAsHeading);
  setDoc(CA_EMAIL, (doc) => {
    doc.erpSession = null;
    doc.impersonation = null;
  });
  await caSession.context.close();

  const clientSession = await openPage();
  const clientUrl = await signInCloud(clientSession.page, CLIENT_EMAIL);
  const clientHeading = (await clientSession.page.locator('h1, h2').first().innerText().catch(() => '')).trim();
  await clientSession.page.screenshot({ path: `${OUT}/client-dashboard-1440.png` });
  console.log('client email          ->', clientUrl.replace(ORIGIN, ''), '| heading:', clientHeading);
  await clientSession.context.close();

  // A signed-out visitor who reaches the console address gets a signpost, not a second form.
  const doorSession = await openPage();
  await doorSession.page.goto(`${ORIGIN}/?cloud=1#/firm`, { waitUntil: 'domcontentloaded' });
  await doorSession.page.waitForSelector('#cloud-gate-title', { timeout: 30000 });
  const gateTitle = (await doorSession.page.locator('#cloud-gate-title').innerText()).trim();
  const gateCopy = (await doorSession.page.locator('#cloud-gate-description').innerText()).trim();
  await doorSession.page.screenshot({ path: `${OUT}/firm-gate-1440.png` });
  await doorSession.page.evaluate(() =>
    document.querySelectorAll('div.fixed.inset-0').forEach((el) => el.remove()),
  );
  await sleep(500);
  const doorInputs = await doorSession.page.$$eval('input', (els) => els.map((el) => el.id).join(','));
  const doorText = (await doorSession.page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ');
  await doorSession.page.screenshot({ path: `${OUT}/firm-door-1440.png` });
  console.log('signed-out #/firm     -> gate:', gateTitle, '|', gateCopy.slice(0, 70));
  console.log('door card inputs      ->', doorInputs || '(none)');
  console.log('door card text        ->', doorText.slice(0, 140));
  await doorSession.context.close();

  // The public menu, from the bundle this release ships.
  for (const width of [1440, 1024, 390]) {
    const site = await browser.newContext({ viewport: { width, height: 900 } });
    const sitePage = await site.newPage();
    await sitePage.goto(`${ORIGIN}/`, { waitUntil: 'networkidle' });
    await sitePage.waitForSelector('header', { timeout: 30000 });
    await sitePage.screenshot({ path: `${OUT}/header-${width}.png`, clip: { x: 0, y: 0, width, height: 260 } });
    const headerLinks = await sitePage.locator('header a').evaluateAll((els) =>
      els
        .filter((a) => /login/i.test(a.textContent ?? ''))
        .map((a) => `${(a.textContent ?? '').trim()} -> ${a.getAttribute('href')}`),
    );
    if (width === 1440) console.log('header login links      ->', headerLinks.join(' | '));
    await sitePage.goto(`${ORIGIN}/portals`, { waitUntil: 'networkidle' });
    await sitePage.waitForSelector('#portals', { timeout: 30000 });
    await sitePage.locator('#portals').screenshot({ path: `${OUT}/portals-${width}.png` });
    await sitePage.goto(`${ORIGIN}/`, { waitUntil: 'networkidle' });
    await sitePage.waitForSelector('footer', { timeout: 30000 });
    await sitePage.locator('footer').screenshot({ path: `${OUT}/footer-${width}.png` });
    await site.close();
  }

  await browser.close();

  const ok =
    staleFirmDoor.length === 0 &&
    caConsoleUrl.includes('#/firm/overview') &&
    reloadUrl.includes('#/firm/overview') &&
    clickUrl.includes('#/firm/overview') &&
    actAsUrl.includes('#/erp/dashboard') &&
    /Proof & Associates/.test(caConsoleHeading) &&
    clientUrl.includes('#/erp/dashboard') &&
    gateCopy.includes('email on your firm record') &&
    !doorInputs.includes('firm-login-id') &&
    !doorInputs.includes('firm-password') &&
    /CA firm console/.test(doorText);
  console.log('chunks still naming #/firm/login:', staleFirmDoor.join(', ') || '(none)');
  console.log(ok ? 'PROOF PASS' : 'PROOF FAIL');
  process.exitCode = ok ? 0 : 1;
} finally {
  server.kill('SIGTERM');
}
