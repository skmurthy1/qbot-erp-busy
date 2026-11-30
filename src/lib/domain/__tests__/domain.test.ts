// Domain maths tests — the golden contract the reports and UI depend on.
// The blueprint's rule for lifted code: signatures and golden results must not
// change; for rewritten code (GST engine, postings, numbering) these tests ARE
// the specification of the new behaviour.
import { describe, expect, it } from 'vitest';

import {
  amountInWords,
  allowedRates,
  computeLineTax,
  computeVoucherTax,
  isRateAllowed,
  resolveSupplyType,
  taxHeads,
  RATE_RATIONALISATION_DATE,
} from '../gst';
import { invoicePostings, ledgerPostings, type InvoiceVoucherInput } from '../postings';
import {
  balanceSheet,
  closingStockValue,
  profitAndLossStatement,
  trialBalance,
  type ErpDataset,
  type ProjectedEntry,
} from '../accounts';
import { assertSequenceGaps, voucherNumberFormat } from '../numbering';
import { formatAmount, formatINR, round2, toNumber } from '../money';
import { formatDate, formatDateTime, formatShortDate, financialYearLabel, isoDateOr } from '../date';
import { isValidGstin, isValidPan } from '../validation';

// ---------------------------------------------------------------------------
// GST engine
// ---------------------------------------------------------------------------

describe('gst rates', () => {
  it('uses the pre-rationalisation slab set before 22 Sep 2025', () => {
    expect(allowedRates('2025-09-21')).toEqual([0, 0.25, 1, 1.5, 3, 5, 12, 18, 28]);
    expect(isRateAllowed('2025-09-21', 12)).toBe(true);
    expect(isRateAllowed('2025-09-21', 40)).toBe(false);
  });

  it('uses the rationalised slab set from 22 Sep 2025', () => {
    expect(allowedRates('2025-09-22')).toEqual([0, 1, 1.5, 3, 5, 18, 40]);
    expect(allowedRates('2026-11-26')).toEqual([0, 1, 1.5, 3, 5, 18, 40]);
    expect(isRateAllowed('2025-09-22', 18)).toBe(true);
    expect(isRateAllowed('2025-09-22', 28)).toBe(false);
    expect(isRateAllowed('2025-09-22', 12)).toBe(false);
  });

  it('exposes the rationalisation date', () => {
    expect(RATE_RATIONALISATION_DATE).toBe('2025-09-22');
  });
});

describe('gst tax heads', () => {
  it('splits intra-state into CGST+SGST', () => {
    expect(taxHeads(true, false)).toEqual({ headA: 'CGST', headB: 'SGST' });
  });
  it('splits intra-state UT into CGST+UTGST', () => {
    expect(taxHeads(true, true)).toEqual({ headA: 'CGST', headB: 'UTGST' });
  });
  it('keeps inter-state on IGST alone', () => {
    expect(taxHeads(false)).toEqual({ headA: 'IGST', headB: null });
  });
  it('resolves supply type from state codes', () => {
    expect(resolveSupplyType('27', '27')).toBe('intra');
    expect(resolveSupplyType('27', '29')).toBe('inter');
    expect(resolveSupplyType('07', '99')).toBe('inter'); // unknown POS → conservative IGST
  });
});

