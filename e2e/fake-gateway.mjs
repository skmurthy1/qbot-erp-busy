// The Razorpay gateway, faked. `e2e/server.mjs` uses `stubRazorpayGateway()` to answer the two
// server-side API calls in-process, and the browser suite serves `FAKE_CHECKOUT_JS` in place of
// checkout.razorpay.com. Both halves share GATEWAY_SECRET, which is what makes a signed,
// verifiable payment without a key, a network call, or real money anywhere in the suite.
export const GATEWAY_SECRET = 'e2e-fake-razorpay-secret';
export const GATEWAY_KEY_ID = 'rzp_test_e2e_fake_key';

export function stubRazorpayGateway() {
  const orders = new Map();
  const respond = (payload, status = 200) => ({
    ok: status < 400,
    status,
    json: async () => payload,
  });
  return async (url, init = {}) => {
    if (url === 'https://api.razorpay.com/v1/orders' && init.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}'));
      const id = `order_e2e_${orders.size + 1}`;
      orders.set(id, { amount: body.amount, receipt: body.receipt });
      return respond({
        id,
        entity: 'order',
        amount: body.amount,
        amount_paid: 0,
        currency: body.currency ?? 'INR',
        status: 'created',
        receipt: body.receipt,
      });
    }
    const payment = /^https:\/\/api\.razorpay\.com\/v1\/payments\/([^?]+)/.exec(url);
    // The fake sheet always pays the order it was opened with, as pay_<order_id>.
    const orderId = payment ? payment[1].replace(/^pay_/, '') : null;
    const order = orderId ? orders.get(orderId) : null;
    if (!order) return respond({ error: { description: 'not found' } }, 404);
    return respond({
      id: payment[1],
      entity: 'payment',
      order_id: orderId,
      amount: order.amount,
      status: 'captured',
    });
  };
}

export const FAKE_CHECKOUT_JS = `(() => {
  const SECRET = ${JSON.stringify(GATEWAY_SECRET)};
  const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const sign = async (message) => {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)));
  };
  window.Razorpay = function (options) {
    this.open = () => {
      const sheet = document.createElement('section');
      sheet.id = 'e2e-rzp-sheet';
      sheet.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:99999;width:300px;padding:14px;background:#0b1b2b;color:#fff;font:12px/1.6 monospace;border-radius:6px';
      sheet.innerHTML = '<p><strong>Fake Razorpay window</strong></p>' +
        '<p>key: <span id="e2e-rzp-key"></span></p>' +
        '<p>order: <span id="e2e-rzp-order"></span></p>' +
        '<p>amount: <span id="e2e-rzp-amount"></span></p>' +
        '<p><button id="e2e-rzp-pay" type="button">Pay now</button>' +
        '<button id="e2e-rzp-cancel" type="button">Cancel</button></p>';
      sheet.querySelector('#e2e-rzp-key').textContent = String(options.key);
      sheet.querySelector('#e2e-rzp-order').textContent = String(options.order_id);
      sheet.querySelector('#e2e-rzp-amount').textContent = String(options.amount);
      document.body.appendChild(sheet);
      sheet.querySelector('#e2e-rzp-pay').addEventListener('click', async () => {
        const paymentId = 'pay_' + options.order_id;
        const signature = await sign(options.order_id + '|' + paymentId);
        sheet.remove();
        options.handler({
          razorpay_order_id: options.order_id,
          razorpay_payment_id: paymentId,
          razorpay_signature: signature,
        });
      });
      sheet.querySelector('#e2e-rzp-cancel').addEventListener('click', () => {
        sheet.remove();
        const modal = options.modal || {};
        if (typeof modal.ondismiss === 'function') modal.ondismiss();
      });
    };
  };
})();`;
