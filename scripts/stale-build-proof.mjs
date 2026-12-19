// A tab left open across a release must not keep making sign-in decisions on its old
// bundle. `/api/version` names the entry bundle the server serves now; a tab running a
// different one reloads onto it — at mount, when it becomes visible, on focus, on a
// hash change, and on a 60 s tick — after saving its workspace, and never while a field
// is focused or an app dialog is open. The sign-in screen and the cloud gate are the
// exception: there the reload is allowed even mid-typing, because a stale bundle is
// exactly what would pick the wrong destination after sign-in.
// Runs against a production-shaped local server serving dist/.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { chromium } from 'playwright';

const PORT = 3398;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ROOT = process.cwd();
const DB = `${ROOT}/data/proof-stale-build.db`;
const OUT = `${ROOT}/previews/2026-12-19-stale-build`;
const NEXT_BUILD = 'index-NextRelease01.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const entry = /\/assets\/(index-[A-Za-z0-9_-]+\.js)/.exec(readFileSync(`${ROOT}/dist/index.html`, 'utf8'));
if (!entry) throw new Error('dist/index.html does not name an entry bundle');
const CURRENT_BUILD = entry[1];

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

async function waitForServer() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`${ORIGIN}/healthz`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await sleep(150);
  }
  throw new Error('local server did not start');
}

/** A version route the test can flip between the current build and a pretend release. */
async function controllableVersion(page) {
  const state = { announcing: false, hits: 0 };
  await page.route('**/api/version', async (route) => {
    state.hits += 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json; charset=utf-8',
      headers: { 'cache-control': 'no-store' },
      body: JSON.stringify({ build: state.announcing ? NEXT_BUILD : CURRENT_BUILD }),
    });
  });
  return state;
}

const pulse = (page) =>
  page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });

function countNavigations(page) {
  const counter = { count: 0 };
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) counter.count += 1;
  });
  return counter;
}

const markerAlive = (page, name = '__staleMarker') =>
  page.evaluate((key) => window[key] === 1, name);