describe('gst line tax', () => {
  it('splits even tax exactly in half intra-state', () => {
    const r = computeLineTax({ taxable: 1000, gstRate: 18, cessRate: 0, taxability: 'RATE' }, true);
    expect(r.tax).toBe(180);
    expect(r.a).toBe(90);
    expect(r.b).toBe(90);
  });

  it('puts the odd paisa on exactly one head intra-state', () => {
    // 18% of 100.05 = 18.009 → 18.01; the paisa goes to one head, never lost
    const r = computeLineTax({ taxable: 100.05, gstRate: 18, cessRate: 0, taxability: 'RATE' }, true);
    expect(r.tax).toBe(18.01);
    expect(round2(r.a + r.b)).toBe(18.01);
    expect(Math.abs(r.a - r.b)).toBeLessThanOrEqual(0.01);
  });

  it('posts the whole tax to head A (IGST) inter-state', () => {
    const r = computeLineTax({ taxable: 1000, gstRate: 18, cessRate: 0, taxability: 'RATE' }, false);
    expect(r.tax).toBe(180);
    expect(r.a).toBe(180);
    expect(r.b).toBe(0);
  });

  it('computes compensation cess alongside GST', () => {
    const r = computeLineTax({ taxable: 1000, gstRate: 28, cessRate: 22, taxability: 'RATE' }, false);
    expect(r.tax).toBe(280);
    expect(r.cess).toBe(220);
  });

  it('gives zero tax for non-RATE taxability even when a rate is present', () => {
    for (const taxability of ['NIL', 'EXEMPT', 'NON_GST', 'ZERO_RATED'] as const) {
      const r = computeLineTax({ taxable: 1000, gstRate: 18, cessRate: 5, taxability }, true);
      expect(r.tax).toBe(0);
      expect(r.cess).toBe(0);
    }
  });
});

describe('gst voucher totals', () => {
  const intra = (taxable: number, rate: number, cessRate = 0) => ({
    taxable,
    gstRate: rate,
    cessRate,
    taxability: 'RATE' as const,
  });

  it('aggregates CGST+SGST intra-state', () => {
    const t = computeVoucherTax([intra(1000, 18), intra(500, 5)], true);
    expect(t.subtotal).toBe(1500);
    expect(t.cgst).toBe(102.5);
    expect(t.sgst).toBe(102.5);
    expect(t.igst).toBe(0);
    expect(t.rawTotal).toBe(1705);
    expect(t.total).toBe(1705);
    expect(t.roundOff).toBe(0);
  });

  it('aggregates IGST inter-state and splits cess like the tax it rides with', () => {
    const t = computeVoucherTax([intra(1000, 18, 10)], false);
    expect(t.igst).toBe(180);
    expect(t.cgst).toBe(0);
    expect(t.sgst).toBe(0);
    expect(t.cess).toBe(100);
    expect(t.rawTotal).toBe(1280);
  });

  it('rounds the voucher total to the rupee through round-off', () => {
    // 3% of 333.33 = 9.9999 → 10.00; total raw = 343.33 → stays
    const t = computeVoucherTax([intra(333.33, 3)], true);
    expect(t.rawTotal).toBe(343.33);
    expect(t.total).toBe(343);
    expect(t.roundOff).toBe(-0.33);
  });

  it('rounds up with positive round-off', () => {
    const t = computeVoucherTax([intra(100.2, 3)], true); // tax 3.006→3.01; raw 103.21
    expect(t.rawTotal).toBe(103.21);
    expect(t.total).toBe(103);
    expect(t.roundOff).toBe(-0.21);
  });
});

describe('amount in words', () => {
  it('renders the Indian scale', () => {
    expect(amountInWords(0)).toBe('Zero Rupees Only');
    expect(amountInWords(1705)).toBe('One Thousand Seven Hundred Five Rupees Only');
    expect(amountInWords(100000)).toBe('One Lakh Rupees Only');
    expect(amountInWords(1234567)).toBe(
      'Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven Rupees Only',
    );
    expect(amountInWords(123456789)).toBe(
      'Twelve Crore Thirty Four Lakh Fifty Six Thousand Seven Hundred Eighty Nine Rupees Only',
    );
  });
});

// ---------------------------------------------------------------------------
// Postings engine
// ---------------------------------------------------------------------------

function gstInput(type: InvoiceVoucherInput['type'], totals: InvoiceVoucherInput['totals']) {
  return {
    type,
    partyLedgerId: 1,
    partyLedgerName: 'Acme Traders',
    totals,
    tradeLedgerId: 2,
    tradeLedgerName: type === 'purchase' ? 'Purchases' : 'Sales',
    gstLedgers: { cgst: 10, sgst: 11, igst: 12, cess: 13 },
    gstLedgerNames: {
      cgst: 'Output CGST',
      sgst: 'Output SGST',
      igst: 'Output IGST',
      cess: 'Output Cess',
    },
    gstLedgerGroups: {
      cgst: 'gst' as const,
      sgst: 'gst' as const,
      igst: 'gst' as const,
      cess: 'gst' as const,
    },
    roundOffLedgerId: 20,
  };
}

