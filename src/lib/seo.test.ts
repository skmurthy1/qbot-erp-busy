import { describe, expect, it } from 'vitest';
import { seoForRoute } from '@/lib/seo';
import type { Route, SitePage } from '@/lib/route';

const route = (patch: Partial<Route>): Route => ({
  area: 'landing',
  adminTab: 'clients',
  firmTab: 'overview',
  erpScreen: 'dashboard',
  marketingTab: 'overview',
  sitePage: 'home',
  ...patch,
});

describe('seoForRoute', () => {
  it('keeps the marketing page indexable at the apex canonical', () => {
    const seo = seoForRoute(route({ area: 'landing' }));
    expect(seo.robots).toMatch(/^index/);
    expect(seo.canonical).toBe('https://cloudbills.in/');
    expect(seo.title).toContain('CloudBills');
    expect(seo.description.length).toBeGreaterThan(50);
  });

  it('gives each public page its own indexable document', () => {
    const pages: SitePage[] = ['home', 'product', 'demo', 'pricing', 'portals', 'privacy'];
    const seo = pages.map((sitePage) => seoForRoute(route({ area: 'landing', sitePage })));
    expect(new Set(seo.map((entry) => entry.title)).size).toBe(pages.length);
    expect(new Set(seo.map((entry) => entry.description)).size).toBe(pages.length);
    for (const [index, entry] of seo.entries()) {
      expect(entry.robots).toMatch(/^index/);
      const path = pages[index] === 'home' ? '/' : `/${pages[index]}`;
      expect(entry.canonical).toBe(`https://cloudbills.in${path}`);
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
