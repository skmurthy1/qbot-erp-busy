// Super-admin support tickets: one read-only endpoint that walks every account's saved
// workspace and returns the tickets they carry. Unsigned callers and accounts outside the
// allowlist are refused; unsafe attachment data and cloned seed duplicates never reach
// the console.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createNexoraServer } from '../app.mjs';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';
const SHOT = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
const ALLOW = 'superadmin@cloudbills.in, Owner@Example.in';

function call(port, path, { method = 'GET', body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, origin: 'http://127.0.0.1' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = cookie;
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let payload = null;
        try {
          payload = JSON.parse(text);
        } catch {
          /* status-only assertions */
        }
        resolve({ status: res.statusCode, headers: res.headers, body: payload });
      });
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function start(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nexora-tickets-'));
  const publicDir = join(dir, 'public');
  mkdirSync(publicDir, { recursive: true });
  const instance = createNexoraServer({
    publicDir,
    dbPath: join(dir, 'data', 'test.db'),
    appOrigins: ['http://127.0.0.1'],
    demoMode: false,
    superAdminAccounts: ALLOW,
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
  return { port: instance.server.address().port };
}

async function signIn(port, account) {
  const created = await call(port, '/api/register', {
    method: 'POST',
    body: { account, password: PASSWORD },
  });
  assert.equal(created.status, 202);
  const login = await call(port, '/api/login', {
    method: 'POST',
    body: { account, password: PASSWORD },
  });
  assert.equal(login.status, 200);
  const raw = login.headers['set-cookie'];
  assert.ok(raw, 'expected a session cookie');
  return raw[0].split(';')[0];
}

function workspaceDoc(tickets, clients = [{ id: 'cl_1', businessName: 'Acme Traders' }]) {
  return { schemaVersion: 12, clients, erpData: {}, tickets };
}

async function saveDoc(port, cookie, doc) {
  const saved = await call(port, '/api/workspace', {
    method: 'PUT',
    cookie,
    body: { baseVersion: 0, doc },
  });
  assert.ok(saved.status === 200 || saved.status === 201, `save failed: ${saved.status} ${JSON.stringify(saved.body)}`);
}

function ticket(over = {}) {
  return {
    id: 'tkt_111111',
    clientId: 'cl_1',
    subject: 'Invoice total looks wrong',
    category: 'billing',
    priority: 'normal',
    status: 'open',
    createdAt: '2026-12-20T09:00:00.000Z',
    updatedAt: '2026-12-20T09:00:00.000Z',
    messages: [
      {
        id: 'msg_1',
        author: 'client',
        body: 'The July invoice shows IGST for a Maharashtra buyer.',
        createdAt: '2026-12-20T09:00:00.000Z',
        attachments: [{ id: 'att_1', name: 'july.jpg', mime: 'image/jpeg', dataUrl: SHOT }],
      },
      {
        id: 'msg_2',
        author: 'support',
        body: 'Namaste, your billing ticket is in the queue.',
        createdAt: '2026-12-20T09:00:01.000Z',
      },
    ],
    ...over,
  };
}

test('the super-admin tickets endpoint requires a signed-in, allowlisted account', async (t) => {
  const { port } = await start(t);

  const anonymous = await call(port, '/api/admin/tickets');
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.error, 'login_required');

  const clientCookie = await signIn(port, 'client@example.in');
  const refused = await call(port, '/api/admin/tickets', { cookie: clientCookie });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, 'not_allowed');

  const adminCookie = await signIn(port, 'superadmin@cloudbills.in');
  const allowed = await call(port, '/api/admin/tickets', { cookie: adminCookie });
  assert.equal(allowed.status, 200);
  assert.deepEqual(allowed.body.tickets, []);
});

test('the allowlist matches the email column too and ignores case', async (t) => {
  const { port } = await start(t);
  const created = await call(port, '/api/register', {
    method: 'POST',
    body: { account: 'owner', password: PASSWORD, email: 'owner@example.in' },
  });
  assert.equal(created.status, 202);
  const login = await call(port, '/api/login', {
    method: 'POST',
    body: { account: 'owner', password: PASSWORD },
  });
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const allowed = await call(port, '/api/admin/tickets', { cookie });
  assert.equal(allowed.status, 200);
});

