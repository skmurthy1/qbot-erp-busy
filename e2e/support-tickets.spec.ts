import { expect, test, type Page } from '@playwright/test';
import { sealConsolePin } from '../src/lib/credentials';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';
const TEST_PIN = '4826';
const SUPER_ADMIN = 'superadmin@cloudbills.in';
const JPEG_PREFIX = 'data:image/jpeg;base64,';

test.describe.configure({ timeout: 180_000 });

function details() {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    stamp,
    businessName: `Ticket Co ${stamp}`,
    mobile: `9${String(Date.now()).slice(-9)}`,
    email: `ticket-${stamp}@example.in`,
  };
}

async function signUp(page: Page, email?: string) {
  const data = details();
  const account = email ?? data.email;
  await page.goto('/?cloud=1#/erp/signup');
  await page.getByLabel('Business name').fill(data.businessName);
  await page.getByLabel('Owner name').fill('Asha Rao');
  await page.getByLabel('Mobile').fill(data.mobile);
  await page.getByLabel('Email').fill(account);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  const cloudStatus = page.getByRole('button', { name: /^Cloud status:/ });
  await cloudStatus.click();
  await expect(page.getByText(/Saved \d|Cloud copy active/)).toBeVisible({ timeout: 20_000 });
  await cloudStatus.click();
  await page.getByRole('button', { name: 'Got it' }).click({ timeout: 15_000 }).catch(() => {});
  return { ...data, account };
}

async function paintInvoicePng(page: Page): Promise<string> {
  return page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 720;
    canvas.height = 405;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas 2d unavailable');
    context.fillStyle = '#143a5a';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#ffffff';
    context.font = 'bold 30px sans-serif';
    context.fillText('Tax Invoice INV-2026-0714', 36, 92);
    context.font = '22px sans-serif';
    context.fillText('IGST 18% shown for a Maharashtra buyer', 36, 152);
    context.fillStyle = '#ffd166';
    context.fillRect(36, 210, 420, 96);
    return canvas.toDataURL('image/png').split(',')[1] ?? '';
  });
}

test('a client attaches a screenshot to a ticket and the super admin sees it', async ({
  page,
  browser,
}) => {
  const client = await signUp(page);
  const subject = `July invoice IGST wrong ${client.stamp}`;

  await page.locator('aside').getByRole('button', { name: /Support tickets/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Support tickets' })).toBeVisible();
  await dialog.getByRole('button', { name: 'New ticket' }).click();

  await page.locator('#ticket-subject').fill(subject);
  await page.locator('#ticket-description').fill(
    'The July invoice charges IGST even though the buyer is in Maharashtra. Screenshot attached.',
  );

  const pngBase64 = await paintInvoicePng(page);
  await page.locator('#ticket-screenshots').setInputFiles({
    name: 'july-invoice.png',
    mimeType: 'image/png',
    buffer: Buffer.from(pngBase64, 'base64'),
  });

  const pending = dialog.getByRole('list', { name: 'Attached screenshots' });
  const pendingThumb = pending.getByRole('button', { name: 'View screenshot july-invoice.jpg' });
  await expect(pendingThumb).toBeVisible();
  await expect(dialog.getByText(/up to 1/)).toBeVisible();
  expect((await pendingThumb.locator('img').getAttribute('src'))?.startsWith(JPEG_PREFIX)).toBe(true);

  await dialog.getByRole('button', { name: 'Raise ticket' }).click();
  await expect(dialog.getByRole('heading', { name: 'Ticket detail' })).toBeVisible();

  const clientThumb = dialog.getByRole('button', { name: 'View screenshot july-invoice.jpg' });
  await expect(clientThumb).toBeVisible();
  expect((await clientThumb.locator('img').getAttribute('src'))?.startsWith(JPEG_PREFIX)).toBe(true);

  await clientThumb.click();
  const lightboxImage = page.locator('[data-lightbox-image]');
  await expect(lightboxImage).toBeVisible();
  expect((await lightboxImage.getAttribute('src'))?.startsWith(JPEG_PREFIX)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(lightboxImage).toHaveCount(0);
  await expect(dialog.getByRole('heading', { name: 'Ticket detail' })).toBeVisible();

  // The workspace save carries the compressed screenshot to the server.
  await expect
    .poll(
      async () =>
        page.evaluate(async () => {
          const ws = await (await fetch('/api/workspace')).json();
          const ticket = ws?.doc?.tickets?.[0];
          const shot = ticket?.messages?.[0]?.attachments?.[0];
          return {
            subject: ticket?.subject ?? null,
            shot: typeof shot?.dataUrl === 'string' ? shot.dataUrl.slice(0, 23) : null,
          };
        }),
      { timeout: 20_000 },
    )
    .toEqual({ subject, shot: JPEG_PREFIX });

  // A plain client account is refused by the super-admin endpoint.
  const denied = await page.evaluate(async () => (await fetch('/api/admin/tickets')).status);
  expect(denied).toBe(403);

  // Second account: the allowlisted super admin, with a known console PIN in its workspace.
  const adminContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  await signUp(adminPage, SUPER_ADMIN);
  const { adminPinDigest } = sealConsolePin(TEST_PIN);
  await adminPage.evaluate(
    async ({ digest }) => {
      const headers = { 'content-type': 'application/json' };
      const ws = await (await fetch('/api/workspace')).json();
      const doc = ws.doc;
      doc.settings.adminPinDigest = digest;
      const res = await fetch('/api/workspace', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ baseVersion: ws.version, doc }),
      });
      if (!res.ok) throw new Error(`workspace PUT failed: ${res.status}`);
      const raw = window.localStorage.getItem('nexora.state.v1');
      if (raw) {
        const state = JSON.parse(raw);
        state.settings.adminPinDigest = digest;
        window.localStorage.setItem('nexora.state.v1', JSON.stringify(state));
      }
    },
    { digest: adminPinDigest },
  );

  await adminPage.goto('/?cloud=1&admin=1#/admin/tickets');
  await adminPage.locator('#admin-pin').fill(TEST_PIN);
  await expect(
    adminPage.getByRole('heading', { name: 'Support tickets', level: 1 }),
  ).toBeVisible({ timeout: 15_000 });

  const section = adminPage.getByRole('region', { name: 'Support tickets' });
  const row = section.getByRole('button', { name: new RegExp(subject) });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(row).toContainText(client.account);
  await expect(row).toContainText('2 messages · 1 screenshot');
  await row.click();

  const detail = section.locator('article');
  await expect(detail.getByRole('heading', { name: subject })).toBeVisible();
  await expect(detail.locator('dd', { hasText: client.account })).toBeVisible();

  const adminThumb = detail.getByRole('button', { name: 'View screenshot july-invoice.jpg' });
  await expect(adminThumb).toBeVisible();
  expect((await adminThumb.locator('img').getAttribute('src'))?.startsWith(JPEG_PREFIX)).toBe(true);
  await adminThumb.click();
  const adminLightbox = adminPage.locator('[data-lightbox-image]');
  await expect(adminLightbox).toBeVisible();
  expect((await adminLightbox.getAttribute('src'))?.startsWith(JPEG_PREFIX)).toBe(true);
  await adminPage.keyboard.press('Escape');
  await expect(adminLightbox).toHaveCount(0);

  await adminContext.close();
});