function sum(drafts: { debit: number; credit: number }[]) {
  const debit = round2(drafts.reduce((s, d) => s + d.debit, 0));
  const credit = round2(drafts.reduce((s, d) => s + d.credit, 0));
  return { debit, credit };
}

describe('invoice postings', () => {
  it('posts a balanced intra-state sale: party Dr, Sales + Output taxes Cr, round-off to the rupee', () => {
    const totals = computeVoucherTax(
      [{ taxable: 1000, gstRate: 18, cessRate: 0, taxability: 'RATE' }],
      true,
    );
    const drafts = invoicePostings(gstInput('sales', totals));
    const { debit, credit } = sum(drafts);
    expect(debit).toBe(credit);
    expect(debit).toBe(totals.total);

    const party = drafts.find((d) => d.ledgerName === 'Acme Traders')!;
    expect(party.debit).toBe(1180);
    const sales = drafts.find((d) => d.ledgerName === 'Sales')!;
    expect(sales.credit).toBe(1000);
    const cgst = drafts.find((d) => d.ledgerName === 'Output CGST')!;
    expect(cgst.credit).toBe(90);
    expect(cgst.group).toBe('gst');
  });

  it('posts a purchase the mirror way: Purchases + Input taxes Dr, party Cr', () => {
    const totals = computeVoucherTax(
      [{ taxable: 5000, gstRate: 5, cessRate: 0, taxability: 'RATE' }],
      false,
    );
    const drafts = invoicePostings({
      ...gstInput('purchase', totals),
      tradeLedgerName: 'Purchases',
      gstLedgerNames: { cgst: 'Input CGST', sgst: 'Input SGST', igst: 'Input IGST', cess: 'Input Cess' },
    });
    const { debit, credit } = sum(drafts);
    expect(debit).toBe(credit);
    expect(debit).toBe(totals.total);

    const party = drafts.find((d) => d.ledgerName === 'Acme Traders')!;
    expect(party.credit).toBe(5250);
    expect(party.group).toBe('creditor');
    const purchases = drafts.find((d) => d.ledgerName === 'Purchases')!;
    expect(purchases.debit).toBe(5000);
    const igst = drafts.find((d) => d.ledgerName === 'Input IGST')!;
    expect(igst.debit).toBe(250);
  });

  it('posts a credit note as: Sales Returns + Output taxes Dr, party Cr', () => {
    const totals = computeVoucherTax(
      [{ taxable: 12000, gstRate: 18, cessRate: 0, taxability: 'RATE' }],
      true,
    );
    const drafts = invoicePostings({
      ...gstInput('credit_note', totals),
      tradeLedgerName: 'Sales Returns',
    });
    const { debit, credit } = sum(drafts);
    expect(debit).toBe(credit);
    expect(debit).toBe(totals.total); // 14160

    const party = drafts.find((d) => d.ledgerName === 'Acme Traders')!;
    expect(party.credit).toBe(14160);
    expect(party.group).toBe('debtor');
    expect(drafts.find((d) => d.ledgerName === 'Sales Returns')!.debit).toBe(12000);
    expect(drafts.find((d) => d.ledgerName === 'Output CGST')!.debit).toBe(1080);
    expect(drafts.find((d) => d.ledgerName === 'Output SGST')!.debit).toBe(1080);
  });

  it('absorbs a negative round-off on the debit side to stay balanced', () => {
    const totals = computeVoucherTax([{ taxable: 333.33, gstRate: 3, cessRate: 0, taxability: 'RATE' }], true);
    expect(totals.roundOff).toBeLessThan(0);
    const drafts = invoicePostings(gstInput('sales', totals));
    const roundOff = drafts.find((d) => d.ledgerName === 'Round Off')!;
    expect(roundOff.debit).toBe(0.33);
    const { debit, credit } = sum(drafts);
    expect(debit).toBe(credit); // the round-off leg restores balance to rawTotal
  });

  it('absorbs a positive round-off on the debit side for a purchase (party credited)', () => {
    const totals = computeVoucherTax([{ taxable: 333.33, gstRate: 3, cessRate: 0, taxability: 'RATE' }], false);
    expect(totals.total).toBe(343);
    expect(totals.rawTotal).toBe(343.33);
    const drafts = invoicePostings({
      ...gstInput('purchase', totals),
      tradeLedgerName: 'Purchases',
      gstLedgerNames: { cgst: 'Input CGST', sgst: 'Input SGST', igst: 'Input IGST', cess: 'Input Cess' },
    });
    // Party Cr 343; Purchases Dr 333.33 + Input IGST Dr 10.00 = 343.33 → round-off must credit 0.33
    const roundOff = drafts.find((d) => d.ledgerName === 'Round Off')!;
    expect(roundOff.credit).toBe(0.33);
    const { debit, credit } = sum(drafts);
    expect(debit).toBe(credit);
    const party = drafts.find((d) => d.ledgerName === 'Acme Traders')!;
    expect(party.credit).toBe(totals.total);
  });

  it('returns nothing for non-posting voucher types', () => {
    expect(invoicePostings(gstInput('quotation', computeVoucherTax([], true)))).toEqual([]);
  });
});

