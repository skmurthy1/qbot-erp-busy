// The Account Master projection: a workspace save rebuilds the flat SQL table, so a
// party created on the account screen is queryable through /api/accounts and stored
// with its full BUSY field set — while name and group stay the only required fields.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createNexoraServer } from '../app.mjs';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

function call(port, path, { method = 'GET', body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, origin: 'http://127.0.0.1' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = cookie;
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

const cookieOf = (response) => response.headers['set-cookie'][0].split(';')[0];

async function start(t) {
  const dir = mkdtempSync(join(tmpdir(), 'nexora-accounts-'));
  const publicDir = join(dir, 'public');
  mkdirSync(publicDir, { recursive: true });
  const instance = createNexoraServer({
    publicDir,
    dbPath: join(dir, 'data', 'test.db'),
    appOrigins: ['http://127.0.0.1'],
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

const docWith = (accounts) => ({
  schemaVersion: 10,
  clients: [],
  erpData: { 'cl-test': { accounts } },
  erpSession: null,
});

async function signedIn(port) {
  await call(port, '/api/register', { method: 'POST', body: { account: 'owner', password: PASSWORD } });
  const login = await call(port, '/api/login', { method: 'POST', body: { account: 'owner', password: PASSWORD } });
  assert.equal(login.status, 200);
  return cookieOf(login);
}

test('a workspace save projects every account into account_masters', async (t) => {
  const { port, db } = await start(t);
  const cookie = await signedIn(port);

  const saved = await call(port, '/api/workspace', {
    method: 'PUT',
    cookie,
    body: {
      baseVersion: 0,
      doc: docWith([
        {
          id: 'acc-mehta',
          name: 'Mehta Garments',
          group: 'debtor',
          openingBalance: 12500,
          openingType: 'cr',
          alias: 'Mehta',
          gstin: '27AAPFU0939F1ZV',
          stateCode: '27',
          bank: { bankName: 'HDFC Bank', accountNo: '501000123456', ifsc: 'HDFC0001234' },
          profile: {
            printName: 'Mehta Garments Pvt Ltd',
            email: 'accounts@mehta.in',
            mobile: '9876543210',
            dealerType: 'Wholesaler',
            notes: 'Net 30',
            extraFields: [{ label: 'Route', value: 'West' }],
          },
        },
        { id: 'acc-cash', name: 'Petty cash', group: 'cash' },
      ]),
    },
  });
  assert.equal(saved.status, 201);

  const listed = await call(port, '/api/accounts', { cookie });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.accounts.length, 2);
  const mehta = listed.body.accounts.find((row) => row.id === 'acc-mehta');
  assert.equal(mehta.name, 'Mehta Garments');
  assert.equal(mehta.ledger_group, 'debtor');
  assert.equal(mehta.state_code, '27');
  assert.equal(mehta.email, 'accounts@mehta.in');
  assert.equal(mehta.bank_name, 'HDFC Bank');
  assert.equal(mehta.notes, 'Net 30');
  assert.deepEqual(JSON.parse(mehta.extra_json), [{ label: 'Route', value: 'West' }]);

  // A later save replaces the projection instead of duplicating it, and keeps the
  // original created_at for the row that is still there.
  const created = db.raw.prepare("SELECT created_at FROM account_masters WHERE id = 'acc-mehta'").get();
  const second = await call(port, '/api/workspace', {
    method: 'PUT',
    cookie,
    body: {
      baseVersion: 1,
      doc: docWith([
        { id: 'acc-mehta', name: 'Mehta Garments LLP', group: 'debtor' },
      ]),
    },
  });
  assert.equal(second.status, 200);

  const after = await call(port, '/api/accounts', { cookie });
  assert.equal(after.body.accounts.length, 1);
  assert.equal(after.body.accounts[0].name, 'Mehta Garments LLP');
  assert.equal(after.body.accounts[0].email, null);
  const kept = db.raw.prepare("SELECT created_at FROM account_masters WHERE id = 'acc-mehta'").get();
  assert.equal(kept.created_at, created.created_at);
});

test('name and group are required columns; everything else is nullable', async (t) => {
  const { port, db } = await start(t);
  const cookie = await signedIn(port);
  await call(port, '/api/workspace', {
    method: 'PUT',
    cookie,
    body: {
      baseVersion: 0,
      doc: docWith([{ id: 'acc-min', name: 'Minimal party', group: 'creditor' }]),
    },
  });
  const row = db.raw.prepare("SELECT * FROM account_masters WHERE id = 'acc-min'").get();
  assert.equal(row.name, 'Minimal party');
  assert.equal(row.ledger_group, 'creditor');
  assert.equal(row.alias, null);
  assert.equal(row.gstin, null);
  assert.equal(row.email, null);
  assert.equal(row.notes, null);
});
