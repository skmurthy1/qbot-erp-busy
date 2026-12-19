// Renders the Google Drive backup on both surfaces — the CA console tab and a client's own
// Data & backup screen — against a production-shaped local server, and proves a round really writes
// files. Google is answered locally (the gsi script and the Drive endpoints are stubbed), so the run
// exercises the shipped browser code without needing a live OAuth client: the tag that gets injected,
// the token client that gets built, the resumable session Google hands back, and the JSON that lands
// in the PUT. The CSP the server sends is real, so a blocked script or a refused connect would show up
// as a console violation and fail the run.
//
// Usage: node scripts/drive-backup-proof.mjs
//   expects dist/ (no client id) and dist-drive-proof/ (a dummy one) from vite build.
//   .env.production carries the real VITE_GOOGLE_CLIENT_ID now, so move it aside for the
//   plain build and pass the dummy id in the environment for the wired one:
//     mv .env.production .tmp/ && npx vite build
//     VITE_GOOGLE_CLIENT_ID=proof-dummy.apps.googleusercontent.com npx vite build --outDir dist-drive-proof
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const OUT = `${ROOT}/previews/2026-12-19-drive-backup`;
const PLAIN = { port: 3411, dist: `${ROOT}/dist`, db: `${ROOT}/data/proof-drive-plain.db` };
const WIRED = { port: 3412, dist: `${ROOT}/dist-drive-proof`, db: `${ROOT}/data/proof-drive-wired.db` };
const PASSWORD = 'DriveProof@26';
const CA_EMAIL = 'drivec@local.test';
const CLIENT_EMAIL = 'driveclient@local.test';
const FIRM_ID = 'cf-drive';

const checks = [];
const ok = (label, pass, detail = '') => {
  checks.push({ label, pass, detail });
  console.log(`${pass ? 'ok  ' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const base = (port) => `http://127.0.0.1:${port}`;
const bodyText = (page) => page.locator('body').innerText();
// The card's small-caps lines come back uppercased from innerText, so wording is matched case-insensitively.
const mentions = (text, needle) => String(text).toLowerCase().includes(String(needle).toLowerCase());

async function hasText(page, needle, timeout = 15000) {
  const started = Date.now();
  for (;;) {
    const text = await bodyText(page).catch(() => '');
    if (mentions(text, needle)) return true;
    if (Date.now() - started > timeout) return false;
    await sleep(250);
  }
}

/**
 * Google's token client, answered locally.
 *
 * A silent request only succeeds when this browser has already consented, which is what Google does for a
 * machine that granted the scope before — so a first visit shows the honest "not connected" state, and a
 * reload lands straight on "connected" with no click at all. The consent note is in localStorage rather
 * than a variable so it survives that reload.
 */
const GIS_STUB = `(function () {
  var KEY = '__proof.gis.consented';
  var g = window.__gis = { clients: 0, prompts: [], revokes: 0, issued: 0, consented: localStorage.getItem(KEY) === '1' };
  window.google = { accounts: { oauth2: {
    initTokenClient: function (cfg) {
      g.clients += 1;
      return { requestAccessToken: function (opts) {
        var prompt = (opts && opts.prompt) || '';
        g.prompts.push(prompt);
        setTimeout(function () {
          if (!prompt) {
            cfg.callback(g.consented
              ? { access_token: 'ya29.proof-' + (++g.issued), expires_in: '3599' }
              : { type: 'popup_failed', error: 'popup_failed' });
            return;
          }
          g.consented = true;
          localStorage.setItem(KEY, '1');
          cfg.callback({ access_token: 'ya29.proof-' + (++g.issued), expires_in: '3599' });
        }, 30);
      } };
    },
    revoke: function () { g.revokes += 1; },
  } } };
})();`;

/** Drive v3, answered locally: folder search, file search, resumable sessions, and the uploaded bytes. */
function driveStub(origin) {
  const store = { folderId: null, files: new Map(), sessions: new Map(), writes: [], auth: [] };
  const cors = { 'access-control-allow-origin': origin };
  const json = (route, body, extra = {}) =>
    route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(body), ...extra });

  const handler = async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    store.auth.push(req.headers().authorization ?? '');

    if (method === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: {
          ...cors,
          'access-control-allow-headers': 'authorization,content-type,x-upload-content-type,x-upload-content-length',
          'access-control-allow-methods': 'GET,POST,PATCH,PUT,OPTIONS',
          'access-control-max-age': '600',
        },
      });
    }
    if (method === 'GET' && url.pathname === '/drive/v3/files') {
      const q = decodeURIComponent(url.searchParams.get('q') ?? '');
      if (q.includes('mimeType')) return json(route, { files: store.folderId ? [{ id: store.folderId }] : [] });
      const name = (q.match(/name = '([^']+)'/) ?? [])[1];
      const hit = name ? store.files.get(name) : undefined;
      return json(route, { files: hit ? [{ id: hit.id }] : [] });
    }
    if (method === 'POST' && url.pathname === '/drive/v3/files') {
      store.folderId = 'proof-folder-1';
      return json(route, { id: store.folderId, name: 'CloudBills backups' });
    }
    if ((method === 'POST' || method === 'PATCH') && url.pathname.startsWith('/upload/drive/v3/files')) {
      // The session URI travels in Location, exactly as Google's own browser sample reads it.
      let id = url.pathname.split('/').pop();
      let name;
      if (method === 'PATCH') {
        name = [...store.files.values()].find((file) => file.id === id)?.name;
      } else {
        id = `proof-file-${store.files.size + 1}`;
        name = JSON.parse(req.postData() ?? '{}').name;
      }
      const session = `${url.origin}${url.pathname}/${id}?uploadType=resumable&session=${store.sessions.size + 1}`;
      store.sessions.set(session, { id, name });
      return route.fulfill({
        status: 200,
        // Location is not a CORS-safelisted header; Google exposes it, and the app reads it like their
        // own browser sample does. Without this the session URI is invisible to page code.
        headers: { ...cors, location: session, 'access-control-expose-headers': 'location' },
        body: '',
      });
    }
    if (method === 'PUT') {
      const meta = store.sessions.get(url.href);
      const text = req.postData() ?? '';
      let parsed = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      if (meta) {
        store.files.set(meta.name, { id: meta.id, bytes: text.length });
        store.writes.push({ name: meta.name, bytes: text.length, keys: parsed ? Object.keys(parsed) : null, parsed });
      }
      return json(route, { id: meta?.id ?? 'unknown', name: meta?.name });
    }
    return route.fulfill({ status: 501, contentType: 'application/json', headers: cors, body: '{"error":{"message":"stub"}}' });
  };
  return { store, handler };
}

