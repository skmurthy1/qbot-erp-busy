import { describe, expect, it } from 'vitest';
import { COMPARE_FAQS, COMPARE_RIVALS, compareRivalForPage, otherRivals } from './compare';
import { sitePagePath } from './route';

describe('comparison data', () => {
  it('covers the five rivals with unique slugs and site pages', () => {
    expect(COMPARE_RIVALS.map((r) => r.slug)).toEqual([
      'tally',
      'busy',
      'zoho-books',
      'vyapar',
      'mybillbook',
    ]);
    const pages = COMPARE_RIVALS.map((r) => r.sitePage);
    expect(new Set(pages).size).toBe(COMPARE_RIVALS.length);
    for (const rival of COMPARE_RIVALS) {
      expect(sitePagePath(rival.sitePage)).toBe(`/compare/${rival.slug}`);
    }
  });

  it('gives every rival a sourced, dated, honest comparison', () => {
    for (const rival of COMPARE_RIVALS) {
      expect(rival.rows.length).toBeGreaterThanOrEqual(8);
      expect(rival.faqs.length).toBeGreaterThanOrEqual(3);
      expect(rival.rivalBestFor.length).toBeGreaterThanOrEqual(2);
      expect(rival.cloudbillsBestFor.length).toBeGreaterThanOrEqual(2);
      expect(rival.threeYear.length).toBeGreaterThanOrEqual(2);
      expect(rival.rivalPrices.length).toBeGreaterThanOrEqual(2);
      expect(rival.cloudbillsPrices.length).toBeGreaterThanOrEqual(2);
      expect(rival.migration.length).toBeGreaterThanOrEqual(2);
      expect(rival.sources.length).toBeGreaterThanOrEqual(1);
      expect(rival.pricesChecked).toMatch(/2026/);
      expect(rival.priceBasis.length).toBeGreaterThan(40);
      expect(rival.pricingUrl).toMatch(/^https:\/\//);
      for (const row of rival.rows) {
        expect(row.label.length).toBeGreaterThan(0);
        expect(row.cloudbills.length).toBeGreaterThan(0);
        expect(row.rival.length).toBeGreaterThan(0);
      }
    }
  });

  it('always states that CloudBills does not connect to the GST portal or IRP', () => {
    const portalRow = COMPARE_RIVALS[0].rows.find((r) => r.label === 'GST returns');
    expect(portalRow?.cloudbills).toMatch(/No direct portal submission/);
    const eInvoiceRow = COMPARE_RIVALS[0].rows.find((r) => r.label === 'e-Invoicing & e-Way bills');
    expect(eInvoiceRow?.cloudbills).toMatch(/No direct IRP or NIC connection/);
  });

  it('gives the comparison hub its own FAQ set', () => {
    expect(COMPARE_FAQS.length).toBeGreaterThanOrEqual(3);
    for (const item of COMPARE_FAQS) {
      expect(item.q.length).toBeGreaterThan(0);
      expect(item.a.length).toBeGreaterThan(40);
    }
  });

  it('looks up rivals by page and lists the others', () => {
    expect(compareRivalForPage('compare-busy')?.slug).toBe('busy');
    expect(compareRivalForPage('home')).toBeNull();
    const others = otherRivals(COMPARE_RIVALS[0]);
    expect(others).toHaveLength(4);
    expect(others.some((r) => r.slug === 'tally')).toBe(false);
  });
});