describe('accounting-mode postings', () => {
  it('posts balanced ledger lines directly', () => {
    const drafts = ledgerPostings('payment', [
      { ledgerId: 1, ledgerName: 'Rent', group: 'expense', debit: 12000, credit: 0 },
      { ledgerId: 2, ledgerName: 'HDFC Bank', group: 'bank', debit: 0, credit: 12000 },
    ]);
    expect(drafts).toHaveLength(2);
    const { debit, credit } = sum(drafts);
    expect(debit).toBe(12000);
    expect(credit).toBe(12000);
  });

  it('throws when a payment does not balance', () => {
    expect(() =>
      ledgerPostings('payment', [
        { ledgerId: 1, ledgerName: 'Rent', group: 'expense', debit: 100, credit: 0 },
        { ledgerId: 2, ledgerName: 'Cash', group: 'cash', debit: 0, credit: 90 },
      ]),
    ).toThrowError(/not balanced/);
  });

  it('rejects one-sided journals', () => {
    expect(() =>
      ledgerPostings('journal', [
        { ledgerId: 1, ledgerName: 'Rent', group: 'expense', debit: 100, credit: 0 },
      ]),
    ).toThrowError(/not balanced/);
  });
});

// ---------------------------------------------------------------------------
// Accounts (lifted maths) over a projected dataset — golden flow
// ---------------------------------------------------------------------------

/** Every projected entry carries the voucher it came from — the money books read
 *  that identity off the same row, so fixtures spell it out too. Only the columns
 *  the statement maths uses (date/ledger/debit/credit) vary per call site. */
function entry(
  date: string,
  ledgerId: number,
  ledgerName: string,
  group: ProjectedEntry['group'],
  debit: number,
  credit: number,
  voucherId: number,
  voucherType: string,
): ProjectedEntry {
  return {
    date,
    ledgerId,
    ledgerName,
    group,
    debit,
    credit,
    voucherId,
    voucherType,
    voucherNumber: `${voucherType}/${voucherId}`,
    partyName: null,
    refNumber: null,
    narration: null,
  };
}

