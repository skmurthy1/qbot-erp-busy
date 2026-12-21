import { describe, expect, it } from 'vitest';
import { routeJsonLd, seoForRoute } from '@/lib/seo';
import { sitePagePath, type Route, type SitePage } from '@/lib/route';
import { HOME_FAQS, PRICING_FAQS } from '@/lib/faq';
import { COMPARE_FAQS, COMPARE_RIVALS } from '@/lib/compare';

const route = (patch: Partial<Route>): Route => ({
  area: 'landing',
  adminTab: 'clients',
  firmTab: 'overview',
  erpScreen: 'dashboard',
  marketingTab: 'overview',
  sitePage: 'home',
  ...patch,
});

const ALL_PAGES: SitePage[] = [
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

describe('seoForRoute', () => {
  it('keeps the marketing page indexable at the apex canonical', () => {
    const seo = seoForRoute(route({ area: 'landing' }));
    expect(seo.robots).toMatch(/^index/);
    expect(seo.canonical).toBe('https://cloudbills.in/');
    expect(seo.title).toContain('CloudBills');
    expect(seo.description.length).toBeGreaterThan(50);
  });

  it('gives each public page its own indexable document', () => {
    const seo = ALL_PAGES.map((sitePage) => seoForRoute(route({ area: 'landing', sitePage })));
    expect(new Set(seo.map((entry) => entry.title)).size).toBe(ALL_PAGES.length);
    expect(new Set(seo.map((entry) => entry.description)).size).toBe(ALL_PAGES.length);
    for (const [index, entry] of seo.entries()) {
      expect(entry.robots).toMatch(/^index/);
      expect(entry.canonical).toBe(`https://cloudbills.in${sitePagePath(ALL_PAGES[index])}`);
      expect(entry.description.length).toBeGreaterThan(50);
    }
  });

  it('keeps every authenticated area out of the index', () => {
    const areas = [
      route({ area: 'erp', erpScreen: 'login' }),
      route({ area: 'erp', erpScreen: 'signup' }),
      route({ area: 'erp', erpScreen: 'dashboard' }),
      route({ area: 'admin' }),
      route({ area: 'firm' }),
      route({ area: 'marketing' }),
    ];
    for (const value of areas) {
      const seo = seoForRoute(value);
      expect(seo.robots).toBe('noindex, nofollow');
      expect(seo.canonical).toBeNull();
    }
  });

  it('gives every area a distinct title and description', () => {
    const routes = [
      route({ area: 'landing' }),
      route({ area: 'erp', erpScreen: 'login' }),
      route({ area: 'erp', erpScreen: 'signup' }),
      route({ area: 'erp', erpScreen: 'dashboard' }),
      route({ area: 'admin' }),
      route({ area: 'firm' }),
      route({ area: 'marketing' }),
    ];
    const seo = routes.map((value) => seoForRoute(value, true));
    expect(new Set(seo.map((entry) => entry.title)).size).toBe(seo.length);
    expect(new Set(seo.map((entry) => entry.description)).size).toBe(seo.length);
  });

  it('calls #/erp a sign-in page until a session exists', () => {
    const signedOut = seoForRoute(route({ area: 'erp', erpScreen: 'dashboard' }), false);
    const signedIn = seoForRoute(route({ area: 'erp', erpScreen: 'dashboard' }), true);
    expect(signedOut.title).toBe('Sign in · CloudBills');
    expect(signedIn.title).toBe('Workspace · CloudBills');
  });
});

interface GraphNode {
  '@type': string;
  [key: string]: unknown;
}

function graphFor(r: Route): GraphNode[] {
  const raw = routeJsonLd(r);
  expect(raw).toBeTruthy();
  const parsed = JSON.parse(raw as string) as { '@context': string; '@graph': GraphNode[] };
  expect(parsed['@context']).toBe('https://schema.org');
  return parsed['@graph'];
}

describe('routeJsonLd', () => {
  it('returns null for the app areas and the legal documents', () => {
    expect(routeJsonLd(route({ area: 'erp', erpScreen: 'login' }))).toBeNull();
    expect(routeJsonLd(route({ area: 'admin' }))).toBeNull();
    expect(routeJsonLd(route({ area: 'firm' }))).toBeNull();
    expect(routeJsonLd(route({ area: 'marketing' }))).toBeNull();
    // Legal documents are single documents with no FAQ or trail of their own.
    expect(routeJsonLd(route({ area: 'landing', sitePage: 'privacy' }))).toBeNull();
    expect(routeJsonLd(route({ area: 'landing', sitePage: 'terms' }))).toBeNull();
    expect(routeJsonLd(route({ area: 'landing', sitePage: 'refund' }))).toBeNull();
  });

  it('adds a BreadcrumbList and the home FAQ page on the home page', () => {
    const graph = graphFor(route({ area: 'landing', sitePage: 'home' }));
    const crumbs = graph.find((node) => node['@type'] === 'BreadcrumbList');
    expect(crumbs).toBeTruthy();
    const faq = graph.find((node) => node['@type'] === 'FAQPage') as
      | (GraphNode & { mainEntity: { name: string }[] })
      | undefined;
    expect(faq?.mainEntity).toHaveLength(HOME_FAQS.length);
    expect(faq?.mainEntity[0].name).toBe(HOME_FAQS[0].q);
  });

  it('adds the pricing FAQ page on pricing', () => {
    const graph = graphFor(route({ area: 'landing', sitePage: 'pricing' }));
    const faq = graph.find((node) => node['@type'] === 'FAQPage') as
      | (GraphNode & { mainEntity: unknown[] })
      | undefined;
    expect(faq?.mainEntity).toHaveLength(PRICING_FAQS.length);
    const crumbs = graph.find((node) => node['@type'] === 'BreadcrumbList') as
      | (GraphNode & { itemListElement: { name: string }[] })
      | undefined;
    expect(crumbs?.itemListElement.map((item) => item.name)).toEqual(['CloudBills', 'Pricing']);
  });

  it('gives each comparison page a three-level breadcrumb and its own FAQ', () => {
    for (const rival of COMPARE_RIVALS) {
      const graph = graphFor(route({ area: 'landing', sitePage: rival.sitePage }));
      const crumbs = graph.find((node) => node['@type'] === 'BreadcrumbList') as
        | (GraphNode & { itemListElement: { name: string }[] })
        | undefined;
      expect(crumbs?.itemListElement.map((item) => item.name)).toEqual([
        'CloudBills',
        'Compare',
        rival.name,
      ]);
      const faq = graph.find((node) => node['@type'] === 'FAQPage') as
        | (GraphNode & { mainEntity: unknown[] })
        | undefined;
      expect(faq?.mainEntity).toHaveLength(rival.faqs.length);
    }
  });

  it('gives the comparison hub the shared comparison FAQ', () => {
    const graph = graphFor(route({ area: 'landing', sitePage: 'compare' }));
    const faq = graph.find((node) => node['@type'] === 'FAQPage') as
      | (GraphNode & { mainEntity: unknown[] })
      | undefined;
    expect(faq?.mainEntity).toHaveLength(COMPARE_FAQS.length);
  });

  it('uses the real page path in every breadcrumb item URL', () => {
    const graph = graphFor(route({ area: 'landing', sitePage: 'compare-busy' }));
    const crumbs = graph.find((node) => node['@type'] === 'BreadcrumbList') as
      | (GraphNode & { itemListElement: { item: string }[] })
      | undefined;
    expect(crumbs?.itemListElement.map((item) => item.item)).toEqual([
      'https://cloudbills.in/',
      'https://cloudbills.in/compare',
      'https://cloudbills.in/compare/busy',
    ]);
  });
});
