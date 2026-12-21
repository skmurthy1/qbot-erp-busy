import { expect, test, type Page } from '@playwright/test';
import { FAKE_CHECKOUT_JS, GATEWAY_KEY_ID, GATEWAY_SECRET } from './fake-gateway.mjs';

/**
 * The gateway-backed checkout, proved against the second server (e2e/server.mjs with
 * E2E_RAZORPAY=1): fake keys, an in-process stub of the Razorpay API, and the fake
 * checkout.js from `fake-gateway.mjs` — a sheet that pays the order it was opened with
 * and signs `order_id|payment_id` with the fixture secret the server verifies against.
 * Nothing here reaches Razorpay, and nothing here is a real key.
 */
const GATEWAY_ORIGIN = 'http://127.0.0.1:4181';
const PASSWORD = 'V9k!Qz2#Lm7@Rt4';
const WRONG_SECRET = FAKE_CHECKOUT_JS.replace(GATEWAY_SECRET, 'an-attackers-secret');

function details(name: string, slug: string) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    businessName: `${name} ${stamp}`,
    mobile: `9${String(Date.now()).slice(-9)}`,
    email: `${slug}-${stamp}@example.in`,
  };
}

async function signUpOnSubscription(page: Page, origin: string) {
  const data = details(origin ? 'Live Co' : 'Demo Co', origin ? 'live' : 'demo');
  await page.goto(`${origin}/?cloud=1#/erp/signup`);
  await page.getByLabel('Business name').fill(data.businessName);
  await page.getByLabel('Owner name').fill('Asha Rao');
  await page.getByLabel('Mobile').fill(data.mobile);
  await page.getByLabel('Email').fill(data.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  const cloudStatus = page.getByRole('button', { name: /^Cloud status:/ });
  await cloudStatus.click();
  await expect(page.getByText(/Saved \d|Cloud copy active/)).toBeVisible({ timeout: 20_000 });
  await cloudStatus.click();
  await page.getByRole('button', { name: 'Got it' }).click({ timeout: 15_000 }).catch(() => {});
  await page.locator('aside').getByRole('link', { name: 'My subscription' }).click();
  await expect(page.getByRole('heading', { name: 'My subscription', level: 1 })).toBeVisible();
  return data;
}

async function openPaymentStep(page: Page) {
  await page.getByRole('button', { name: /Convert to paid plan/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Continue to payment' }).click();
  return dialog;
}

/** Collects the order ids the app is handed, so a retry can be compared with the first attempt. */
function trackOrders(page: Page) {
  const orderIds: string[] = [];
  page.on('response', (response) => {
    if (!response.url().endsWith('/api/billing/razorpay/order')) return;
    void response
      .json()
      .then((body: { orderId?: string }) => {
        if (typeof body?.orderId === 'string') orderIds.push(body.orderId);
      })
      .catch(() => {});
  });
  return orderIds;
}

test.describe.configure({ timeout: 180_000 });

test.describe('a deployment with live gateway keys', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**checkout.razorpay.com/v1/checkout.js', (route) =>
      route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_CHECKOUT_JS }),
    );
  });

  test('the payment step hands the method choice to Razorpay and books a verified invoice', async ({
    page,
  }) => {
    await signUpOnSubscription(page, GATEWAY_ORIGIN);

    // Nothing on the screen promises a charge the customer did not authorise.
    await expect(page.getByRole('switch', { name: 'Auto-renew' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Payment methods', exact: true })).toHaveCount(0);

    const dialog = await openPaymentStep(page);
    await expect(
      dialog.getByText('Secure payment by Razorpay. We verify the payment before your plan changes.'),
    ).toBeVisible();
    await expect(dialog.getByText('Add a new payment method')).toHaveCount(0);
    await expect(dialog.getByLabel('UPI ID')).toHaveCount(0);
    await expect(dialog.getByText('Pay securely via Razorpay')).toBeVisible();
    await expect(dialog.getByText('By paying you agree to our')).toBeVisible();

    const sheet = page.locator('#e2e-rzp-sheet');
    await dialog.getByRole('button', { name: /^Pay / }).click();
    await expect(sheet).toBeVisible();

    // The amount comes from the server catalogue, not from anything the browser chose.
    await expect(sheet.locator('#e2e-rzp-key')).toHaveText(GATEWAY_KEY_ID);
    await expect(sheet.locator('#e2e-rzp-amount')).toHaveText('50000');
    const orderId = await sheet.locator('#e2e-rzp-order').textContent();

    const verifyCall = page.waitForResponse((response) =>
      response.url().endsWith('/api/billing/razorpay/verify'),
    );
    await page.locator('#e2e-rzp-pay').click();
    expect((await verifyCall).status()).toBe(200);

    await expect(dialog.getByText('Payment successful')).toBeVisible();
    await expect(dialog.getByText('Razorpay · payment verified')).toBeVisible();
    // The invoice the customer keeps carries the gateway's own reference, never a demo stamp.
    await expect(dialog.getByText(`pay_${orderId}`, { exact: true })).toBeVisible();
    await expect(dialog.getByText(/pay_demo/)).toHaveCount(0);
    const reference = `Razorpay · pay_${orderId}`;
    await expect(dialog.getByText(reference)).toBeVisible();
    await dialog.getByRole('button', { name: 'Done' }).click();

    await expect(page.getByRole('cell', { name: reference })).toBeVisible();
  });

  test('a dismissed window leaves nothing booked and the retry opens a fresh order', async ({
    page,
  }) => {
    await signUpOnSubscription(page, GATEWAY_ORIGIN);
    const orderIds = trackOrders(page);
    const dialog = await openPaymentStep(page);
    const sheet = page.locator('#e2e-rzp-sheet');

    await dialog.getByRole('button', { name: /^Pay / }).click();
    await expect(sheet).toBeVisible();
    await page.locator('#e2e-rzp-cancel').click();

    await expect(sheet).toHaveCount(0);
    await expect(page.getByText('Payment window closed')).toBeVisible();
    await expect(dialog.getByText('Payment successful')).toHaveCount(0);
    expect(orderIds).toHaveLength(1);

    await dialog.getByRole('button', { name: /^Pay / }).click();
    await expect(sheet).toBeVisible();
    expect(orderIds).toHaveLength(2);
    expect(orderIds[1]).not.toBe(orderIds[0]);
    expect(await sheet.locator('#e2e-rzp-order').textContent()).toBe(orderIds[1]);

    const verifyCall = page.waitForResponse((response) =>
      response.url().endsWith('/api/billing/razorpay/verify'),
    );
    await page.locator('#e2e-rzp-pay').click();
    expect((await verifyCall).status()).toBe(200);
    await expect(dialog.getByText('Payment successful')).toBeVisible();
  });

  test('a signature from another secret is refused and no invoice is booked', async ({ page }) => {
    await signUpOnSubscription(page, GATEWAY_ORIGIN);
    const dialog = await openPaymentStep(page);

    // Swap the sheet for one that signs with a key the deployment does not hold.
    await page.unroute('**checkout.razorpay.com/v1/checkout.js');
    await page.route('**checkout.razorpay.com/v1/checkout.js', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/javascript',
        body: WRONG_SECRET,
      }),
    );

    await dialog.getByRole('button', { name: /^Pay / }).click();
    const sheet = page.locator('#e2e-rzp-sheet');
    await expect(sheet).toBeVisible();
    const verifyCall = page.waitForResponse((response) =>
      response.url().endsWith('/api/billing/razorpay/verify'),
    );
    await page.locator('#e2e-rzp-pay').click();
    expect((await verifyCall).status()).toBe(400);

    await expect(
      dialog.getByText('The payment could not be completed. No money was taken.'),
    ).toBeVisible();
    await expect(dialog.getByText('Payment successful')).toHaveCount(0);
    await expect(page.getByText('No invoices yet')).toBeVisible();
  });
});

test.describe('a deployment without gateway keys', () => {
  test('the demo checkout still collects its own payment methods', async ({ page }) => {
    await signUpOnSubscription(page, '');
    await expect(page.getByRole('switch', { name: 'Auto-renew' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Payment methods', exact: true })).toBeVisible();

    const dialog = await openPaymentStep(page);
    await expect(dialog.getByText('Demo gateway · no money moves')).toBeVisible();
    await expect(dialog.getByText('Add a new payment method')).toBeVisible();
    await expect(dialog.getByLabel('UPI ID')).toBeVisible();

    await dialog.getByLabel('UPI ID').fill('asha@okhdfc');
    await dialog.getByRole('button', { name: /^Pay / }).click();
    await expect(dialog.getByText('Payment successful')).toBeVisible({ timeout: 20_000 });
  });
});