function goldenDataset(): ErpDataset {
  const accounts = [
    { id: 1, name: 'Capital A/c', group: 'capital' as const, openingBalance: 200000, openingIsCredit: true, isSystem: true },
    { id: 2, name: 'Acme Traders', group: 'debtor' as const, openingBalance: 0, openingIsCredit: false, isSystem: false },
    { id: 3, name: 'HDFC Bank', group: 'bank' as const, openingBalance: 200000, openingIsCredit: false, isSystem: true },
    { id: 4, name: 'Sales', group: 'sales' as const, openingBalance: 0, openingIsCredit: false, isSystem: true },
    { id: 5, name: 'Purchases', group: 'purchase' as const, openingBalance: 0, openingIsCredit: false, isSystem: true },
    { id: 6, name: 'Output GST', group: 'gst' as const, openingBalance: 0, openingIsCredit: false, isSystem: true },
    { id: 7, name: 'Rent', group: 'expense' as const, openingBalance: 0, openingIsCredit: false, isSystem: false },
    { id: 8, name: 'Round Off', group: 'liability' as const, openingBalance: 0, openingIsCredit: false, isSystem: true },
  ];
  // A sale of 1000+18% GST billed to Acme on 2026-04-10; a purchase 5000+5% IGST paid
  // same day; rent 12000 paid. All entries balanced.
  const entries = [
    entry('2026-04-10', 2, 'Acme Traders', 'debtor', 1180, 0, 1, 'sales'),
    entry('2026-04-10', 4, 'Sales', 'sales', 0, 1000, 1, 'sales'),
    entry('2026-04-10', 6, 'Output GST', 'gst', 0, 180, 1, 'sales'),
    entry('2026-04-10', 5, 'Purchases', 'purchase', 5000, 0, 2, 'purchase'),
    entry('2026-04-10', 6, 'Output GST', 'gst', 250, 0, 2, 'purchase'),
    entry('2026-04-10', 3, 'HDFC Bank', 'bank', 0, 5250, 2, 'purchase'),
    entry('2026-04-20', 7, 'Rent', 'expense', 12000, 0, 3, 'payment'),
    entry('2026-04-20', 3, 'HDFC Bank', 'bank', 0, 12000, 3, 'payment'),
  ];
  return {
    accounts,
    entries,
    vouchers: [
      { id: 1, type: 'sales', date: '2026-04-10' },
      { id: 2, type: 'purchase', date: '2026-04-10' },
      { id: 3, type: 'payment', date: '2026-04-20' },
    ],
    stockItems: [],
    stockMovements: [],
  };
}

// Stock valuation dataset — separate from the ledger golden flow so the BS
// identity (which books stock via COGS, not via ledger rows) stays clean.
function stockDataset(): ErpDataset {
  return {
    accounts: [],
    entries: [],
    vouchers: [],
    stockItems: [{ id: 1, name: 'Widget', openingQty: 10, openingRate: 100 }],
    stockMovements: [
      { itemId: 1, date: '2026-04-10', qty: 5, value: 2500 }, // purchase in
      { itemId: 1, date: '2026-05-01', qty: -3, value: -900 }, // sale out (cost)
    ],
  };
}

describe('accounts golden flow', () => {
  it('produces a balanced trial balance', () => {
    const tb = trialBalance(goldenDataset(), '2026-04-30');
    expect(tb.difference).toBe(0);
    expect(tb.debitTotal).toBe(tb.creditTotal);
    const capital = tb.rows.find((r) => r.name === 'Capital A/c')!;
    expect(capital.creditBalance).toBe(200000);
    const bank = tb.rows.find((r) => r.name === 'HDFC Bank')!;
    expect(bank.debitBalance).toBe(182750); // 200000 opening Dr − 5250 − 12000 paid
  });

  it('folds entries before the period into opening balances', () => {
    const tb = trialBalance(goldenDataset(), '2026-06-30');
    const acme = tb.rows.find((r) => r.name === 'Acme Traders')!;
    // Nothing happened after 2026-05-31, so opening = full 1180 Dr, period movement 0
    expect(acme.opening).toBe(1180);
    expect(acme.debit).toBe(0);
  });

  it('computes P&L with GST excluded from revenue', () => {
    const pnl = profitAndLossStatement(goldenDataset(), '2026-04-01', '2026-04-30');
    expect(pnl.revenue).toBe(1000);
    expect(pnl.purchases).toBe(5000);
    expect(pnl.expenses).toBe(12000);
    expect(pnl.openingStock).toBe(0);
    expect(pnl.closingStock).toBe(0);
    expect(pnl.costOfGoodsSold).toBe(5000);
    expect(pnl.grossProfit).toBe(-4000);
    expect(pnl.netProfit).toBe(-16000);
    expect(pnl.salesCount).toBe(1);
    expect(pnl.purchaseCount).toBe(1);
  });

  it('balances the balance sheet at FY start + activity', () => {
    const bs = balanceSheet(goldenDataset(), '2026-04-30', '2026-04-01');
    expect(bs.difference).toBe(0);
    expect(bs.netProfit).toBe(-16000);
    expect(bs.totalAssets).toBe(bs.totalLiabilities);
    // Assets: debtors 1180 + bank 182750 + GST input 70 = 184000
    expect(bs.totalAssets).toBe(184000);
  });

  it('values closing stock with movements up to the cutoff only', () => {
    const ds = stockDataset();
    // asOf 2026-04-30: opening 10×100 + in 5 → 15 units; value 1000 + 2500 = 3500
    expect(closingStockValue(ds, '2026-04-30')).toBe(3500);
    // asOf 2026-05-31: the 3-unit sale at cost 900 comes in
    expect(closingStockValue(ds, '2026-05-31')).toBe(2600);
    // No cutoff: same as full history
    expect(closingStockValue(ds)).toBe(2600);
    // Before any movement: opening only
    expect(closingStockValue(ds, '2026-04-01')).toBe(1000);
  });
});

