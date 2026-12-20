import { describe, expect, it } from 'vitest';
import {
  companyAddressLine,
  financialYearChoices,
  normalizePan,
  panError,
  profileGstinError,
} from './company';

describe('PAN checks', () => {
  it('normalises typed PAN to uppercase without spaces', () => {
    expect(normalizePan('  aapfu0939f ')).toBe('AAPFU0939F');
  });

  it('accepts a blank PAN and a well-formed PAN', () => {
    expect(panError('')).toBeNull();
    expect(panError('AAPFU0939F')).toBeNull();
    expect(panError(' aapfu0939f ')).toBeNull();
  });

  it('rejects a PAN that is not five letters, four digits and one letter', () => {
    expect(panError('AAPFU0939')).toMatch(/10 characters/);
    expect(panError('AAPF00939F')).toMatch(/five letters, four digits/);
    expect(panError('AAPFU0939FF')).toMatch(/10 characters/);
    expect(panError('12345ABCDE')).toMatch(/five letters, four digits/);
  });
});

describe('financialYearChoices', () => {
  it('lists the current year first and earlier years newest first', () => {
    const choices = financialYearChoices('2026-12-20');
    const labels = choices.map((choice) => choice.label);

    expect(choices[0]).toEqual({ start: '2026-04-01', label: 'FY 2026-27' });
    expect(labels.indexOf('FY 2025-26')).toBe(labels.indexOf('FY 2026-27') + 1);
    expect(labels).toContain('FY 2024-25');
    expect(labels).toContain('FY 2027-28');
  });

  it('keeps a company’s own odd start date as a choice', () => {
    const choices = financialYearChoices('2026-12-20', '2015-07-01');
    expect(choices.some((choice) => choice.start === '2015-07-01')).toBe(true);
  });
});

describe('profileGstinError', () => {
  it('lets an older stored GSTIN through while it is unchanged, so other edits are not blocked', () => {
    expect(profileGstinError('27AABCS1429B1Z1', '27AABCS1429B1Z1')).toBeNull();
    expect(profileGstinError(' 27aabcs1429b1z1 ', '27AABCS1429B1Z1')).toBeNull();
  });

  it('checks the check digit on a GSTIN the user types or changes', () => {
    expect(profileGstinError('', '')).toBeNull();
    expect(profileGstinError('29AABCS1429B1ZQ', '')).toBeNull();
    expect(profileGstinError('27AABCS1429B1Z1', '')).toBe('Check character should be U.');
    expect(profileGstinError('27AABCS1429B1Z9', '27AABCS1429B1Z1')).toBe(
      'Check character should be U.',
    );
  });
});

describe('companyAddressLine', () => {
  it('joins the profile address lines, city, state and PIN', () => {
    expect(
      companyAddressLine({
        address: 'Plot 14, MIDC',
        addressLine2: 'Bhagya Nagar',
        city: 'Pune',
        stateCode: '27',
        pincode: '411001',
      }),
    ).toBe('Plot 14, MIDC, Bhagya Nagar, Pune, Maharashtra 411001');
  });

  it('skips the parts a company has not filled in', () => {
    expect(companyAddressLine({ address: 'Main Road', city: 'Belagavi', stateCode: '29' })).toBe(
      'Main Road, Belagavi, Karnataka',
    );
    expect(companyAddressLine({ address: '', stateCode: '99' })).toBe('');
  });
});