test('tickets from every account come back newest first with company and screenshots', async (t) => {
  const { port } = await start(t);
  const clientCookie = await signIn(port, 'client@example.in');
  await saveDoc(
    port,
    clientCookie,
    workspaceDoc(
      [
        ticket({
          id: 'tkt_newest1',
          updatedAt: '2026-12-20T10:00:00.000Z',
        }),
        ticket({
          id: 'tkt_older22',
          subject: 'Purchase voucher will not open',
          category: 'technical',
          updatedAt: '2026-12-19T10:00:00.000Z',
          messages: [
            {
              id: 'msg_9',
              author: 'client',
              body: 'Opening a purchase voucher shows a blank screen.',
              createdAt: '2026-12-19T10:00:00.000Z',
            },
          ],
        }),
      ],
    ),
  );
  const otherCookie = await signIn(port, 'other@example.in');
  await saveDoc(
    port,
    otherCookie,
    workspaceDoc(
      [
        ticket({
          id: 'tkt_other33',
          subject: 'GST return total',
          category: 'gst',
          updatedAt: '2026-12-20T11:00:00.000Z',
        }),
      ],
      [{ id: 'cl_1', businessName: 'Other Books' }],
    ),
  );

  const adminCookie = await signIn(port, 'superadmin@cloudbills.in');
  const res = await call(port, '/api/admin/tickets', { cookie: adminCookie });
  assert.equal(res.status, 200);
  const rows = res.body.tickets;
  assert.deepEqual(
    rows.map((row) => row.id),
    ['tkt_other33', 'tkt_newest1', 'tkt_older22'],
  );
  const mine = rows.find((row) => row.id === 'tkt_newest1');
  assert.equal(mine.account, 'client@example.in');
  assert.equal(mine.businessName, 'Acme Traders');
  assert.equal(mine.messages[0].attachments[0].dataUrl, SHOT);
  assert.equal(mine.messages[0].attachments[0].mime, 'image/jpeg');
  const other = rows.find((row) => row.id === 'tkt_other33');
  assert.equal(other.account, 'other@example.in');
  assert.equal(other.businessName, 'Other Books');
});

test('identical seed tickets carried by two workspaces are listed once, newest wins', async (t) => {
  const { port } = await start(t);
  const firstCookie = await signIn(port, 'first@example.in');
  await saveDoc(port, firstCookie, workspaceDoc([ticket({ id: 'tkt_seed01', updatedAt: '2026-12-18T09:00:00.000Z' })]));
  const secondCookie = await signIn(port, 'second@example.in');
  await saveDoc(
    port,
    secondCookie,
    workspaceDoc([
      ticket({ id: 'tkt_seed01', subject: 'Edited later', updatedAt: '2026-12-20T09:00:00.000Z' }),
    ]),
  );

  const adminCookie = await signIn(port, 'superadmin@cloudbills.in');
  const res = await call(port, '/api/admin/tickets', { cookie: adminCookie });
  assert.equal(res.status, 200);
  assert.equal(res.body.tickets.length, 1);
  assert.equal(res.body.tickets[0].subject, 'Edited later');
  assert.equal(res.body.tickets[0].updatedAt, '2026-12-20T09:00:00.000Z');
});

test('unsafe or oversized attachments are dropped before they reach the console', async (t) => {
  const { port } = await start(t);
  const clientCookie = await signIn(port, 'client@example.in');
  await saveDoc(
    port,
    clientCookie,
    workspaceDoc([
      ticket({
        id: 'tkt_unsafe',
        messages: [
          {
            id: 'msg_bad',
            author: 'client',
            body: 'Screenshot attached.',
            createdAt: '2026-12-20T09:00:00.000Z',
            attachments: [
              { id: 'att_x1', name: 'evil.svg', mime: 'image/svg+xml', dataUrl: 'data:image/svg+xml;base64,PHN2Zy8+' },
              { id: 'att_x2', name: 'redirect', mime: 'image/png', dataUrl: 'https://evil.example/track.png' },
              { id: 'att_ok', name: 'real.jpg', mime: 'image/jpeg', dataUrl: SHOT },
              { id: 'att_big', name: 'huge.jpg', mime: 'image/jpeg', dataUrl: `data:image/jpeg;base64,${'A'.repeat(250000)}` },
              { id: 'att_x3', name: 'third.jpg', mime: 'image/jpeg', dataUrl: SHOT },
            ],
          },
        ],
      }),
    ]),
  );

  const adminCookie = await signIn(port, 'superadmin@cloudbills.in');
  const res = await call(port, '/api/admin/tickets', { cookie: adminCookie });
  assert.equal(res.status, 200);
  const attachments = res.body.tickets[0].messages[0].attachments;
  assert.equal(attachments.length, 2, 'only the two valid screenshots survive');
  assert.deepEqual(
    attachments.map((att) => att.name),
    ['real.jpg', 'third.jpg'],
  );
  assert.ok(attachments.every((att) => att.dataUrl.startsWith('data:image/jpeg;base64,')));
});

test('other methods on the endpoint answer 405', async (t) => {
  const { port } = await start(t);
  const adminCookie = await signIn(port, 'superadmin@cloudbills.in');
  const res = await call(port, '/api/admin/tickets', { method: 'POST', cookie: adminCookie, body: {} });
  assert.equal(res.status, 405);
  assert.equal(res.body.error, 'method_not_allowed');
});