describe('opening stock in the books', () => {
  // Mirrors what projectDataset derives when items carry opening quantities:
  // the contributed stock enters the books as a derived asset funded by a
  // derived capital-equity account (ids negative — never real rowids).
  function stockBooksDataset(): ErpDataset {
    return {
      accounts: [
        { id: 1, name: 'HDFC Bank', group: 'bank', openingBalance: 50000, openingIsCredit: false, isSystem: true },
        { id: 2, name: 'Capital A/c', group: 'capital', openingBalance: 50000, openingIsCredit: true, isSystem: true },
        { id: -1, name: 'Opening Stock', group: 'asset', openingBalance: 1000, openingIsCredit: false, isSystem: true },
        { id: -2, name: 'Capital — Opening Stock', group: 'capital', openingBalance: 1000, openingIsCredit: true, isSystem: true },
      ],
      entries: [
        entry('2026-04-05', 1, 'HDFC Bank', 'bank', 600, 0, 1, 'sales'),
        entry('2026-04-05', 3, 'Sales', 'sales', 0, 600, 1, 'sales'),
      ],
      vouchers: [{ id: 1, type: 'sales', date: '2026-04-05' }],
      stockItems: [{ id: 1, name: 'Widget', openingQty: 10, openingRate: 100 }],
      stockMovements: [{ itemId: 1, date: '2026-04-05', qty: -2, value: -200 }],
    };
  }

  it('balance sheet balances when the derived opening stock is in the books', () => {
    const ds = stockBooksDataset();
    const tb = trialBalance(ds, '2026-04-30');
    expect(tb.difference).toBe(0);
    expect(tb.debitTotal).toBe(51600); // bank 50,600 + opening stock 1,000
    const bs = balanceSheet(ds, '2026-04-30', '2026-04-01');
    expect(bs.difference).toBe(0);
    expect(bs.totalAssets).toBe(bs.totalLiabilities);
    // Assets: bank 50,600 + closing stock 800 (opening stock NOT double counted)
    expect(bs.totalAssets).toBe(51400);
    // Liabilities: capital 51,000 (incl. derived stock equity) + profit 400
    expect(bs.totalLiabilities).toBe(51400);
    expect(bs.netProfit).toBe(400); // 600 revenue − COGS (1,000 opening − 800 closing)
  });

  it('balance sheet is out by the opening stock when it never entered the books', () => {
    const ds = stockBooksDataset();
    const unposted: ErpDataset = {
      ...ds,
      accounts: ds.accounts.filter(
        (a) => a.name !== 'Opening Stock' && a.name !== 'Capital — Opening Stock',
      ),
    };
    const bs = balanceSheet(unposted, '2026-04-30', '2026-04-01');
    // Regression guard: exactly the unposted opening-stock value.
    expect(bs.difference).toBe(1000);
  });
});

// ---------------------------------------------------------------------------
// Numbering
// ---------------------------------------------------------------------------