function startServer({ port, dist, db }) {
  for (const suffix of ['', '-wal', '-shm']) rmSync(db + suffix, { force: true, maxRetries: 20, retryDelay: 300 });
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DB_PATH: db,
      PUBLIC_DIR: dist,
      APP_ORIGINS: base(port),
      DEMO_MODE: '0',
      TRUST_PROXY: '0',
    },
    stdio: 'ignore',
  });
  return proc;
}

async function waitForServer(port) {
  for (let i = 0; i < 80; i += 1) {
    const res = await fetch(`${base(port)}/healthz`).catch(() => null);
    if (res?.ok) return;
    await sleep(250);
  }
  throw new Error(`server on ${port} never became healthy`);
}

async function signup(context, email, business) {
  const page = await context.newPage();
  await page.goto(`${base(context.__port)}/?cloud=1#/erp/signup`, { waitUntil: 'domcontentloaded' });
  const shown = await page.waitForSelector('#signup-email', { timeout: 30000 }).then(() => true, () => false);
  if (!shown) {
    const text = await bodyText(page).catch(() => '');
    throw new Error(`signup form never appeared for ${email} on ${page.url()}: ${text.replace(/\s+/g, ' ').slice(0, 400)}`);
  }
  await page.fill('#signup-business', business);
  await page.fill('#signup-owner', 'Drive Proof');
  await page.fill('#signup-mobile', '9886655123');
  await page.fill('#signup-email', email);
  await page.fill('#signup-password', PASSWORD);
  await page.getByRole('button', { name: /create|start/i }).first().click();
  await page.waitForURL(/#\/erp\/dashboard/, { timeout: 40000 });
  await sleep(2500);
  await page.close();
}

async function signIn(page, email) {
  const port = page.context().__port;
  await page.goto(`${base(port)}/?cloud=1#/erp/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#cloud-login-email', { timeout: 30000 });
  await page.fill('#cloud-login-email', email);
  await page.fill('#cloud-login-password', PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await sleep(5000);
  return page.url();
}

function setDoc(dbPath, email, mutate) {
  const db = new DatabaseSync(dbPath);
  const row = db
    .prepare('select w.user_id, w.doc from workspaces w join users u on u.id = w.user_id where u.username = ?')
    .get(email);
  if (!row) throw new Error(`no workspace for ${email}`);
  const doc = JSON.parse(row.doc);
  mutate(doc);
  db.prepare('update workspaces set doc = ? where user_id = ?').run(JSON.stringify(doc), row.user_id);
  db.close();
}

/** Three client firms on the practice, two of them with books on this machine and one deliberately not. */
function plantCaDoc(dbPath) {
  setDoc(dbPath, CA_EMAIL, (doc) => {
    const own = doc.clients[0];
    own.caFirmId = FIRM_ID;
    own.businessName = 'Gamma Printers';
    const seeded = doc.erpData[own.id];
    if (!seeded) throw new Error(`signup left no books for ${own.id}; keys ${Object.keys(doc.erpData ?? {})}`);
    const twin = (id, name) => ({ ...structuredClone(own), id, businessName: name, loginId: `DRIVE-${id}` });
    doc.clients = [own, twin('cl-alpha', 'Alpha Motors'), twin('cl-beta', 'Beta Foods')];
    doc.erpData = {
      [own.id]: structuredClone(seeded),
      'cl-alpha': structuredClone(seeded),
    };
    doc.caFirms = [
      {
        id: FIRM_ID,
        name: 'Vidya & Associates',
        ownerName: 'CA Vidya',
        mobile: '9886600000',
        email: CA_EMAIL,
        loginId: 'DRIVE-CA',
        passwordDigest: 'nx1$0$proof$0000000000000000',
        active: true,
        createdAt: '2026-12-19',
        maxClients: 50,
      },
    ];
    doc.erpSession = null;
  });
}

async function openContext(browser, port, viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ viewport });
  context.__port = port;
  return context;
}

/** Two accounts on one server: a practice with three client firms, and one ordinary company. */
async function seedAccounts(browser, port, dbPath) {
  // Each signup needs its own context: an authenticated browser is bounced from the signup door back to
  // the books, which is the routing the release notes describe.
  for (const [email, business] of [
    [CA_EMAIL, 'CA Drive Practice'],
    [CLIENT_EMAIL, 'Drive Client Traders'],
  ]) {
    const context = await openContext(browser, port);
    await signup(context, email, business);
    await context.close();
  }
  await sleep(1500);
  plantCaDoc(dbPath);
  setDoc(dbPath, CLIENT_EMAIL, (doc) => {
    doc.erpSession = { clientId: doc.clients[0].id, impersonatedByAdmin: false };
  });
}

async function shoot(page, name) {
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
}

/** Captures the same screen at the widths the owner checks, without re-running the flow. */
async function shootWidths(page, prefix, widths) {
  const current = page.viewportSize();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await sleep(600);
    await shoot(page, `${prefix}-${width}`);
  }
  if (current) await page.setViewportSize(current);
}

/** Anything the page's own policy refuses is the only console noise this feature can cause. */
function collect(page) {
  const blocked = [];
  const other = [];
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    (/refused to|content security policy|blocked by/i.test(text) ? blocked : other).push(text);
  });
  page.on('pageerror', (error) => other.push(String(error)));
  return { blocked, other };
}

async function googleContext(browser, port, drive) {
  const context = await openContext(browser, port);
  await context.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: GIS_STUB }),
  );
  await context.route('https://www.googleapis.com/**', drive.handler);
  return context;
}

const servers = [];
let browser;
try {
  mkdirSync(OUT, { recursive: true });
  mkdirSync(`${ROOT}/data`, { recursive: true });
  for (const cfg of [PLAIN, WIRED]) servers.push({ cfg, proc: startServer(cfg) });
  await Promise.all([waitForServer(PLAIN.port), waitForServer(WIRED.port)]);
  browser = await chromium.launch();

  // ---- A. an installation with no Google client id says so, on both surfaces, and loads nothing ----
  await seedAccounts(browser, PLAIN.port, PLAIN.db);
  {
    const apex = base(PLAIN.port);
    const context = await openContext(browser, PLAIN.port);
    const ca = await context.newPage();
    const noise = collect(ca);
    const landing = await signIn(ca, CA_EMAIL);
    ok('A · CA sign-in opens the console', /#\/firm\//.test(landing), landing.replace(apex, ''));
    await ca.goto(`${apex}/?cloud=1&a=1#/firm/backup`, { waitUntil: 'domcontentloaded' });
    await sleep(3000);
    const firmCopy = await bodyText(ca);
    ok('A · CA backup tab renders the Drive card', mentions(firmCopy, 'Back up every client firm to Google Drive'));
    ok('A · CA card admits Drive is not switched on', mentions(firmCopy, 'not switched on for this installation'));
    ok('A · CA card offers no fake Connect button', !mentions(firmCopy, 'Connect Google Drive'));
    ok('A · no Google script is fetched without a client id', (await ca.locator('script[src*="accounts.google.com"]').count()) === 0);
    await shoot(ca, 'a-ca-console-not-configured-1440');
    await context.close();

    const clientContext = await openContext(browser, PLAIN.port);
    const client = await clientContext.newPage();
    await signIn(client, CLIENT_EMAIL);
    await client.goto(`${apex}/?cloud=1&c=1#/erp/backup`, { waitUntil: 'domcontentloaded' });
    await sleep(3000);
    const clientCopy = await bodyText(client);
    ok('A · client screen renders the Drive card', mentions(clientCopy, 'Google Drive backup'));
    ok('A · client screen admits Drive is not switched on', mentions(clientCopy, 'not switched on for this installation'));
    ok('A · client screen asks for nothing', !mentions(clientCopy, 'Connect Google Drive'));
    await shoot(client, 'a-client-screen-not-configured-1440');
    await clientContext.close();
    console.log(`     (A: ${noise.other.length} unrelated console messages)`);
  }

  // ---- B. a client login: connect once, turn the schedule on, watch the file leave the browser ----
  const wired = base(WIRED.port);
  await seedAccounts(browser, WIRED.port, WIRED.db);
  {
    const drive = driveStub(wired);
    const context = await googleContext(browser, WIRED.port, drive);

    const page = await context.newPage();
    const noise = collect(page);
    await signIn(page, CLIENT_EMAIL);
    const loaded = await page.goto(`${wired}/?cloud=1&c=1#/erp/backup`, { waitUntil: 'domcontentloaded' });
    await sleep(3000);
    const csp = loaded.headers()['content-security-policy'] ?? '';
    ok('B · the served policy allows Google sign-in and Drive', csp.includes('https://accounts.google.com') && csp.includes('https://www.googleapis.com'), csp.slice(0, 60));

    const doc = await page.evaluate(() => ({
      tags: document.querySelectorAll('script[src*="accounts.google.com/gsi/client"]').length,
      gis: window.__gis ?? null,
    }));
    ok('B · the screen loads Google\'s library exactly once', doc.tags === 1 && doc.gis?.clients === 1, `tags ${doc.tags}, clients ${doc.gis?.clients}`);
    ok('B · a fresh machine is asked silently first', JSON.stringify(doc.gis?.prompts) === '[""]', JSON.stringify(doc.gis?.prompts));
    const beforeConnect = await bodyText(page);
    ok('B · the card reads "not connected"', mentions(beforeConnect, 'Not connected to Google Drive'));
    ok('B · the schedule switch is locked until Google is connected', await page.getByRole('switch').first().isDisabled());
    await shoot(page, 'b-client-before-connect-1440');

    await page.getByRole('button', { name: /Connect Google Drive/ }).click();
    ok('B · the connect click reaches "connected"', await hasText(page, 'Connected to Google Drive'));
    const consent = await page.evaluate(() => window.__gis.prompts);
    ok('B · the click asks Google with a real prompt', consent.includes('consent'), JSON.stringify(consent));
    ok('B · the switch unlocks once the permission is live', !(await page.getByRole('switch').first().isDisabled()));

    await page.getByRole('switch').first().click();
    const summary = () => bodyText(page).then((t) => t.match(/(nothing due[^\n]*|\d+ of \d+ firms? copied[^\n]*)/i)?.[0] ?? 'no round line');
    ok('B · a round writes one file for this firm', await hasText(page, '1 of 1 firms copied'), await summary());
    await hasText(page, 'Copied');
    const write = drive.store.writes[0];
    ok('B · Drive saw a Drive token, never a server secret', drive.store.auth.length > 0 && drive.store.auth.every((a) => a.startsWith('Bearer ya29.proof-')), `${drive.store.auth.length} calls, first ${drive.store.auth[0] ?? 'none'}`);
    ok('B · the folder is the one the screen names', drive.store.folderId === 'proof-folder-1');
    ok('B · the file is named after the firm, its id and the day', /^nexora-drive-client-traders-.*-backup-\d{4}-\d{2}-\d{2}\.json$/.test(write?.name ?? ''), write?.name);
    ok('B · the uploaded bytes are a real workspace backup', Boolean(write?.keys) && JSON.stringify(write.parsed).includes('Drive Client Traders'), `${write?.bytes} bytes, keys ${(write?.keys ?? []).join(',')}`);
    await shoot(page, 'b-client-connected-1440');
    await shootWidths(page, 'b-client-connected', [1280, 1024, 390]);

    await page.getByRole('button', { name: /Back up now/ }).click();
    await sleep(2500);
    ok('B · a second press adds no duplicate copy', drive.store.writes.length === 1, `${drive.store.writes.length} writes`);
    ok('B · the card says nothing was due', mentions(await bodyText(page), 'Nothing due'), await summary());

    // The automatic path: a reload with no click at all, on a browser that already consented.
    await page.goto(`${wired}/?cloud=1&r=1#/erp/backup`, { waitUntil: 'domcontentloaded' });
    await sleep(4000);
    const reloaded = await bodyText(page);
    ok('B · a reload reconnects by itself', mentions(reloaded, 'Connected to Google Drive'));
    ok('B · the schedule survives the reload', mentions(reloaded, 'Automatic copies while this window is open'));
    ok('B · the reload did not copy twice', drive.store.writes.length === 1, `${drive.store.writes.length} writes`);
    ok('B · today\'s copy is still listed', mentions(reloaded, 'Copied'));
    await shoot(page, 'b-client-auto-after-reload-1440');
    ok('B · the policy blocked nothing on the client screen', noise.blocked.length === 0, noise.blocked.slice(0, 2).join(' | '));
    console.log(`     (B: ${noise.other.length} unrelated console messages)`);
    await context.close();
  }

  // ---- C. the CA console: one permission covers the practice, and a firm with no books stays out ----
  {
    const drive = driveStub(wired);
    const context = await googleContext(browser, WIRED.port, drive);
    const page = await context.newPage();
    const noise = collect(page);
    await signIn(page, CA_EMAIL);
    await sleep(1500);

    const nav = await bodyText(page);
    ok('C · the console nav lists the new entry', mentions(nav, 'Data & backup'));
    await page.getByRole('button', { name: /^Data & backup$/ }).or(page.getByRole('link', { name: /^Data & backup$/ })).first().click();
    await sleep(2500);
    const heading = await bodyText(page);
    ok('C · the tab opens the practice-wide card', mentions(heading, 'Back up every client firm to Google Drive'));
    ok('C · the card counts the firms this machine holds', mentions(heading, '2 of 3 client firms have'), heading.match(/\d of \d client firms? have[^\n]*/)?.[0]);
    ok('C · the firm with no books is named, not copied', mentions(heading, 'Beta Foods') && mentions(heading, 'Not copied from this machine'));
    await shoot(page, 'c-ca-before-connect-1440');

    await page.getByRole('button', { name: /Connect Google Drive/ }).click();
    ok('C · the practice connects', await hasText(page, 'Connected to Google Drive'));
    await page.getByRole('switch').first().click();
    ok('C · both loaded firms are copied', await hasText(page, '2 of 2 firms copied'));
    await sleep(1000);
    const names = drive.store.writes.map((w) => w.name);
    ok('C · each firm gets its own file', names.length === 2 && new Set(names).size === 2, names.join(' , '));
    ok('C · the unloaded firm never produced an empty file', !names.some((n) => n.includes('beta-foods')), names.join(' , '));
    ok('C · both files carry books', drive.store.writes.every((w) => w.bytes > 1000), drive.store.writes.map((w) => w.bytes).join(' , '));
    await shoot(page, 'c-ca-connected-1440');
    await shootWidths(page, 'c-ca-connected', [1280, 1024, 390]);
    ok('C · the policy blocked nothing in the console', noise.blocked.length === 0, noise.blocked.slice(0, 2).join(' | '));
    console.log(`     (C: ${noise.other.length} unrelated console messages)`);
    await context.close();
  }
} catch (error) {
  console.log('\nthe proof stopped early:', error instanceof Error ? error.message : error);
  if (error instanceof Error && error.stack) console.log(error.stack.split('\n').slice(1, 4).join('\n'));
  process.exitCode = 1;
} finally {
  await browser?.close();
  for (const { proc } of servers) proc.kill();
  await sleep(1500);
  for (const { db } of servers.map((s) => s.cfg)) {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        rmSync(db + suffix, { force: true, maxRetries: 20, retryDelay: 300 });
      } catch {
        // Windows keeps the file locked until the server process is fully gone; the next run clears it.
      }
    }
  }
}

const failed = checks.filter((c) => !c.pass);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed · screenshots in ${OUT}`);
if (failed.length) {
  for (const f of failed) console.log(`  failed: ${f.label}${f.detail ? ` (${f.detail})` : ''}`);
  process.exitCode = 1;
}
