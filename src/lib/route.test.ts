import { describe, expect, it } from 'vitest';
import {
  parseRoute,
  resolveRoute,
  sitePageForPath,
  sitePagePath,
  toHash,
} from './route';

describe('parseRoute', () => {
  it('treats empty and root hashes as landing', () => {
    expect(parseRoute('').area).toBe('landing');
    expect(parseRoute('#/').area).toBe('landing');
  });

  it('parses erp screens', () => {
    const route = parseRoute('#/erp/voucher');
    expect(route.area).toBe('erp');
    expect(route.erpScreen).toBe('voucher');
  });

  it('parses the reports and backup screens', () => {
    expect(parseRoute('#/erp/reports').erpScreen).toBe('reports');
    expect(parseRoute('#/erp/backup').erpScreen).toBe('backup');
    expect(toHash({ area: 'erp', erpScreen: 'backup' })).toBe('#/erp/backup');
  });

  it('parses the profit & loss and balance sheet entries', () => {
    expect(parseRoute('#/erp/profit-loss').erpScreen).toBe('profit-loss');
    expect(parseRoute('#/erp/balance-sheet').erpScreen).toBe('balance-sheet');
    expect(toHash({ area: 'erp', erpScreen: 'profit-loss' })).toBe('#/erp/profit-loss');
  });

  it('defaults erp to the dashboard screen', () => {
    expect(parseRoute('#/erp').erpScreen).toBe('dashboard');
  });

  it('parses admin tabs and defaults unknown tabs', () => {
    expect(parseRoute('#/admin/pricing').adminTab).toBe('pricing');
    expect(parseRoute('#/admin/cafirms').adminTab).toBe('cafirms');
    expect(parseRoute('#/admin/tickets').adminTab).toBe('tickets');
    expect(parseRoute('#/admin/nope').adminTab).toBe('clients');
  });

  it('parses CA firm tabs and defaults unknown tabs', () => {
    const route = parseRoute('#/firm/clients');
    expect(route.area).toBe('firm');
    expect(route.firmTab).toBe('clients');
    expect(parseRoute('#/firm/backup').firmTab).toBe('backup');
    expect(parseRoute('#/firm/nope').firmTab).toBe('overview');
    expect(parseRoute('#/firm').firmTab).toBe('overview');
  });

  it('parses marketing tabs and defaults unknown tabs', () => {
    expect(parseRoute('#/marketing/calendar').area).toBe('marketing');
    expect(parseRoute('#/marketing/calendar').marketingTab).toBe('calendar');
    expect(parseRoute('#/marketing/nope').marketingTab).toBe('overview');
    expect(parseRoute('#/marketing').marketingTab).toBe('overview');
  });

  it('falls back to landing for unknown areas', () => {
    expect(parseRoute('#/unknown').area).toBe('landing');
  });
});

describe('public site pages', () => {
  it('maps each page to a real path', () => {
    expect(sitePagePath('home')).toBe('/');
    expect(sitePagePath('product')).toBe('/product');
    expect(sitePagePath('demo')).toBe('/demo');
    expect(sitePagePath('pricing')).toBe('/pricing');
    expect(sitePagePath('portals')).toBe('/portals');
    expect(sitePagePath('privacy')).toBe('/privacy');
    expect(sitePagePath('compare')).toBe('/compare');
    expect(sitePagePath('compare-tally')).toBe('/compare/tally');
    expect(sitePagePath('compare-busy')).toBe('/compare/busy');
    expect(sitePagePath('compare-zoho-books')).toBe('/compare/zoho-books');
    expect(sitePagePath('compare-vyapar')).toBe('/compare/vyapar');
    expect(sitePagePath('compare-mybillbook')).toBe('/compare/mybillbook');
    expect(sitePagePath('about')).toBe('/about');
    expect(sitePagePath('terms')).toBe('/terms');
    expect(sitePagePath('refund')).toBe('/refund');
  });

  it('recognises page paths, tolerating a trailing slash', () => {
    expect(sitePageForPath('/product')).toBe('product');
    expect(sitePageForPath('/pricing/')).toBe('pricing');
    expect(sitePageForPath('/privacy')).toBe('privacy');
    expect(sitePageForPath('/compare')).toBe('compare');
    expect(sitePageForPath('/compare/tally')).toBe('compare-tally');
    expect(sitePageForPath('/compare/tally/')).toBe('compare-tally');
    expect(sitePageForPath('/compare/zoho-books')).toBe('compare-zoho-books');
    expect(sitePageForPath('/about')).toBe('about');
    expect(sitePageForPath('/terms')).toBe('terms');
    expect(sitePageForPath('/refund/')).toBe('refund');
    expect(sitePageForPath('/')).toBe('home');
    expect(sitePageForPath('/sitemap.xml')).toBeNull();
    expect(sitePageForPath('/compare/unknown')).toBeNull();
    expect(sitePageForPath('/nope')).toBeNull();
  });

  it('resolves a page path to the landing area with its sitePage', () => {
    const route = resolveRoute('/demo', '');
    expect(route.area).toBe('landing');
    expect(route.sitePage).toBe('demo');
  });

  it('keeps an app hash ahead of the page path', () => {
    const route = resolveRoute('/product', '#/erp/login');
    expect(route.area).toBe('erp');
    expect(route.erpScreen).toBe('login');
  });

  it('treats /admin as the admin area and unknown paths as home', () => {
    expect(resolveRoute('/admin', '').area).toBe('admin');
    expect(resolveRoute('/admin/', '').area).toBe('admin');
    const unknown = resolveRoute('/nope', '');
    expect(unknown.area).toBe('landing');
    expect(unknown.sitePage).toBe('home');
  });
});

describe('toHash', () => {
  it('builds hashes for every area', () => {
    expect(toHash({ area: 'landing' })).toBe('#/');
    expect(toHash({ area: 'admin', adminTab: 'automation' })).toBe(
      '#/admin/automation',
    );
    expect(toHash({ area: 'erp', erpScreen: 'ledgers' })).toBe('#/erp/ledgers');
    expect(toHash({ area: 'firm', firmTab: 'users' })).toBe('#/firm/users');
    expect(toHash({ area: 'marketing', marketingTab: 'assets' })).toBe('#/marketing/assets');
  });

  it('round-trips admin routes', () => {
    const hash = '#/admin/subscriptions';
    expect(toHash(parseRoute(hash))).toBe(hash);
    expect(toHash(parseRoute('#/admin/tickets'))).toBe('#/admin/tickets');
  });

  it('round-trips marketing routes', () => {
    const hash = '#/marketing/strategy';
    expect(toHash(parseRoute(hash))).toBe(hash);
  });
});
