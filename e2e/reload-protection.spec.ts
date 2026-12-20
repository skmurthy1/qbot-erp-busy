import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

test.describe.configure({ timeout: 120_000 });

function details() {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    stamp,
    businessName: `Reload P ${stamp}`,
    mobile: `9${String(Date.now()).slice(-9)}`,
    email: `reload-${stamp}@example.in`,
  };
}

async function signUp(page: Page) {
  const data = details();
  await page.goto('/?cloud=1#/erp/signup');
  await page.getByLabel('Business name').fill(data.businessName);
  await page.getByLabel('Owner name').fill('Asha Rao');
  await page.getByLabel('Mobile').fill(data.mobile);
  await page.getByLabel('Email').fill(data.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await page
    .getByRole('button', { name: 'Got it' })
    .click({ timeout: 5_000 })
    .catch(() => {});
  return data;
}

async function openProfile(page: Page) {
  await page.locator('aside').getByRole('link', { name: 'Company profile' }).click();
  await expect(page.getByRole('heading', { name: 'Company profile', level: 1 })).toBeVisible();
}

const isWorkspacePut = (response: { url: () => string; request: () => { method: () => string } }) =>
  response.url().includes('/api/workspace') && response.request().method() === 'PUT';

async function serverCity(page: Page): Promise<string | null> {
  return page.evaluate(async () => {
    const workspace = await (await fetch('/api/workspace')).json();
    return workspace.doc.clients[0]?.city ?? null;
  });
}

async function saveCity(page: Page, city: string) {
  await page.locator('#profile-city').fill(city);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Company profile saved.', { exact: true })).toBeVisible();
}

test('reloading before the cloud write keeps the edit and saves it after boot', async ({ page }) => {
  // A real workspace is past the browser's ~64 KiB keepalive cap, so the pagehide flush cannot
  // land. Mirror that here so the reload genuinely beats every cloud write.
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.keepalive) return Promise.reject(new TypeError('keepalive body too large'));
      return original(input, init);
    };
  });

  const data = await signUp(page);
  await openProfile(page);
  await saveCity(page, 'Belagavi');
  // The browser copy and its unconfirmed marker land 200 ms after the change; the cloud write
  // waits 2.5 s, so a reload right now beats it.
  await page.waitForFunction(
    () => {
      const raw = window.localStorage.getItem('nexora.state.v1');
      return Boolean(raw && raw.includes('Belagavi'));
    },
    undefined,
    { timeout: 5_000 },
  );
  const marker = await page.evaluate(() => window.localStorage.getItem('nexora.cloud.pending.v1'));
  expect(marker, 'the unsynced edit is marked before the reload').toContain('"baseVersion"');

  const putPromise = page.waitForResponse(isWorkspacePut, { timeout: 20_000 });
  await page.reload();
  const put = await putPromise;
  expect(put.status(), 'the kept local copy is pushed after boot').toBe(200);

  await expect(page.locator('#profile-city')).toHaveValue('Belagavi');
  await expect(page.getByRole('button', { name: /Cloud status: Saved \d/ })).toBeVisible({
    timeout: 20_000,
  });
  const remote = await page.evaluate(async () => (await fetch('/api/workspace')).json());
  const client = remote.doc.clients.find(
    (entry: { email?: string }) => entry.email === data.email,
  );
  expect(client?.city).toBe('Belagavi');

  // A second reload reads the saved cloud copy.
  await page.reload();
  await expect(page.locator('#profile-city')).toHaveValue('Belagavi', { timeout: 20_000 });
});

test('a cloud write that failed on the network survives a reload and lands on retry', async ({
  page,
}) => {
  await signUp(page);
  await openProfile(page);

  let failWrite = true;
  await page.route('**/api/workspace', (route) => {
    if (failWrite && route.request().method() === 'PUT') return route.abort('failed');
    return route.continue();
  });

  await saveCity(page, 'Mysuru');
  // The debounced write fails: the browser copy stands and the operator is told why.
  await expect(
    page.getByText('No connection. Changes stay on this device until it returns.'),
  ).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: /Cloud status: Cloud unavailable/ })).toBeVisible();

  failWrite = false;
  await page.unroute('**/api/workspace');
  const putPromise = page.waitForResponse(isWorkspacePut, { timeout: 20_000 });
  await page.reload();
  const put = await putPromise;
  expect(put.status()).toBe(200);

  await expect(page.locator('#profile-city')).toHaveValue('Mysuru');
  await expect(page.getByRole('button', { name: /Cloud status: Saved \d/ })).toBeVisible({
    timeout: 20_000,
  });
  await expect(
    page.getByText('No connection. Changes stay on this device until it returns.'),
  ).toHaveCount(0);
  expect(await serverCity(page)).toBe('Mysuru');
});

test('a reload after another device saved the cloud copy asks which books to keep', async ({
  page,
}) => {
  await signUp(page);
  // Let the signup's own follow-up save land so this tab rests on a steady row version.
  await page.waitForResponse(isWorkspacePut, { timeout: 20_000 });

  // Another device saves the cloud copy, moving the row version on.
  const remoteVersion: number = await page.evaluate(async () => {
    const current = await (await fetch('/api/workspace')).json();
    const doc = structuredClone(current.doc);
    doc.clients[0].city = 'Mysuru';
    const saved = await fetch('/api/workspace', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseVersion: current.version, doc }),
    });
    return (await saved.json()).version;
  });

  await openProfile(page);
  await saveCity(page, 'Belagavi');
  await page.waitForTimeout(900);
  await page.reload();

  // The local copy is kept and the choice is the operator's — never a silent overwrite.
  await expect(page.getByText('Cloud conflict')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(`Another device saved version ${remoteVersion}.`)).toBeVisible();
  await expect(page.locator('#profile-city')).toHaveValue('Belagavi');
  const untouched = await page.evaluate(async () => (await fetch('/api/workspace')).json());
  expect(untouched.version).toBe(remoteVersion);
  expect(untouched.doc.clients[0].city).toBe('Mysuru');

  const putPromise = page.waitForResponse(isWorkspacePut, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Keep mine' }).click();
  expect((await putPromise).status()).toBe(200);
  await expect(page.getByText('Cloud conflict')).toHaveCount(0);
  await expect(page.locator('#profile-city')).toHaveValue('Belagavi');
  expect(await serverCity(page)).toBe('Belagavi');
});
