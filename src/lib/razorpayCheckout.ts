/**
 * Live-mode plumbing for the checkout.
 *
 * `GET /api/config` decides whether this deployment holds Razorpay keys. When it does, the
 * plan is bought inside Razorpay's own window rather than in the demo gateway, so this module
 * owns two things the dialog should not: whether live mode is on, and the one-time lazy load of
 * `checkout.js`. The gateway script is never in the bundle and never downloaded on a deployment
 * without keys.
 */
import { razorpayKeyId } from '@/lib/demo';

export type RazorpayPayment = {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
};

export type RazorpayOrder = {
  orderId: string;
  amount: number;
  currency: string;
  keyId: string;
};

type RazorpayCheckout = new (options: {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill: { name: string; email: string; contact: string };
  theme: { color: string };
  modal: { ondismiss: () => void };
  handler: (payment: RazorpayPayment) => void;
}) => { open: () => void };

const CHECKOUT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';
const SHEET_NAME = 'CloudBills';
const SHEET_THEME = '#0682c5';

let checkoutScript: Promise<RazorpayCheckout> | null = null;

export function razorpayLive(): boolean {
  return Boolean(razorpayKeyId());
}

function checkoutConstructor(): RazorpayCheckout | null {
  const value = (window as unknown as { Razorpay?: unknown }).Razorpay;
  return typeof value === 'function' ? (value as RazorpayCheckout) : null;
}

/** Loaded on the first Pay click. A failed load is cleared so the next click can retry. */
function loadCheckout(): Promise<RazorpayCheckout> {
  const already = checkoutConstructor();
  if (already) return Promise.resolve(already);
  checkoutScript ??= new Promise<RazorpayCheckout>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = CHECKOUT_SRC;
    script.async = true;
    const giveUp = () => {
      checkoutScript = null;
      script.remove();
      reject(new Error('razorpay_load'));
    };
    script.onload = () => {
      const ctor = checkoutConstructor();
      if (ctor) resolve(ctor);
      else giveUp();
    };
    script.onerror = giveUp;
    document.head.appendChild(script);
  });
  return checkoutScript;
}

/**
 * Opens the sheet for a server-created order. Resolves with the gateway's payment triple, or
 * `null` when the customer closes the window — which is a cancelled attempt, not a failure.
 */
export async function payWithRazorpay(
  order: RazorpayOrder,
  payer: { name: string; email: string; mobile: string; description: string },
): Promise<RazorpayPayment | null> {
  const Razorpay = await loadCheckout();
  return new Promise<RazorpayPayment | null>((resolve, reject) => {
    let settled = false;
    const sheet = new Razorpay({
      key: order.keyId,
      amount: order.amount,
      currency: order.currency,
      name: SHEET_NAME,
      description: payer.description,
      order_id: order.orderId,
      prefill: { name: payer.name, email: payer.email, contact: payer.mobile },
      theme: { color: SHEET_THEME },
      modal: {
        ondismiss: () => {
          if (settled) return;
          settled = true;
          resolve(null);
        },
      },
      handler: (payment) => {
        if (settled) return;
        settled = true;
        resolve(payment);
      },
    });
    try {
      sheet.open();
    } catch {
      if (!settled) {
        settled = true;
        reject(new Error('razorpay_open'));
      }
    }
  });
}
