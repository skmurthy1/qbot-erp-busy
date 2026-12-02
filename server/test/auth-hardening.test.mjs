// End-to-end hardening checks against the real self-hosted stack: the actual router,
// the SQLite adapter, schema migration and the cookie/HTTP plumbing. The cloud unit
// tests cover the same rules against a fake database; these prove the SQL edition,
// including the `IS NULL` claim that makes reset links single-use.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createNexoraServer } from '../app.mjs';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';
const ALT = 'AnotherPass2026!';

function call(port, path, { method = 'GET', body, cookie, ip } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, origin: 'http://127.0.0.1' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = cookie;
    if (ip) headers['x-forwarded-for'] = ip;
    const req = request(
      { host: '127.0.0.1', port, path, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let payload = null;
          try { payload = JSON.parse(text); } catch { /* status-only assertions */ }
          resolve({ status: res.statusCode, headers: res.headers, body: payload });
        });
      },
    );
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const cookieOf = (response) => {
  const raw = response.headers['set-cookie'];
  assert.ok(raw, 'expected a session cookie');
  return raw[0].split(';')[0];
};

const tokenFrom = (message, kind) => {
  const match = String(message?.link ?? '').match(new RegExp(`[?&]${kind}=([A-Za-z0-9_-]{43})\\b`));
  assert.ok(match, `expected a ${kind} link`);
  return match[1];
};

async function start(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nexora-auth-'));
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

test('registration is non-committal and sign-in is explicit', async (t) => {
  const { port } = await start(t);
  const created = await call(port, '/api/register', { method: 'POST', body: { account: 'owner', password: PASSWORD } });
  assert.equal(created.status, 202);
  assert.deepEqual(created.body, { ok: true, verificationRequired: false });
  assert.equal(created.headers['set-cookie'], undefined);
  assert.equal((await call(port, '/api/me')).status, 401);

  const taken = await call(port, '/api/register', { method: 'POST', body: { account: 'owner', password: ALT } });
  assert.equal(taken.status, 202);
  assert.deepEqual(taken.body, created.body);

  const wrong = await call(port, '/api/login', { method: 'POST', body: { account: 'owner', password: ALT } });
  assert.equal(wrong.status, 401);
  const login = await call(port, '/api/login', { method: 'POST', body: { account: 'owner', password: PASSWORD } });
  assert.equal(login.status, 200);
  assert.equal((await call(port, '/api/me', { cookie: cookieOf(login) })).status, 200);
});

test('the forwarded address drives the per-IP limiter', async (t) => {
  const { port, db } = await start(t);
  const now = new Date().toISOString();
  db.raw.prepare('INSERT INTO auth_limiter (key, window_started_at, attempt_count) VALUES (?, ?, ?)')
    .run('registerIp:198.51.100.9', now, 10);

  const blocked = await call(port, '/api/register', {
    method: 'POST', ip: '198.51.100.9', body: { account: 'blocked-firm', password: PASSWORD },
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error, 'rate_limited');
  assert.ok(Number(blocked.headers['retry-after']) > 0);

  const allowed = await call(port, '/api/register', {
    method: 'POST', ip: '198.51.100.10', body: { account: 'allowed-firm', password: PASSWORD },
  });
  assert.equal(allowed.status, 202);
});

test('verification and reset tokens are single-use against SQLite', async (t) => {
  const sent = [];
  const { port } = await start(t, {
    sendMail: async (message) => { sent.push(message); },
    mailReady: () => true,
  });

  const created = await call(port, '/api/register', {
    method: 'POST', body: { account: 'owner', password: PASSWORD, email: 'owner@firm.in' },
  });
  assert.equal(created.status, 202);

  const verifyToken = tokenFrom(sent.find((message) => message.kind === 'verify'), 'verify');
  assert.equal((await call(port, '/api/verify/email', { method: 'POST', body: { token: verifyToken } })).status, 200);
  assert.equal((await call(port, '/api/verify/email', { method: 'POST', body: { token: verifyToken } })).status, 400);

  const login = await call(port, '/api/login', { method: 'POST', body: { account: 'owner', password: PASSWORD } });
  assert.equal(login.status, 200);
  const oldCookie = cookieOf(login);

  const forgot = await call(port, '/api/password/forgot', { method: 'POST', body: { account: 'owner' } });
  assert.equal(forgot.status, 200);
  const resetToken = tokenFrom(sent.find((message) => message.kind === 'reset'), 'reset');

  const [first, second] = await Promise.all([
    call(port, '/api/password/reset', { method: 'POST', body: { token: resetToken, password: ALT } }),
    call(port, '/api/password/reset', { method: 'POST', body: { token: resetToken, password: 'Concurrent2026!' } }),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [200, 400], 'the NULL claim admits one writer');
  const winner = first.status === 200 ? first : second;

  assert.equal((await call(port, '/api/me', { cookie: oldCookie })).status, 401, 'old sessions are revoked');
  assert.equal((await call(port, '/api/me', { cookie: cookieOf(winner) })).status, 200, 'the new session works');
  assert.equal((await call(port, '/api/password/reset', {
    method: 'POST', body: { token: resetToken, password: PASSWORD },
  })).status, 400, 'the spent link is refused');
});

test('forgot-password is a uniform 503 when mail is not configured', async (t) => {
  const { port } = await start(t);
  await call(port, '/api/register', {
    method: 'POST', body: { account: 'owner', password: PASSWORD, email: 'owner@firm.in' },
  });

  for (const account of ['owner', 'nobody@firm.in']) {
    const response = await call(port, '/api/password/forgot', { method: 'POST', body: { account } });
    assert.equal(response.status, 503);
    assert.equal(response.body.error, 'mail_unavailable');
    assert.equal(response.headers['set-cookie'], undefined);
  }
});
