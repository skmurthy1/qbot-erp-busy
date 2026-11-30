import { describe, expect, it } from 'vitest';
import {
  buildBusyDat,
  materializeBusyImport,
  parseBusyAmount,
  parseBusyDat,
  parseBusyDate,
  sampleBusyDat,
} from './busyDat';

const TODAY = '2026-11-16';

describe('parseBusyDate', () => {
  it('accepts the date shapes BUSY writes', () => {
    expect(parseBusyDate('16-11-2026')).toBe(TODAY);
    expect(parseBusyDate('16/11/2026')).toBe(TODAY);
    expect(parseBusyDate('16-Nov-2026')).toBe(TODAY);
    expect(parseBusyDate('2026-11-16')).toBe(TODAY);
    expect(parseBusyDate('16112026')).toBe(TODAY);
    expect(parseBusyDate('16.11.26')).toBe(TODAY);
  });

  it('rejects impossible dates', () => {
    expect(parseBusyDate('31-02-2026')).toBeNull();
    expect(parseBusyDate('')).toBeNull();
    expect(parseBusyDate('next tuesday')).toBeNull();
  });
});

describe('parseBusyAmount', () => {
  it('strips Indian formatting and currency marks', () => {
    expect(parseBusyAmount('₹1,18,000.50')).toBe(118000.5);
    expect(parseBusyAmount('Rs. 25,000')).toBe(25000);
    expect(parseBusyAmount('1180.00 Cr')).toBe(1180);
    expect(parseBusyAmount('(500)')).toBe(-500);
    expect(parseBusyAmount('')).toBeNull();
  });
});

describe('parseBusyDat with the sample export', () => {
  const result = parseBusyDat(sampleBusyDat(TODAY));

  it('reads company details and the pipe delimiter', () => {
    expect(result.ok).toBe(true);
    expect(result.delimiter).toBe('|');
    expect(result.company.name).toBe('Sunrise Traders');
    expect(result.company.gstin).toBe('27AABCS1429B1Z1');
    expect(result.company.stateCode).toBe('27');
    expect(result.sections).toEqual(
      expect.arrayContaining(['Company', 'Vouchers', 'VoucherItems', 'Ledgers']),
    );
  });

  it('imports five vouchers and skips the delivery note', () => {
    expect(result.drafts).toHaveLength(5);
    expect(result.skipped).toBe(1);
    expect(result.issues.some((issue) => issue.message.includes('DELIVERY NOTE'))).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes('master ledger'))).toBe(true);
  });

  it('builds line items and an intra-state tax split for the first sale', () => {
    const sale = result.drafts.find((draft) => draft.number === 'SAL/2026-27/0101');
    expect(sale).toBeDefined();
    expect(sale?.date).toBe('2026-11-06');
    expect(sale?.lines).toHaveLength(2);
    expect(sale?.subtotal).toBe(40500);
    expect(sale?.cgst).toBe(3645);
    expect(sale?.sgst).toBe(3645);
    expect(sale?.igst).toBe(0);
    expect(sale?.total).toBe(47790);
  });

  it('uses IGST for an out-of-state purchase', () => {
    const purchase = result.drafts.find((draft) => draft.number === 'PUR/2026-27/0044');
    expect(purchase?.date).toBe('2026-11-08');
    expect(purchase?.subtotal).toBe(22000);
    expect(purchase?.cgst).toBe(0);
    expect(purchase?.igst).toBe(2640);
    expect(purchase?.total).toBe(24640);
  });

  it('reads receipts and payments without tax lines', () => {
    const receipt = result.drafts.find((draft) => draft.number === 'RCP/2026-27/0019');
    const payment = result.drafts.find((draft) => draft.number === 'PAY/2026-27/0031');
    expect(receipt).toMatchObject({ type: 'receipt', date: '2026-11-10', total: 25000 });
    expect(receipt?.lines).toEqual([]);
    expect(payment).toMatchObject({ type: 'payment', date: '2026-11-14', total: 12000 });
  });

  it('parses mixed date formats inside one file', () => {
    const second = result.drafts.find((draft) => draft.number === 'SAL/2026-27/0102');
    expect(second?.date).toBe('2026-11-12');
    expect(second?.igst).toBe(925);
    expect(second?.total).toBe(19425);
  });
});

describe('materializeBusyImport', () => {
  const parsed = parseBusyDat(sampleBusyDat(TODAY));

  it('creates vouchers and balanced ledger postings', () => {
    const imported = materializeBusyImport(parsed, {
      clientId: 'cl-1',
      now: '2026-11-16T10:00:00.000Z',
    });
    expect(imported.vouchers).toHaveLength(5);
    expect(imported.vouchers.every((voucher) => voucher.clientId === 'cl-1')).toBe(true);
    expect(imported.ledgers.length).toBeGreaterThan(5);
    const debits = imported.ledgers.reduce((sum, entry) => sum + entry.debit, 0);
    const credits = imported.ledgers.reduce((sum, entry) => sum + entry.credit, 0);
    expect(Math.round(debits)).toBe(Math.round(credits));
  });

  it('does not import vouchers that already exist', () => {
    const first = materializeBusyImport(parsed, { clientId: 'cl-1' });
    const second = materializeBusyImport(parsed, {
      clientId: 'cl-1',
      existing: first.vouchers,
    });
    expect(second.vouchers).toHaveLength(0);
    expect(second.duplicates).toBe(5);
    expect(second.issues.some((issue) => issue.message.includes('already existed'))).toBe(true);
  });
});

describe('buildBusyDat', () => {
  it('round-trips exports through the parser', () => {
    const parsed = parseBusyDat(sampleBusyDat(TODAY));
    const imported = materializeBusyImport(parsed, { clientId: 'cl-1' });
    const exported = buildBusyDat({
      company: parsed.company,
      vouchers: imported.vouchers,
      today: TODAY,
    });
    expect(exported).toContain('[Vouchers]');
    expect(exported).toContain('[VoucherItems]');

    const reparsed = parseBusyDat(exported);
    expect(reparsed.ok).toBe(true);
    expect(reparsed.drafts).toHaveLength(5);
    const sale = reparsed.drafts.find((draft) => draft.number === 'SAL/2026-27/0101');
    expect(sale).toMatchObject({
      type: 'sales',
      date: '2026-11-06',
      partyName: 'Mehta Garments',
      subtotal: 40500,
      cgst: 3645,
      sgst: 3645,
      total: 47790,
    });
    expect(sale?.lines).toHaveLength(2);
  });

  it('rejects an empty file with a readable error', () => {
    const result = parseBusyDat('   \n');
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.severity === 'error')).toBe(true);
  });

  it('handles semicolon-delimited exports with legacy aliases', () => {
    const content = [
      '[Company]',
      'FirmName;GSTIN;State',
      'Kiran Textiles;27AADCK1234R1Z2;27',
      '[VCH]',
      'VCH_TYPE;VCH_DATE;VCH_NO;PARTY_NAME;GST_NO;AMOUNT;TAXABLE_AMT;GST_RATE',
      'SALES;05/11/2026;S-1;Anand Stores;27AACCA1111B1Z2;11,800;10,000;18',
      '',
    ].join('\n');
    const result = parseBusyDat(content);
    expect(result.company.name).toBe('Kiran Textiles');
    expect(result.drafts).toHaveLength(1);
    expect(result.drafts[0]).toMatchObject({
      type: 'sales',
      date: '2026-11-05',
      total: 11800,
      cgst: 900,
      sgst: 900,
    });
  });
});