try {
  await waitForServer();

  // The server itself: names the built entry, forbids caching, is read-only.
  const versionRes = await fetch(`${ORIGIN}/api/version`);
  const versionBody = await versionRes.json();
  check(
    'GET /api/version names the built entry without caching',
    versionRes.status === 200 &&
      versionRes.headers.get('cache-control') === 'no-store' &&
      versionBody.build === CURRENT_BUILD,
    JSON.stringify(versionBody),
  );
  const postRes = await fetch(`${ORIGIN}/api/version`, { method: 'POST' });
  check('POST /api/version is refused', postRes.status === 405 && postRes.headers.get('allow') === 'GET, HEAD', `status ${postRes.status}, allow ${postRes.headers.get('allow')}`);

  const browser = await chromium.launch();
  const openPage = async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    return { context, page: await context.newPage() };
  };

  // 1. Real server, same build: the tab asks, sees it is current, and stays put.
  {
    const { page, context } = await openPage();
    const versions = [];
    page.on('request', (req) => {
      if (req.url().endsWith('/api/version')) versions.push(req.url());
    });
    await page.goto(`${ORIGIN}/?cloud=1#/erp/login`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#cloud-login-email', { timeout: 30000 });
    await sleep(600);
    const running = await page.evaluate(
      () =>
        Array.from(document.querySelectorAll('script[type="module"][src]'))
          .map((s) => s.src)
          .find((src) => /\/assets\/index-[A-Za-z0-9_-]+\.js/.test(src)) ?? '',
    );
    check('the running script tag is the entry the server names', running.includes(CURRENT_BUILD), running);
    await page.evaluate(() => {
      window.__staleMarker = 1;
    });
    await sleep(1500);
    check('a current tab checks the version and does not reload', (await markerAlive(page)) && versions.length >= 1, `${versions.length} version request(s)`);
    await page.screenshot({ path: `${OUT}/01-current-tab-stays-1440.png` });
    await context.close();
  }

  // 2. Sign-in screen, a newer release appears mid-typing: the tab reloads before the
  //    stale bundle can sign anyone in, and does not loop on the same announcement.
  {
    const { page, context } = await openPage();
    const nav = countNavigations(page);
    const version = await controllableVersion(page);
    await page.goto(`${ORIGIN}/?cloud=1#/erp/login`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#cloud-login-email', { timeout: 30000 });
    await page.evaluate(() => {
      window.__staleMarker = 1;
    });
    await sleep(1200);
    check('no reload while the announced build is still the running one', (await markerAlive(page)) && nav.count === 1 && version.hits >= 1, `nav ${nav.count}, hits ${version.hits}`);

    version.announcing = true;
    await page.fill('#cloud-login-email', 'cafirm@cloudbills.in');
    const focusedInInput = await page.evaluate(() => document.activeElement?.id === 'cloud-login-email');
    const reloaded = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10000 }).then(() => true, () => false);
    await pulse(page);
    const didReload = await reloaded;
    await page.waitForSelector('#cloud-login-email', { timeout: 10000 }).catch(() => {});
    check('a stale sign-in screen reloads even with the email field focused', focusedInInput && didReload && !(await markerAlive(page)), `focused ${focusedInInput}, reloaded ${didReload}, nav ${nav.count}`);
    await page.screenshot({ path: `${OUT}/02-signin-reloaded-1440.png` });

    await page.evaluate(() => {
      window.__staleMarker2 = 1;
    });
    await sleep(1800);
    await pulse(page);
    await sleep(1200);
    check('it does not reload again for the same announcement', (await markerAlive(page, '__staleMarker2')) && nav.count === 2, `nav ${nav.count}, hits ${version.hits}`);
    await context.close();
  }

  // 3. Away from sign-in, an edit in progress holds the reload until the field is let go.
  {
    const { page, context } = await openPage();
    const nav = countNavigations(page);
    const version = await controllableVersion(page);
    await page.goto(`${ORIGIN}/?cloud=1#/`, { waitUntil: 'domcontentloaded' });
    await sleep(900);
    await page.evaluate(() => {
      window.__staleMarker = 1;
      const input = document.createElement('input');
      input.id = 'proof-edit';
      document.body.appendChild(input);
      input.focus();
    });
    version.announcing = true;
    const hitsBefore = version.hits;
    await pulse(page);
    await sleep(1000);
    check('a focused field holds the reload back', (await markerAlive(page)) && nav.count === 1 && version.hits > hitsBefore, `nav ${nav.count}, hits ${version.hits}`);
    await page.screenshot({ path: `${OUT}/03-editing-holds-reload-1440.png` });

    const reloaded = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10000 }).then(() => true, () => false);
    await page.evaluate(() => document.activeElement?.blur());
    await pulse(page);
    const didReload = await reloaded;
    check('once the field loses focus the same announcement reloads the tab', didReload && !(await markerAlive(page)), `reloaded ${didReload}, nav ${nav.count}`);
    await context.close();
  }

  // 4. An open app dialog (aria-modal, not the cloud gate) holds the reload until closed.
  {
    const { page, context } = await openPage();
    const nav = countNavigations(page);
    const version = await controllableVersion(page);
    await page.goto(`${ORIGIN}/?cloud=1#/`, { waitUntil: 'domcontentloaded' });
    await sleep(900);
    await page.evaluate(() => {
      window.__staleMarker = 1;
      const dialog = document.createElement('div');
      dialog.id = 'proof-dialog';
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.textContent = 'Confirm delete';
      document.body.appendChild(dialog);
    });
    version.announcing = true;
    const hitsBefore = version.hits;
    await pulse(page);
    await sleep(1000);
    check('an open app dialog holds the reload back', (await markerAlive(page)) && nav.count === 1 && version.hits > hitsBefore, `nav ${nav.count}, hits ${version.hits}`);

    const reloaded = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10000 }).then(() => true, () => false);
    await page.evaluate(() => document.getElementById('proof-dialog')?.remove());
    await pulse(page);
    const didReload = await reloaded;
    check('closing the dialog lets the reload through', didReload && !(await markerAlive(page)), `reloaded ${didReload}, nav ${nav.count}`);
    await context.close();
  }

  // 5. The cloud gate on #/firm is a sign-in surface: it reloads even with its modal open
  //    and the account field focused.
  {
    const { page, context } = await openPage();
    const nav = countNavigations(page);
    const version = await controllableVersion(page);
    await page.goto(`${ORIGIN}/?cloud=1#/firm`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-cloud-gate]', { timeout: 30000 });
    await page.waitForSelector('#cloud-account', { timeout: 10000 });
    await page.evaluate(() => {
      window.__staleMarker = 1;
    });
    await sleep(700);
    check('the gate is open and nothing has reloaded yet', (await markerAlive(page)) && nav.count === 1, `nav ${nav.count}`);

    version.announcing = true;
    await page.fill('#cloud-account', 'cafirm@cloudbills.in');
    const focused = await page.evaluate(() => document.activeElement?.id === 'cloud-account');
    const reloaded = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10000 }).then(() => true, () => false);
    await pulse(page);
    const didReload = await reloaded;
    await page.waitForSelector('[data-cloud-gate]', { timeout: 10000 }).catch(() => {});
    check('the cloud gate reloads despite its modal and focused field', focused && didReload && !(await markerAlive(page)), `focused ${focused}, reloaded ${didReload}, nav ${nav.count}`);
    await page.screenshot({ path: `${OUT}/04-gate-reloaded-1440.png` });

    await page.evaluate(() => {
      window.__staleMarker2 = 1;
    });
    await sleep(1800);
    await pulse(page);
    await sleep(1200);
    check('and it settles after one reload', (await markerAlive(page, '__staleMarker2')) && nav.count === 2, `nav ${nav.count}`);
    await context.close();
  }

  await browser.close();
} finally {
  server.kill();
  await sleep(300);
  rmSync(DB, { force: true });
  rmSync(`${DB}-wal`, { force: true });
  rmSync(`${DB}-shm`, { force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
