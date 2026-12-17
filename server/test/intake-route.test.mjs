// The intake routes: an authenticated upload stores the file, reads it, and answers
// with a proposal; a second upload of the same bytes is idempotent; the download route
// serves only the owner's file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createNexoraServer } from '../app.mjs';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';
const TEXT = `TAX INVOICE
Invoice No: T/42
Invoice Date: 05-12-2026
Bill To
Acme Traders
GSTIN: 29AACCZ1234F1Z5
Description   HSN   Qty   Rate   Amount
Steel pipe    7306  2     500.00 1000.00 18%
CGST 9%       90.00
SGST 9%       90.00
Grand Total   1180.00
`;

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
          const buffer = Buffer.concat(chunks);
          let payload = null;
          try { payload = JSON.parse(buffer.toString('utf8')); } catch { /* binary download */ }
          resolve({ status: res.statusCode, headers: res.headers, body: payload, bytes: buffer });
        });
      },
    );
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const cookieOf = (response) => response.headers['set-cookie'][0].split(';')[0];

async function start(t) {
  const dir = mkdtempSync(join(tmpdir(), 'nexora-intake-'));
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
  return { port: instance.server.address().port, dir, db: instance.db };
}

const DOC = {
  schemaVersion: 10,
  clients: [{
    id: 'cl-test',
    businessName: 'Nexora Softwares',
    ownerName: 'Owner',
    gstin: '29AABCU9603R1ZM',
    stateCode: '29',
    credentials: {},
  }],
  erpData: {
    'cl-test': { accounts: [{ id: 'a1', name: 'Acme Traders', group: 'debtor' }] },
  },
  erpSession: null,
};

async function signedIn(port) {
  await call(port, '/api/register', { method: 'POST', body: { account: 'owner', password: PASSWORD } });
  const login = await call(port, '/api/login', { method: 'POST', body: { account: 'owner', password: PASSWORD } });
  assert.equal(login.status, 200);
  const cookie = cookieOf(login);
  const saved = await call(port, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: DOC } });
  assert.equal(saved.status, 201);
  return cookie;
}

const uploadBody = (overrides = {}) => ({
  clientId: 'cl-test',
  name: 'invoice.txt',
  mime: 'text/plain',
  voucherType: 'sales',
  data: Buffer.from(TEXT, 'utf8').toString('base64'),
  ...overrides,
});

test('an upload is stored, read and returned as a proposal', async (t) => {
  const { port, dir } = await start(t);
  const cookie = await signedIn(port);

  const created = await call(port, '/api/intake', { method: 'POST', cookie, body: uploadBody() });
  assert.equal(created.status, 201);
  assert.equal(created.body.file.name, 'invoice.txt');
  assert.equal(created.body.proposal.confidence, 'high');
  assert.equal(created.body.proposal.date, '2026-12-05');
  assert.equal(created.body.proposal.partyName, 'Acme Traders');
  assert.equal(created.body.proposal.amount, 1180);
  assert.equal(created.body.proposal.lines[0].hsn, '7306');

  // Same bytes again: one stored copy, and the caller is told it already had it.
  const again = await call(port, '/api/intake', { method: 'POST', cookie, body: uploadBody() });
  assert.equal(again.status, 200);
  assert.equal(again.body.file.id, created.body.file.id);

  const download = await call(port, `/api/intake/${created.body.file.id}`, { cookie });
  assert.equal(download.status, 200);
  assert.equal(download.headers['content-type'], 'text/plain; charset=utf-8');
  assert.match(download.headers['content-disposition'], /^attachment;/);
  assert.equal(download.bytes.toString('utf8'), TEXT);
  assert.ok(dir);
});

test('a migrated row still downloads when its stored path names the old host', async (t) => {
  const { port, db } = await start(t);
  const cookie = await signedIn(port);
  const created = await call(port, '/api/intake', { method: 'POST', cookie, body: uploadBody() });
  assert.equal(created.status, 201);

  // Rows copied from the retired Oracle box carry that host's absolute path, while the
  // bytes themselves live under this server's intake directory.
  await db.from('intake_files')
    .update({ path: `/root/nexora-busy/data/intake/cl-test/${created.body.file.id}.txt` })
    .eq('id', created.body.file.id);

  const download = await call(port, `/api/intake/${created.body.file.id}`, { cookie });
  assert.equal(download.status, 200);
  assert.equal(download.bytes.toString('utf8'), TEXT);
});

test('intake refuses anonymous, foreign and unsupported uploads', async (t) => {
  const { port } = await start(t);
  const anonymous = await call(port, '/api/intake', { method: 'POST', body: uploadBody() });
  assert.equal(anonymous.status, 401);

  const cookie = await signedIn(port);
  const foreign = await call(port, '/api/intake', { method: 'POST', cookie, body: uploadBody({ clientId: 'cl-other' }) });
  assert.equal(foreign.status, 404);

  const html = await call(port, '/api/intake', {
    method: 'POST',
    cookie,
    body: uploadBody({ name: 'page.html', mime: 'text/html', data: Buffer.from('<html>x</html>').toString('base64') }),
  });
  assert.equal(html.status, 415);
});
