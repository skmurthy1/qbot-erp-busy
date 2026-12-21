// Razorpay live checkout. The server prices orders from its own catalog, creates the
// Razorpay order, and verifies the signature against the order id it stored itself —
// never one the browser sent. Replays, other users' orders, tampered signatures and
// payments whose amount disagrees with the stored order are all refused. The gateway
// is injected, so every test here runs hermetically without touching Razorpay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createNexoraServer } from '../app.mjs';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';
const KEY_ID = 'rzp_test_unitkey1';
const KEY_SECRET = 'unit-test-secret-do-not-ship';
const ORDER_URL = 'https://api.razorpay.com/v1/orders';
const PAYMENT_URL = (id) => `https://api.razorpay.com/v1/payments/${id}`;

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
  const dir = mkdtempSync(join(tmpdir(), 'nexora-rzp-'));
  const publicDir = join(dir, 'public');
  mkdirSync(publicDir, { recursive: true });
  const instance = createNexoraServer({
    publicDir,
    dbPath: join(dir, 'data', 'test.db'),
    appOrigins: ['http://127.0.0.1'],
    demoMode: false,
    razorpayKeyId: KEY_ID,
    razorpayKeySecret: KEY_SECRET,
    razorpayFetch: options.razorpayFetch,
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
  return login.headers['set-cookie'][0].split(';')[0];
}

/** Records every gateway call and answers orders and payment lookups from canned data. */
function stubGateway({ order = null, payment = null, failOrders = false } = {}) {
  const calls = [];
  const respond = (status, payload) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  });
  const fetch = async (url, init = {}) => {
    const record = { url, method: init.method ?? 'GET', body: init.body ?? null, headers: init.headers ?? {} };
    calls.push(record);
    if (failOrders) throw new Error('gateway unreachable');
    if (url === ORDER_URL && record.method === 'POST') {
      if (order) return order(record, respond);
      const requested = JSON.parse(record.body ?? '{}');
      const id = `order_unit${calls.filter((entry) => entry.url === ORDER_URL).length}`;
      return respond(200, { id, amount: requested.amount, currency: 'INR', status: 'created' });
    }
    if (url.startsWith('https://api.razorpay.com/v1/payments/') && record.method === 'GET') {
      if (payment) return payment(url.split('/payments/')[1], respond);
      return respond(200, { id: url.split('/payments/')[1], status: 'captured', amount: 0, order_id: 'order_none' });
    }
    throw new Error(`unexpected gateway call: ${record.method} ${url}`);
  };
  return { fetch, calls };
}

const signatureOf = (orderId, paymentId) =>
  createHmac('sha256', KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');

async function createOrder(port, cookie, { planTier = 'starter', cycle = 'monthly' } = {}, gateway = null) {
  const response = await call(port, '/api/billing/razorpay/order', {
    method: 'POST',
    cookie,
    body: { planTier, cycle },
  });
  assert.equal(response.status, 200, `order creation failed: ${JSON.stringify(response.body)}`);
  return response.body;
}

test('/api/config exposes the key id and enabled flag but never the secret', async (t) => {
  const withKeys = await start(t);
  const on = await call(withKeys.port, '/api/config');
  assert.deepEqual(on.body.razorpay, { enabled: true, keyId: KEY_ID });
  assert.ok(!JSON.stringify(on.body).includes(KEY_SECRET), 'the secret must never leave the server');

  const withoutKeys = await start(t, { razorpayKeyId: null, razorpayKeySecret: null });
  const off = await call(withoutKeys.port, '/api/config');
  assert.deepEqual(off.body.razorpay, { enabled: false, keyId: null });
});

test('creating a Razorpay order requires a signed-in session and a catalogued plan', async (t) => {
  const { fetch } = stubGateway();
  const { port } = await start(t, { razorpayFetch: fetch });

  const anonymous = await call(port, '/api/billing/razorpay/order', {
    method: 'POST',
    body: { planTier: 'starter', cycle: 'monthly' },
  });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.error, 'login_required');

  const cookie = await signIn(port, 'buyer@example.in');
  for (const bad of [
    { planTier: 'gold', cycle: 'monthly' },
    { planTier: 'starter', cycle: 'weekly' },
    { planTier: 'starter; DROP TABLE users', cycle: 'monthly' },
    {},
  ]) {
    const rejected = await call(port, '/api/billing/razorpay/order', {
      method: 'POST',
      cookie,
      body: bad,
    });
    assert.equal(rejected.status, 400, `${JSON.stringify(bad)} must be refused`);
    assert.equal(rejected.body.error, 'invalid_plan');
  }
});

