// Razorpay live checkout: two session-authenticated routes. The order route prices the
// request from the catalog below — the browser never names a price — creates the order
// with the gateway and stores it. The verify route checks Razorpay's HMAC signature
// against the order id this app stored itself, never one the browser sent, then
// confirms the payment the signature names actually covers that order before it is
// marked paid. A paid order can never verify twice.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { AppError, json, readJson, rows } from './http.mjs';

/** Prices in paise, keyed by plan tier and billing cycle. */
export const RAZORPAY_CATALOG = {
  starter: { monthly: 50_000, yearly: 400_000 },
  ca_multi_firm: { monthly: 200_000, yearly: 2_000_000 },
};

const ORDERS_URL = 'https://api.razorpay.com/v1/orders';
const PAYMENT_URL = (id) => `https://api.razorpay.com/v1/payments/${id}`;

export function razorpayConfigured(razorpay) {
  return Boolean(razorpay?.keyId && razorpay?.keySecret && typeof razorpay?.fetch === 'function');
}

async function gatewayJson(razorpay, url, init) {
  const auth = `Basic ${Buffer.from(`${razorpay.keyId}:${razorpay.keySecret}`).toString('base64')}`;
  let response;
  try {
    response = await razorpay.fetch(url, {
      ...init,
      headers: { authorization: auth, 'content-type': 'application/json', ...(init?.headers ?? {}) },
    });
  } catch {
    throw new AppError('razorpay_unavailable', 503);
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) throw new AppError('razorpay_unavailable', 503);
  return payload;
}

export async function razorpayOrderRoute(db, request, session, razorpay) {
  const body = await readJson(request, 2 * 1024);
  const planTier = typeof body?.planTier === 'string' ? body.planTier : '';
  const cycle = typeof body?.cycle === 'string' ? body.cycle : '';
  const amount = RAZORPAY_CATALOG[planTier]?.[cycle];
  if (!amount) throw new AppError('invalid_plan', 400);

  // Receipts cap at 40 chars on the gateway side; the trimmed user id keeps one
  // account's receipts sortable without ever carrying the raw uuid.
  const receipt = `cb_${session.userId.replaceAll('-', '').slice(0, 10)}_${Date.now().toString(36)}`;
  const order = await gatewayJson(razorpay, ORDERS_URL, {
    method: 'POST',
    body: JSON.stringify({ amount, currency: 'INR', receipt, notes: { planTier, cycle, userId: session.userId } }),
  });
  if (typeof order?.id !== 'string' || order.id.length === 0 || Number(order?.amount) !== amount) {
    throw new AppError('razorpay_unavailable', 503);
  }

  const stored = rows(await db.from('billing_orders').insertIfAbsent({
    id: randomUUID(),
    user_id: session.userId,
    order_id: order.id,
    amount,
    currency: 'INR',
    plan_tier: planTier,
    cycle,
    status: 'created',
    created_at: new Date().toISOString(),
  }, { onConflict: 'order_id' }));
  const row = stored[0];
  // A colliding order id (or a row that disagrees with what was requested) is gateway
  // misbehaviour: refuse rather than alias someone else's plan onto this checkout.
  if (!row || row.user_id !== session.userId || row.plan_tier !== planTier || row.cycle !== cycle || Number(row.amount) !== amount) {
    throw new AppError('razorpay_unavailable', 503);
  }
  return json({ orderId: row.order_id, amount: row.amount, currency: row.currency, keyId: razorpay.keyId });
}

export async function razorpayVerifyRoute(db, request, session, razorpay) {
  const body = await readJson(request, 2 * 1024);
  const orderId = typeof body?.razorpayOrderId === 'string' ? body.razorpayOrderId.slice(0, 80) : '';
  const paymentId = typeof body?.razorpayPaymentId === 'string' ? body.razorpayPaymentId.slice(0, 80) : '';
  const signature = typeof body?.razorpaySignature === 'string' ? body.razorpaySignature.slice(0, 200) : '';
  if (!orderId || !paymentId || !signature) throw new AppError('invalid_signature', 400);

  const stored = rows(await db.from('billing_orders').select('*').eq('order_id', orderId).limit(1));
  const row = stored[0];
  // A missing row and someone else's row are the same answer: nothing here leaks
  // which order ids are real.
  if (!row || row.user_id !== session.userId) throw new AppError('order_not_found', 404);
  if (row.status === 'paid') throw new AppError('order_already_paid', 409);
  if (row.status !== 'created') throw new AppError('order_not_found', 404);

  const expected = createHmac('sha256', razorpay.keySecret)
    .update(`${row.order_id}|${paymentId}`)
    .digest('hex');
  const genuine = expected.length === signature.length
    && timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  if (!genuine) throw new AppError('invalid_signature', 400);

  // The signature proves the pair is real; the gateway lookup proves the payment
  // actually settled for this exact order and amount.
  const payment = await gatewayJson(razorpay, PAYMENT_URL(paymentId), { method: 'GET' });
  if (
    payment?.order_id !== row.order_id
    || Number(payment?.amount) !== Number(row.amount)
    || payment?.status !== 'captured'
  ) {
    throw new AppError('payment_mismatch', 400);
  }

  const paid = rows(await db.from('billing_orders')
    .update({ status: 'paid', payment_id: paymentId, paid_at: new Date().toISOString() })
    .eq('order_id', row.order_id)
    .eq('status', 'created'));
  const settled = paid[0];
  if (!settled || settled.status !== 'paid') throw new AppError('order_already_paid', 409);
  return json({ paymentId, amount: settled.amount, planTier: settled.plan_tier, cycle: settled.cycle });
}
