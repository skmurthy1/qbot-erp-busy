import { expect, test } from '@playwright/test';

const APEX = 'https://cloudbills.in/';

test('the marketing page carries one canonical, an indexable robots tag and valid JSON-LD', async ({
  page,
}) => {
  const response = await page.goto('/');
  expect(response?.status()).toBe(200);

  await expect(page).toHaveTitle(/CloudBills/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', APEX);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /^index/);
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /GST/);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
    'content',
    /og-image\.png$/,
  );

  await expect(page.locator('h1')).toHaveCount(1);
  expect(await page.locator('html').getAttribute('lang')).toBe('en');

  const source = await page.locator('script[type="application/ld+json"]').textContent();
  const graph = JSON.parse(source ?? '{}')['@graph'] as { '@type': string; offers?: unknown[] }[];
  const types = graph.map((node) => node['@type']);
  expect(types).toEqual(expect.arrayContaining(['Organization', 'WebSite', 'SoftwareApplication']));
  expect(graph.find((node) => node['@type'] === 'SoftwareApplication')?.offers).toHaveLength(4);

  const missingAlt = await page.locator('img:not([alt])').count();
  expect(missingAlt).toBe(0);
});

test('each public page is served at a real URL with its own head', async ({ page, request }) => {
  const pages = [
    { path: '/product', canonical: `${APEX}product`, title: /Product · Every screen/ },
    { path: '/demo', canonical: `${APEX}demo`, title: /Demo · Watch the ledger/ },
    { path: '/pricing', canonical: `${APEX}pricing`, title: /Pricing · Plans/ },
    { path: '/portals', canonical: `${APEX}portals`, title: /Portals · Client and CA firm/ },
    { path: '/privacy', canonical: `${APEX}privacy`, title: /Privacy policy · CloudBills/ },
  ];

  for (const entry of pages) {
    const response = await request.get(entry.path);
    expect(response.status(), `${entry.path} should answer 200`).toBe(200);

    await page.goto(entry.path);
    await expect(page).toHaveTitle(entry.title);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', entry.canonical);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /^index/);
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', entry.canonical);
    await expect(page.locator('h1')).toHaveCount(1);
  }
});

test('an unknown path answers 404 instead of the marketing page', async ({ page }) => {
  const response = await page.goto('/pricing-2025');
  expect(response?.status()).toBe(404);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(page.locator('h1')).toContainText('not in the book');
});

test('workspace routes flip the head to noindex', async ({ page }) => {
  await page.goto('/#/erp');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    'content',
    'noindex, nofollow',
  );
  await expect(page).toHaveTitle(/Sign in · CloudBills/);
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
  await expect(page.locator('main')).toHaveCount(1);
  await expect(page.locator('h1')).toHaveCount(1);
});
test('the document is compressed and carries the security headers', async ({ request }) => {
  const response = await request.get('/', { headers: { 'accept-encoding': 'gzip' } });
  const headers = response.headers();
  expect(response.status()).toBe(200);
  expect(headers['content-encoding']).toBe('gzip');
  expect(headers['strict-transport-security']).toContain('max-age=31536000');
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect(headers['permissions-policy']).toContain('camera=()');
  expect(headers['content-security-policy']).toContain("default-src 'self'");

  const index = await request.get('/index.html', { maxRedirects: 0 });
  expect(index.status()).toBe(301);
  expect(index.headers().location).toBe('/');
});
