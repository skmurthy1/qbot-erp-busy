import { describe, expect, it } from 'vitest';
import { parseRoute, toHash } from './route';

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

  it('defaults erp to the dashboard screen', () => {
    expect(parseRoute('#/erp').erpScreen).toBe('dashboard');
  });

  it('parses admin tabs and defaults unknown tabs', () => {
    expect(parseRoute('#/admin/pricing').adminTab).toBe('pricing');
    expect(parseRoute('#/admin/cafirms').adminTab).toBe('cafirms');
    expect(parseRoute('#/admin/nope').adminTab).toBe('clients');
  });

  it('parses CA firm tabs and defaults unknown tabs', () => {
    const route = parseRoute('#/firm/clients');
    expect(route.area).toBe('firm');
    expect(route.firmTab).toBe('clients');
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
  });

  it('round-trips marketing routes', () => {
    const hash = '#/marketing/strategy';
    expect(toHash(parseRoute(hash))).toBe(hash);
  });
});