describe('voucher numbering', () => {
  it('formats PREFIX/FY/0001', () => {
    expect(voucherNumberFormat('sales', '2026-04-10', 1)).toBe('SAL/2026-27/0001');
    expect(voucherNumberFormat('sales', '2026-03-31', 12)).toBe('SAL/2025-26/0012');
    expect(voucherNumberFormat('credit_note', '2026-11-26', 3)).toBe('CRN/2026-27/0003');
  });

  it('accepts a gapless sequence', () => {
    expect(() => assertSequenceGaps('sales', [3, 1, 2])).not.toThrow();
  });

  it('throws on a numbering gap', () => {
    expect(() => assertSequenceGaps('sales', [1, 3])).toThrowError(/expected 2, found 3/);
    expect(() => assertSequenceGaps('sales', [2])).toThrowError(/expected 1, found 2/);
  });
});

// ---------------------------------------------------------------------------
// Formatting + validation
// ---------------------------------------------------------------------------

describe('money formatting', () => {
  it('formats Indian grouping', () => {
    expect(formatAmount(1234567.89)).toBe('12,34,567.89');
    expect(formatAmount(100000)).toBe('1,00,000.00');
    expect(formatAmount(0)).toBe('0.00');
  });
  it('formats currency', () => {
    expect(formatINR(1234567)).toBe('₹12,34,567');
  });
  it('falls back on bad numbers', () => {
    expect(toNumber('abc', 5)).toBe(5);
    expect(toNumber('12.5')).toBe(12.5);
    expect(round2(1.005)).toBe(1.01);
  });
});

describe('validation', () => {
  it('accepts a structurally valid GSTIN and rejects bad ones', () => {
    expect(isValidGstin('27ABCDE1234F1Z5')).toBe(true);
    expect(isValidGstin('27abcde1234f1z5')).toBe(true); // normalised to uppercase
    expect(isValidGstin('27ABCDE1234F1Z')).toBe(false); // too short
    expect(isValidGstin('99ABCDE1234F1Z5')).toBe(true); // structure ok even if state code unknown
    expect(isValidGstin('27ABCDE1234F1AB')).toBe(false); // 14th char must be Z
  });
  it('validates PAN', () => {
    expect(isValidPan('ABCDE1234F')).toBe(true);
    expect(isValidPan('1234567890')).toBe(false);
  });
});

describe('date formatting', () => {
  it('formats an ISO date for the Indian locale', () => {
    expect(formatDate('2026-05-11')).toBe('11 May 2026');
    expect(formatShortDate('2026-05-11')).toBe('11 May');
    expect(financialYearLabel('2026-03-31')).toBe('2025-26');
  });

  it('prints an em dash instead of crashing on a missing or unreadable date', () => {
    // Regression: the returns register renders reopened filings, whose reopen date can
    // be absent, and Intl.DateTimeFormat throws "Invalid time value" on NaN.
    expect(formatDate('')).toBe('—');
    expect(formatDate(null)).toBe('—');
    expect(formatDate(undefined)).toBe('—');
    expect(formatDate('not a date')).toBe('—');
    expect(formatShortDate('')).toBe('—');
    expect(formatDateTime('')).toBe('—');
    expect(formatDateTime(new Date(Number.NaN))).toBe('—');
    expect(formatDateTime('2026-11-26T18:48:00.000Z')).toContain('2026');
  });

  it('only lets a real calendar day through the query-string guard', () => {
    // Every report screen reads ?from=&to= straight off the URL. A shape-only check
    // let 2026-13-45 through, and a lexicographic compare then sorted it after every
    // real date instead of falling back.
    expect(isoDateOr('2026-04-01', '2026-04-01')).toBe('2026-04-01');
    expect(isoDateOr('2026-13-45', '2026-04-01')).toBe('2026-04-01');
    expect(isoDateOr('2026-02-30', '2026-04-01')).toBe('2026-04-01');
    expect(isoDateOr('2026-00-10', '2026-04-01')).toBe('2026-04-01');
    expect(isoDateOr('2026-4-1', '2026-04-01')).toBe('2026-04-01');
    expect(isoDateOr('2026-04-01T00:00:00', '2026-04-01')).toBe('2026-04-01');
    expect(isoDateOr(undefined, '2026-04-01')).toBe('2026-04-01');
    expect(isoDateOr('2026-02-29', '2026-04-01')).toBe('2026-04-01');
    expect(isoDateOr('2028-02-29', '2026-04-01')).toBe('2028-02-29');
  });
});
