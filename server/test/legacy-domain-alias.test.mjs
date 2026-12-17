// Accounts were renamed from @nexorasoftwares.space to @cloudbills.in during the
// CloudBills rebrand. These prove the retired address still signs in without ever
// shadowing a real account that lives on that domain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createNexoraServer } from '../app.mjs';
import { LIMITS } from '../cloud/limiter.mjs';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';
const ALT = 'AnotherPass2026!';
const RETIRED = 'nexorasoftwares.space';
const CURRENT = 'cloudbills.in';

function call(port, path, { method = 'GET', body, cookie, ip } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, origin: 'http://127.0.0.1' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = cookie;
    if (ip) headers['x-forwarded-for'] = ip;
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let payload = null;
        try { payload = JSON.parse(text); } catch { /* status-only assertions */ }
        resolve({ status: res.statusCode, headers: res.headers, body: payload });
      });
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function start(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nexora-alias-'));
  const publicDir = join(dir, 'public');
  mkdirSync(publicDir, { recursive: true });
  const instance = createNexoraServer({
    publicDir,
    dbPath: join(dir, 'data', 'test.db'),
    appOrigins: ['http://127.0.0.1'],
    ...options,
  });
  await new Promise((resolve, reject) => {
    instance.server.once('error', reject);
    instance.server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { port: instance.server.address().port, db: instance.db };
}

const register = (port, account, password) =>
  call(port, '/api/register', { method: 'POST', body: { account, password } });

const resetMails = (sent) => sent.filter((message) => message.kind === 'reset');

test('the retired domain signs into the renamed account', async (t) => {
  const { port } = await start(t);
  assert.equal((await register(port, `owner@${CURRENT}`, PASSWORD)).status, 202);

  const login = await call(port, '/api/login', {
    method: 'POST', body: { account: `owner@${RETIRED}`, password: PASSWORD },
  });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.account, `owner@${CURRENT}`, 'the session names the real account');
});

test('a real account on the retired domain is never shadowed', async (t) => {
  const { port } = await start(t);
  assert.equal((await register(port, `owner@${RETIRED}`, PASSWORD)).status, 202);
  assert.equal((await register(port, `owner@${CURRENT}`, ALT)).status, 202);

  const legacy = await call(port, '/api/login', {
    method: 'POST', body: { account: `owner@${RETIRED}`, password: PASSWORD },
  });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.user.account, `owner@${RETIRED}`, 'the address that exists wins');

  const wrong = await call(port, '/api/login', {
    method: 'POST', body: { account: `owner@${RETIRED}`, password: ALT },
  });
  assert.equal(wrong.status, 401, 'the other account cannot be reached through the alias');
});

test('forgot-password follows the alias to the renamed account', async (t) => {
  const sent = [];
  const { port } = await start(t, {
    sendMail: async (message) => { sent.push(message); },
    mailReady: () => true,
  });
  await register(port, `owner@${CURRENT}`, PASSWORD);

  const forgot = await call(port, '/api/password/forgot', {
    method: 'POST', body: { account: `owner@${RETIRED}` },
  });
  assert.equal(forgot.status, 200);
  assert.equal(resetMails(sent).length, 1);
  assert.equal(resetMails(sent)[0].to, `owner@${CURRENT}`);
});

test('a recovery address on the retired domain still finds its own account', async (t) => {
  const sent = [];
  const { port } = await start(t, {
    sendMail: async (message) => { sent.push(message); },
    mailReady: () => true,
  });
  // A handle login whose recovery mailbox never moved.
  await call(port, '/api/register', {
    method: 'POST', body: { account: 'owner', password: PASSWORD, email: `owner@${RETIRED}` },
  });

  const forgot = await call(port, '/api/password/forgot', {
    method: 'POST', body: { account: `owner@${RETIRED}` },
  });
  assert.equal(forgot.status, 200);
  assert.equal(resetMails(sent).length, 1, 'the mailbox is matched before the domain is rewritten');
  assert.equal(resetMails(sent)[0].to, `owner@${RETIRED}`);
});

test('both spellings share one limiter bucket', async (t) => {
  const { port, db } = await start(t);
  await register(port, `owner@${CURRENT}`, PASSWORD);
  db.raw.prepare('INSERT INTO auth_limiter (key, window_started_at, attempt_count) VALUES (?, ?, ?)')
    .run(`login:owner@${CURRENT}`, new Date().toISOString(), LIMITS.login.maxAttempts);

  const blocked = await call(port, '/api/login', {
    method: 'POST', body: { account: `owner@${RETIRED}`, password: PASSWORD },
  });
  assert.equal(blocked.status, 429, 'the retired spelling cannot buy a second budget');
});

test('an unknown address on the retired domain stays unknown', async (t) => {
  const { port } = await start(t);
  const login = await call(port, '/api/login', {
    method: 'POST', body: { account: `nobody@${RETIRED}`, password: PASSWORD },
  });
  assert.equal(login.status, 401);
});