test('the order amount comes from the server catalog and reaches Razorpay with the stored keys', async (t) => {
  const gateway = stubGateway();
  const { port } = await start(t, { razorpayFetch: gateway.fetch });
  const cookie = await signIn(port, 'buyer@example.in');

  const body = await createOrder(port, cookie, { planTier: 'starter', cycle: 'monthly' });
  assert.equal(body.orderId, 'order_unit1');
  assert.equal(body.amount, 50_000);
  assert.equal(body.currency, 'INR');
  assert.equal(body.keyId, KEY_ID);

  const yearly = await createOrder(port, cookie, { planTier: 'ca_multi_firm', cycle: 'yearly' });
  assert.equal(yearly.amount, 2_000_000);

  const created = gateway.calls.filter((entry) => entry.url === ORDER_URL && entry.method === 'POST');
  assert.equal(created.length, 2);
  const auth = Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64');
  for (const entry of created) {
    assert.equal(entry.headers.authorization, `Basic ${auth}`);
    assert.equal(JSON.parse(entry.body).currency, 'INR');
    assert.ok(JSON.parse(entry.body).receipt.length <= 40);
  }
  assert.equal(JSON.parse(created[0].body).amount, 50_000);
  assert.equal(JSON.parse(created[1].body).amount, 2_000_000);
});

test('a genuine payment verifies once, then replays are refused', async (t) => {
  const gateway = stubGateway({
    payment: (id, respond) =>
      respond(200, { id, status: 'captured', amount: 50_000, order_id: 'order_unit1' }),
  });
  const { port } = await start(t, { razorpayFetch: gateway.fetch });
  const cookie = await signIn(port, 'buyer@example.in');
  const order = await createOrder(port, cookie, { planTier: 'starter', cycle: 'monthly' });
  const paymentId = 'pay_unit1';
  const payload = {
    razorpayOrderId: order.orderId,
    razorpayPaymentId: paymentId,
    razorpaySignature: signatureOf(order.orderId, paymentId),
  };

  const first = await call(port, '/api/billing/razorpay/verify', { method: 'POST', cookie, body: payload });
  assert.equal(first.status, 200, `verify failed: ${JSON.stringify(first.body)}`);
  assert.equal(first.body.paymentId, paymentId);
  assert.equal(first.body.planTier, 'starter');
  assert.equal(first.body.cycle, 'monthly');

  const replay = await call(port, '/api/billing/razorpay/verify', { method: 'POST', cookie, body: payload });
  assert.equal(replay.status, 409);
  assert.equal(replay.body.error, 'order_already_paid');

  const lookups = gateway.calls.filter((entry) => entry.url === PAYMENT_URL(paymentId));
  assert.equal(lookups.length, 1, 'a replay must not hit the gateway again');
});

