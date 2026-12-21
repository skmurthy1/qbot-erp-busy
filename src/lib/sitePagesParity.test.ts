import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sitePagePath, type Route, type SitePage } from '@/lib/route';
import { routeJsonLd, seoForRoute } from '@/lib/seo';

const PAGES: SitePage[] = [
  'home',
  'product',
  'demo',
  'pricing',
  'portals',
  'privacy',
  'compare',
  'compare-tally',
  'compare-busy',
  'compare-zoho-books',
  'compare-vyapar',
  'compare-mybillbook',
  'about',
  'terms',
  'refund',
];

function routeFor(sitePage: SitePage): Route {
  return {
    area: 'landing',
    sitePage,
    adminTab: 'clients',
    firmTab: 'overview',
    erpScreen: 'login',
    marketingTab: 'overview',
  };
}

// The server reads this file to give non-JS crawlers each page's own head and FAQ
// schema before the app boots. It is generated from the SEO table; this keeps it in step.
test('server/site-pages.json matches the client SEO table for every public page', () => {
  const shipped = JSON.parse(
    readFileSync(join(process.cwd(), 'server', 'site-pages.json'), 'utf8'),
  ) as Record<string, unknown>;
  const expected: Record<string, unknown> = {};
  for (const page of PAGES) {
    const route = routeFor(page);
    const seo = seoForRoute(route);
    expected[sitePagePath(page)] = {
      title: seo.title,
      description: seo.description,
      canonical: seo.canonical,
      ld: routeJsonLd(route),
    };
  }
  expect(shipped).toEqual(expected);
});
