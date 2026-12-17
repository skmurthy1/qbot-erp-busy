import { describe, expect, it } from 'vitest';
import { canSharePdfFiles, invoicePdfName, parsePageSpec } from './invoicePdf';
import type { TenantClient } from '@/types/admin';
import type { Voucher } from '@/types/erp';

const client = { businessName: 'NEXORA SOFTWARES' } as TenantClient;
const voucher = {
  type: 'sales',
  number: '88',
  partyName: 'ASHWA TECHNOLOGIES',
} as Voucher;

describe('invoicePdfName', () => {
  it('names the file after the company and the voucher', () => {
    expect(invoicePdfName(client, voucher)).toBe('NEXORA SOFTWARES - Sales 88.pdf');
  });

  it('replaces characters Windows and WhatsApp refuse in a file name', () => {
    expect(
      invoicePdfName({ businessName: 'A/B: C?' } as TenantClient, {
        ...voucher,
        number: 'SAL/2026-27/0001',
      } as Voucher),
    ).toBe('A-B- C- - Sales SAL-2026-27-0001.pdf');
  });
});

describe('parsePageSpec', () => {
  it('reads the letter sheet: Letter paper, asymmetric margins in points', () => {
    const spec = parsePageSpec(
      '@page { size: Letter portrait; margin: 32.4pt 21.1pt 31.2pt 32.4pt; }',
    );
    expect(spec.widthMm).toBeCloseTo(215.9);
    expect(spec.heightMm).toBeCloseTo(279.4);
    expect(spec.leftMm).toBeCloseTo(11.43);
    expect(spec.rightMm).toBeCloseTo(7.44);
    expect(spec.bottomMm).toBeCloseTo(11.01);
  });

  it('reads a landscape A4 template with a single margin value', () => {
    const spec = parsePageSpec('@page { size: A4 landscape; margin: 16mm; }');
    expect(spec.widthMm).toBeCloseTo(297);
    expect(spec.heightMm).toBeCloseTo(210);
    expect([spec.topMm, spec.rightMm, spec.bottomMm, spec.leftMm]).toEqual([16, 16, 16, 16]);
  });

  it('reads the 80mm receipt roll as an auto-height page', () => {
    const spec = parsePageSpec('@page { size: 80mm auto; margin: 4mm; }');
    expect(spec.widthMm).toBeCloseTo(80);
    expect(spec.heightMm).toBe('auto');
    expect(spec.leftMm).toBeCloseTo(4);
  });
});

describe('canSharePdfFiles', () => {
  it('is false where the browser has no share sheet', () => {
    expect(canSharePdfFiles()).toBe(false);
  });
});