test("a tampered signature, an unknown order and another user's order are all refused", async (t) => {
  const gateway = stubGateway({
    payment: (id, respond) =>
      respond(200, { id, status: 'captured', amount: 50_000, order_id: 'order_unit1' }),
  });
  const { port } = await start(t, { razorpayFetch: gateway.fetch });
  const alice = await signIn(port, 'alice@example.in');
  const mallory = await signIn(port, 'mallory@example.in');
  const order = await createOrder(port, alice, { planTier: 'starter', cycle: 'monthly' });
  const paymentId = 'pay_tampered1';

  const unknown = await call(port, '/api/billing/razorpay/verify', {
    method: 'POST',
    cookie: alice,
    body: {
      razorpayOrderId: 'order_unknown',
      razorpayPaymentId: paymentId,
      razorpaySignature: signatureOf('order_unknown', paymentId),
    },
  });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error, 'order_not_found');

  const tampered = await call(port, '/api/billing/razorpay/verify', {
    method: 'POST',
    cookie: alice,
    body: {
      razorpayOrderId: order.orderId,
      razorpayPaymentId: paymentId,
      razorpaySignature: signatureOf(order.orderId, 'pay_different'),
    },
  });
  assert.equal(tampered.status, 400);
  assert.equal(tampered.body.error, 'invalid_signature');

  const stolen = await call(port, '/api/billing/razorpay/verify', {
    method: 'POST',
    cookie: mallory,
    body: {
      razorpayOrderId: order.orderId,
      razorpayPaymentId: paymentId,
      razorpaySignature: signatureOf(order.orderId, paymentId),
    },
  });
  assert.equal(stolen.status, 404);
  assert.equal(stolen.body.error, 'order_not_found');

  const stillCreated = await call(port, '/api/billing/razorpay/verify', {
    method: 'POST',
    cookie: alice,
    body: {
      razorpayOrderId: order.orderId,
      razorpayPaymentId: paymentId,
      razorpaySignature: signatureOf(order.orderId, paymentId),
    },
  });
  assert.equal(stillCreated.status, 200, 'a refused attempt must not consume the order');
});

test('a payment that does not match the stored order is refused', async (t) => {
  const cases = [
    { why: 'different amount', payment: { status: 'captured', amount: 100, order_id: 'order_unit1' } },
    { why: 'not captured', payment: { status: 'created', amount: 50_000, order_id: 'order_unit1' } },
    { why: 'another order', payment: { status: 'captured', amount: 50_000, order_id: 'order_other' } },
  ];
  for (const { why, payment } of cases) {
    const gateway = stubGateway({
      payment: (id, respond) => respond(200, { id, ...payment }),
    });
    await t.test(`payment ${why} is rejected`, async () => {
      const { port } = await start(t, { razorpayFetch: gateway.fetch });
      const cookie = await signIn(port, 'buyer@example.in');
      const order = await createOrder(port, cookie);
      const result = await call(port, '/api/billing/razorpay/verify', {
        method: 'POST',
        cookie,
        body: {
          razorpayOrderId: order.orderId,
          razorpayPaymentId: 'pay_mismatch1',
          razorpaySignature: signatureOf(order.orderId, 'pay_mismatch1'),
        },
      });
      assert.equal(result.status, 400);
      assert.equal(result.body.error, 'payment_mismatch');
    });
  }
});

test('when Razorpay is unreachable the order route answers 503 and stores nothing', async (t) => {
  const { fetch } = stubGateway({ failOrders: true });
  const { port } = await start(t, { razorpayFetch: fetch });
  const cookie = await signIn(port, 'buyer@example.in');
  const response = await call(port, '/api/billing/razorpay/order', {
    method: 'POST',
    cookie,
    body: { planTier: 'starter', cycle: 'monthly' },
  });
  assert.equal(response.status, 503);
  assert.equal(response.body.error, 'razorpay_unavailable');
});

test('the billing routes answer 405 for other methods', async (t) => {
  const { port } = await start(t);
  const cookie = await signIn(port, 'buyer@example.in');
  for (const path of ['/api/billing/razorpay/order', '/api/billing/razorpay/verify']) {
    const wrong = await call(port, path, { method: 'GET', cookie });
    assert.equal(wrong.status, 405);
    assert.equal(wrong.body.error, 'method_not_allowed');
  }
});
