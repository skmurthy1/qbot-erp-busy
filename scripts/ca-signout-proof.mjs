// Signing out of the CA firm console ends the cloud account session too: the console door stays
// unsigned, a reload stays signed out, the door's sign-in link lands on the sign-in form (not back
// in the console), and signing in again reopens the console. Production-shaped local server.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';

const PORT = 3398;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ROOT = process.cwd();
const DB = `${ROOT}/data/proof-ca-signout.db`;
const OUT = `${ROOT}/previews/2026-12-20-ca-signout`;
const CA_EMAIL = 'casignout@local.test';
const PASSWORD = 'KiranTextiles@26';
const FIRM_LOGIN_ID = 'PROOF-CA2';
const FIRM_PASSWORD = 'ProofCafirm@26';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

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
const FIRM_SALT = 'cafe1234';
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

function setDoc(email, mutate) {
  const db = new DatabaseSync(DB);
  const row = db
    .prepare('select w.user_id, w.doc from workspaces w join users u on u.id = w.user_id where u.username = ?')
    .get(email);
  if (!row) throw new Error(`no workspace for ${email}`);
  const doc = JSON.parse(row.doc);
  mutate(doc);
  db.prepare('update workspaces set doc = ? where user_id = ?').run(JSON.stringify(doc), row.user_id);
  db.close();
}

function storedDoc(email) {
  const db = new DatabaseSync(DB);
  const row = db
    .prepare('select w.doc from workspaces w join users u on u.id = w.user_id where u.username = ?')
    .get(email);
  db.close();
  return row ? JSON.parse(row.doc) : null;
}

const meStatus = (page) =>
  page.evaluate(async () => {
    const r = await fetch('/api/me', { credentials: 'include' });
    return r.status;
  });
const gateTitle = async (page) =>
  (await page.locator('#cloud-gate-title').innerText().catch(() => '')).trim();
const consoleVisible = async (page) =>
  (await page.getByRole('button', { name: 'Sign out', exact: true }).count()) > 0;

try {
  for (let i = 0; i < 40 && !existsSync(DB); i += 1) await sleep(250);
  await sleep(1000);

  const browser = await chromium.launch();

  // Sign up the practice account, let its first save settle, then plant the firm record whose
  // email is this account's sign-in identity.
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/?cloud=1#/erp/signup`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#signup-email', { timeout: 30000 });
    await page.fill('#signup-business', 'Signout Proof Practice');
    await page.fill('#signup-owner', 'Proof Owner');
    await page.fill('#signup-mobile', '9886655443');
    await page.fill('#signup-email', CA_EMAIL);
    await page.fill('#signup-password', PASSWORD);
    await page.getByRole('button', { name: /create|start/i }).first().click();
    await page.waitForURL(/#\/erp\/dashboard/, { timeout: 40000 });
    await sleep(4000);
    await context.close();
  }
  setDoc(CA_EMAIL, (doc) => {
    doc.caFirms = [
      {
        id: 'cf-proof2',
        name: 'Signout & Associates',
        ownerName: 'CA Proof',
        mobile: '9886600000',
        email: CA_EMAIL,
        loginId: FIRM_LOGIN_ID,
        passwordDigest: FIRM_DIGEST,
        active: true,
        createdAt: '2026-12-20',
        maxClients: 50,
      },
    ];
  });

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/?cloud=1#/erp/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#cloud-login-email', { timeout: 30000 });
  await page.fill('#cloud-login-email', CA_EMAIL);
  await page.fill('#cloud-login-password', PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL(/#\/firm\/overview/, { timeout: 40000 });
  await sleep(2000);

  const header = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  check(
    'firm email at the one form opens the CA console',
    /#\/firm\/overview/.test(page.url()) && header.includes('Signout & Associates') && (await consoleVisible(page)),
    page.url().replace(ORIGIN, ''),
  );
  check('cloud session is live before sign-out', (await meStatus(page)) === 200);
  await page.screenshot({ path: `${OUT}/01-console-1440.png` });

  // Sign out.
  await page.getByRole('button', { name: 'Sign out', exact: true }).first().click();
  await page.waitForSelector('#cloud-gate-title', { timeout: 10000 });
  await sleep(800);
  check(
    'Sign out leaves the console and shows the signed-out gate',
    (await gateTitle(page)) === 'Sign in to your CA console' && !(await consoleVisible(page)),
    await gateTitle(page),
  );
  check('cloud session is ended (GET /api/me is 401)', (await meStatus(page)) === 401);
  const storedAfter = storedDoc(CA_EMAIL);
  check(
    'stored workspace carries no console or day-book session',
    storedAfter?.caFirmSession === null && storedAfter?.erpSession === null,
    `caFirmSession=${JSON.stringify(storedAfter?.caFirmSession ?? null)} erpSession=${JSON.stringify(storedAfter?.erpSession ?? null)}`,
  );
  await page.screenshot({ path: `${OUT}/02-signed-out-1440.png` });

  // It must stay signed out: no auto sign-in on its own.
  await sleep(7000);
  check(
    'stays signed out after waiting (no auto sign-in)',
    (await gateTitle(page)) === 'Sign in to your CA console' &&
      !(await consoleVisible(page)) &&
      (await meStatus(page)) === 401,
    `me=${await meStatus(page)}`,
  );

  // A reload must stay signed out too.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#cloud-gate-title', { timeout: 15000 });
  await sleep(1500);
  check(
    'reload stays signed out (no auto sign-in)',
    (await gateTitle(page)) === 'Sign in to your CA console' &&
      !(await consoleVisible(page)) &&
      (await meStatus(page)) === 401 &&
      !/#\/erp\/dashboard/.test(page.url()),
    `${page.url().replace(ORIGIN, '')} me=${await meStatus(page)}`,
  );
  await page.screenshot({ path: `${OUT}/03-after-reload-1440.png` });

  // Dismiss the gate; the door's sign-in link must lead to the sign-in form, not the console.
  await page.mouse.click(5, 5);
  await sleep(600);
  const doorButton = page.getByRole('button', { name: 'Sign in to open the console', exact: true });
  check('signed-out door offers its sign-in link', (await doorButton.count()) > 0);
  await doorButton.click();
  await sleep(2500);
  check(
    'door sign-in link opens the sign-in form instead of auto-signing in',
    /#\/erp\/login/.test(page.url()) &&
      (await page.locator('#cloud-login-email').count()) > 0 &&
      !(await consoleVisible(page)),
    page.url().replace(ORIGIN, ''),
  );
  await page.screenshot({ path: `${OUT}/04-sign-in-form-1440.png` });

  // And signing in again reopens the console.
  await page.fill('#cloud-login-email', CA_EMAIL);
  await page.fill('#cloud-login-password', PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL(/#\/firm\/overview/, { timeout: 40000 });
  await sleep(1500);
  check(
    'signing in again reopens the console',
    (await consoleVisible(page)) && (await meStatus(page)) === 200,
    page.url().replace(ORIGIN, ''),
  );
  await page.screenshot({ path: `${OUT}/05-signed-back-in-1440.png` });

  await context.close();
  await browser.close();
} finally {
  server.kill('SIGTERM');
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed · shots in ${OUT.replace(`${ROOT}/`, '')}`);
if (failed.length) process.exitCode = 1;
