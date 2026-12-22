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

  const sources = await page.locator('script[type="application/ld+json"]').allTextContents();
  const graph = sources.flatMap(
    (source) =>
      (JSON.parse(source)['@graph'] ?? []) as {
        '@type': string;
        offers?: unknown[];
        featureList?: unknown[];
      }[],
  );
  const types = graph.map((node) => node['@type']);
  expect(types).toEqual(
    expect.arrayContaining([
      'Organization',
      'WebSite',
      'SoftwareApplication',
      'BreadcrumbList',
      'FAQPage',
    ]),
  );
  const software = graph.find((node) => node['@type'] === 'SoftwareApplication');
  expect(software?.offers).toHaveLength(4);
  expect(software?.featureList?.length).toBeGreaterThanOrEqual(5);

  const missingAlt = await page.locator('img:not([alt])').count();
  expect(missingAlt).toBe(0);
});

test('each public page is served at a real URL with its own head', async ({ page, request }) => {
  const pages = [
    { path: '/product', canonical: `${APEX}product`, title: /Product · Every screen/ },
    { path: '/demo', canonical: `${APEX}demo`, title: /Demo · Watch the ledger/ },
    { path: '/pricing', canonical: `${APEX}pricing`, title: /Pricing · CloudBills plans/ },
    { path: '/portals', canonical: `${APEX}portals`, title: /Portals · One sign-in/ },
    { path: '/compare', canonical: `${APEX}compare`, title: /CloudBills vs TallyPrime, BUSY, Zoho Books/ },
    { path: '/compare/tally', canonical: `${APEX}compare/tally`, title: /CloudBills vs TallyPrime/ },
    { path: '/compare/busy', canonical: `${APEX}compare/busy`, title: /CloudBills vs BUSY/ },
    { path: '/compare/zoho-books', canonical: `${APEX}compare/zoho-books`, title: /CloudBills vs Zoho Books/ },
    { path: '/compare/vyapar', canonical: `${APEX}compare/vyapar`, title: /CloudBills vs Vyapar/ },
    { path: '/compare/mybillbook', canonical: `${APEX}compare/mybillbook`, title: /CloudBills vs myBillBook/ },
    { path: '/about', canonical: `${APEX}about`, title: /About CloudBills · Built by Nexora Softwares/ },
    { path: '/privacy', canonical: `${APEX}privacy`, title: /Privacy policy · CloudBills/ },
    { path: '/terms', canonical: `${APEX}terms`, title: /Terms of service · CloudBills/ },
    { path: '/refund', canonical: `${APEX}refund`, title: /Cancellation & refund policy · CloudBills/ },
  ];

  for (const entry of pages) {
    const response = await request.get(entry.path);
    expect(response.status(), `${entry.path} should answer 200`).toBe(200);
    const raw = await response.text();
    expect(raw, `${entry.path} raw canonical`).toContain(
      `<link rel="canonical" href="${entry.canonical}"`,
    );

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

test('a comparison page carries its own breadcrumb, FAQ schema and honest sections', async ({
  page,
  request,
}) => {
  const response = await page.goto('/compare/busy');
  expect(response?.status()).toBe(200);
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('h1')).toHaveText('CloudBills vs BUSY');
  await expect(page.getByText('Where each product is the better choice.')).toBeVisible();
  await expect(page.getByText('The three-year cost').first()).toBeVisible();

  const sources = await page.locator('script[type="application/ld+json"]').allTextContents();
  const graph = sources.flatMap((source) => JSON.parse(source)['@graph'] ?? []);
  const faq = graph.find((node: { '@type': string }) => node['@type'] === 'FAQPage');
  const crumbs = graph.find((node: { '@type': string }) => node['@type'] === 'BreadcrumbList');
  expect(faq?.mainEntity?.length).toBeGreaterThanOrEqual(3);
  expect(crumbs?.itemListElement?.map((item: { item: string }) => item.item)).toEqual([
    'https://cloudbills.in/',
    'https://cloudbills.in/compare',
    'https://cloudbills.in/compare/busy',
  ]);

  const raw = await (await request.get('/compare/busy')).text();
  expect(raw).toContain('<title>CloudBills vs BUSY — honest comparison &amp; price check</title>');
  expect(raw).toContain('data-route-ld');
  expect(raw).toContain('"@type":"FAQPage"');
});

test('llms.txt, robots.txt and the sitemap expose the new public pages', async ({ request }) => {
  const llms = await request.get('/llms.txt');
  expect(llms.status()).toBe(200);
  expect(llms.headers()['content-type']).toContain('text/plain');
  const llmsBody = await llms.text();
  expect(llmsBody).toContain('# CloudBills');
  expect(llmsBody).toContain('https://cloudbills.in/compare/tally');

  const robots = await request.get('/robots.txt');
  const robotsBody = await robots.text();
  expect(robotsBody).toContain('GPTBot');
  expect(robotsBody).toContain('Sitemap: https://cloudbills.in/sitemap.xml');

  const sitemap = await request.get('/sitemap.xml');
  const sitemapBody = await sitemap.text();
  for (const loc of [
    'https://cloudbills.in/compare',
    'https://cloudbills.in/compare/tally',
    'https://cloudbills.in/compare/busy',
    'https://cloudbills.in/compare/zoho-books',
    'https://cloudbills.in/compare/vyapar',
    'https://cloudbills.in/compare/mybillbook',
    'https://cloudbills.in/about',
    'https://cloudbills.in/terms',
    'https://cloudbills.in/refund',
  ]) {
    expect(sitemapBody).toContain(`<loc>${loc}</loc>`);
  }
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

// A payment-gateway review looks for the three documents and the business identity on the site.
test('the footer carries the business identity and every policy link', async ({ page }) => {
  await page.goto('/');
  const footer = page.locator('footer');
  await footer.scrollIntoViewIfNeeded();

  await expect(footer.getByText('cs@cloudbills.in')).toBeVisible();
  await expect(footer.getByText('+91 88805 22522')).toBeVisible();
  await expect(footer.getByText('K Channasandra Main Rd')).toBeVisible();
  await expect(footer.getByText('GSTIN 29AOYPM2785A2ZD')).toBeVisible();

  for (const [href, label] of [
    ['/terms', 'Terms of service'],
    ['/refund', 'Refund & cancellation'],
    ['/privacy', 'Privacy policy'],
    ['/about#about-support', 'Contact'],
  ]) {
    await expect(footer.locator(`a[href="${href}"]`)).toHaveText(label);
  }
});

test('the pricing page puts the three policies under the plan buttons', async ({ page }) => {
  await page.goto('/pricing');
  await expect(page.locator('h1')).toHaveCount(1);

  const pricing = page.locator('#pricing');
  await expect(pricing.locator('a[href="/terms"]')).toHaveText('Terms of service');
  await expect(pricing.locator('a[href="/refund"]')).toHaveText('Refund & cancellation policy');
  await expect(pricing.locator('a[href="/privacy"]')).toHaveText('Privacy policy');
  await expect(pricing.getByText('no card is charged automatically')).toBeVisible();

  // A gateway reviewer must see the policies before the checkout links, on this page.
  const hrefs = await pricing.locator('a').evaluateAll((links) =>
    links.map((link) => link.getAttribute('href')),
  );
  expect(hrefs.slice(0, 2)).toEqual(['/#/erp/signup', '/#/erp/signup']);
  expect([...hrefs.slice(2)].sort()).toEqual(['/privacy', '/refund', '/terms']);
});

test('each policy document publishes the contact block and links its siblings', async ({
  page,
}) => {
  for (const [path, h1, sections] of [
    ['/terms', 'Terms of service', 15],
    ['/refund', 'Cancellation & refund policy', 12],
  ] as const) {
    await page.goto(path);
    await expect(page.locator('h1')).toHaveText(h1);
    await expect(page.locator('main section[id] h2')).toHaveCount(sections);

    const main = page.locator('main');
    await expect(main.getByText('K Channasandra Main Rd').first()).toBeVisible();
    expect(await main.locator('a[href="mailto:cs@cloudbills.in"]').count()).toBeGreaterThan(0);
    expect(await main.locator('a[href="tel:+918880522522"]').count()).toBeGreaterThan(0);
    await expect(main.locator('a[href="/privacy"]')).toHaveCount(1);
    await expect(
      main.locator(`a[href="${path === '/terms' ? '/refund' : '/terms'}"]`),
    ).toHaveCount(1);
  }
});

// The marketing pages are a public shopfront: no workspace chrome over their buttons, and
// each primary call to action opens the free-trial signup rather than a sign-in wall.
test('public pages carry no workspace chrome and the hero opens the signup', async ({
  page,
}) => {
  await page.goto('/?cloud=1');
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^Cloud status:/ })).toHaveCount(0);

  const heroPrimary = page.locator('main a', { hasText: 'Start the free trial' }).first();
  await expect(heroPrimary).toHaveAttribute('href', '/#/erp/signup');

  for (const path of ['/', '/demo', '/pricing', '/product', '/compare/tally', '/about']) {
    await page.goto(`${path}?cloud=1`);
    const gated = await page.locator('a[href="/#/erp"], a[href="#/erp"]').count();
    expect(gated, `${path} links straight to the gated workspace`).toBe(0);
    expect(
      await page.getByRole('button', { name: /^Cloud status:/ }).count(),
      `${path} shows the cloud badge`,
    ).toBe(0);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('header a[href="/#/erp/login"]:visible').first()).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  const leadingDot = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('div.flex-wrap')].filter(
      (row) => row.querySelector('kbd') && [...row.children].every((chip) => chip.querySelector('kbd')),
    );
    return rows.reduce(
      (count, row) =>
        count + [...row.children].filter((chip) => chip.firstElementChild?.tagName !== 'KBD').length,
      0,
    );
  });
  expect(leadingDot, 'every shortcut chip starts with its key').toBe(0);
});
