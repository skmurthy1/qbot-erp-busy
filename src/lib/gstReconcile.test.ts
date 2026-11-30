import { describe, expect, it } from 'vitest';
import { emptyDataset } from '@/lib/dataset';
import type { HeadAmounts } from '@/lib/gstSetoff';
import {
  DISPOSITIONS,
  IMS_REJECT_REASONS,
  IMS_STATUS_LABEL,
  IMS_TRANSITIONS,
  amendmentDirection,
  bulkAcceptable,
  dispositionMeta,
  fyEndYearOf,
  imsCanMove,
  imsDecisionStamp,
  imsStatusFor,
  inferBlockedRule,
  itcAtRisk,
  itcDecisionStamp,
  normaliseDocNumber,
  overriddenByLaw,
  panOfGstin,
  readImsDecisions,
  readItcDecisions,
  reconcile2b,
  reversalEntriesFor,
  sectionForEntry,
  statusAfterDecision,
  validateImsDecision,
  wallForDate,
  type DispositionRow,
  type ImsDecision,
  type ItcDecision,
  type ReconcileOptions,
} from '@/lib/gstReconcile';
import type { ErpDataset, Gstr2bEntry, ImsDecisionRecord, ItcDecisionRecord, Voucher, VoucherLine } from '@/types/erp';

/**
 * P-126 / P-127 / P-128 — the tests over the reconciliation engine.
 *
 * They exist because the ITC workbench reads these functions directly, and because the figures a CA
 * signs a GSTR-3B against have to come from a matcher whose behaviour is written down rather than
 * inferred from a screen. The buckets, the section routing, the section 16(4) wall and the Rule 36(4)
 * ceiling are all asserted here, along with the two things the workbench is trusted not to get wrong:
 * it never claims credit the statement has not given, and a decision is history rather than a status
 * field that can be quietly overwritten.
 */

const PERIOD = '2026-10';
const ACME = ['Acme Industrial Supplies', '29AABCA1234F1Z5'] as const;
const ACME_UNIT = ['Acme Unit Two', '29AABCA1234F1ZP'] as const; // same PAN, different registration
const BETA = ['Beta Logistics', '29AABCB5678K1Z2'] as const;

function options(over: Partial<ReconcileOptions> = {}): ReconcileOptions {
  return {
    period: PERIOD,
    from: '2026-10-01',
    to: '2026-10-31',
    asOf: '2026-11-05',
    fyEndYear: fyEndYearOf('2026-10-31'),
    ...over,
  };
}

/** A purchase bill. `invoice` is the supplier's own number, which is what the matcher keys on. */
function bill(
  invoice: string,
  id: string,
  date: string,
  party: readonly [string, string],
  heads: { taxable: number; cgst?: number; sgst?: number; igst?: number },
  ledger = 'Purchases',
): Voucher {
  const line: VoucherLine = { ledgerName: ledger, taxable: heads.taxable, gstRate: 18 };
  const cgst = heads.cgst ?? 0;
  const sgst = heads.sgst ?? 0;
  const igst = heads.igst ?? 0;
  return {
    id,
    clientId: 'cl-test',
    number: invoice,
    type: 'purchase',
    date,
    partyName: party[0],
    partyGstin: party[1],
    lines: [line],
    subtotal: heads.taxable,
    cgst,
    sgst,
    igst,
    total: heads.taxable + cgst + sgst + igst,
    createdAt: `${date}T09:00:00.000Z`,
    status: 'posted',
  };
}

function row2b(
  id: string,
  supplier: readonly [string, string],
  invoiceNumber: string,
  date: string,
  heads: { taxable: number; cgst?: number; sgst?: number; igst?: number; cess?: number },
  over: Partial<Gstr2bEntry> = {},
): Gstr2bEntry {
  return {
    id,
    supplierName: supplier[0],
    supplierGstin: supplier[1],
    invoiceNumber,
    date,
    taxable: heads.taxable,
    cgst: heads.cgst ?? 0,
    sgst: heads.sgst ?? 0,
    igst: heads.igst ?? 0,
    matched: false,
    ...(heads.cess ? { cess: heads.cess } : {}),
    ...over,
  };
}

function board(overrides: Partial<ErpDataset> = {}, opts?: Partial<ReconcileOptions>) {
  return reconcile2b({ ...emptyDataset('2026-11-05'), ...overrides }, options(opts));
}

function rowFor(rows: DispositionRow[], id: string): DispositionRow {
  const found = rows.find((row) => row.id === id);
  if (!found) throw new Error(`No row ${id} — got ${rows.map((row) => `${row.id}:${row.bucket}`).join(', ')}`);
  return found;
}

const heads = (partial: Partial<HeadAmounts>): HeadAmounts => ({
  IGST: 0,
  CGST: 0,
  SGST: 0,
  UTGST: 0,
  CESS: 0,
  ...partial,
});

describe('the engine’s vocabulary', () => {
  it('carries all nine §29.2 buckets, each exactly once', () => {
    expect(DISPOSITIONS.map((meta) => meta.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(new Set(DISPOSITIONS.map((meta) => meta.bucket)).size).toBe(9);
    expect(dispositionMeta('time_barred').docName).toBe('Time-barred (s.16(4))');
    expect(dispositionMeta('matched').claimable).toBe(true);
    expect(dispositionMeta('pro_rata_reversal').countsAsRisk).toBe(false);
    expect(() => dispositionMeta('nope' as never)).toThrow(/Unknown disposition bucket/);
  });

  it('normalises a document number the way §29.2 line 2857 needs', () => {
    expect(normaliseDocNumber(' INV-01/2026 ')).toBe('INV012026');
    expect(normaliseDocNumber('inv.01_2026')).toBe('INV012026');
    expect(normaliseDocNumber('INV012026')).toBe(normaliseDocNumber('INV-01/2026'));
  });

  it('reads the financial year and the section 16(4) wall that closes it', () => {
    expect(fyEndYearOf('2026-10-15')).toBe(2027);
    expect(fyEndYearOf('2026-03-15')).toBe(2026);
    // FY 2026-27 closes 31-Mar-2027, so the credit for it dies on 30-Nov-2027 — not a year later.
    expect(wallForDate('2026-10-15')).toBe('2027-11-30');
    expect(wallForDate('2026-02-10')).toBe('2026-11-30');
  });

  it('shortens the wall to an earlier GSTR-9 filing date, never to a later one (§29.2 line 2868)', () => {
    expect(wallForDate('2026-10-15', '2027-06-15')).toBe('2027-06-15');
    expect(wallForDate('2026-10-15', '2027-12-20')).toBe('2027-11-30');
  });

  it('splits the PAN out of a GSTIN so two registrations read as one supplier', () => {
    expect(panOfGstin(ACME[1])).toBe('AABCA1234F');
    expect(panOfGstin(ACME_UNIT[1])).toBe(panOfGstin(ACME[1]));
    expect(panOfGstin(BETA[1])).not.toBe(panOfGstin(ACME[1]));
  });

  it('maps a 2B portal table onto its GSTR-3B line (§29.1 line 2852)', () => {
    const at = (section: string) => row2b('s', ACME, 'I1', '2026-10-02', { taxable: 100, cgst: 9, sgst: 9 }, { section });
    expect(sectionForEntry(row2b('s0', ACME, 'I0', '2026-10-02', { taxable: 100, cgst: 9, sgst: 9 }))).toBe('5A');
    expect(sectionForEntry(at('IMPG'))).toBe('3A');
    expect(sectionForEntry(at('IMPGSEZ'))).toBe('3A');
    expect(sectionForEntry(at('IMPS'))).toBe('3B');
    expect(sectionForEntry(at('B2CL'))).toBe('3B');
    expect(sectionForEntry(at('ISD'))).toBe('5B');
    expect(sectionForEntry(at('NI'))).toBe('6');
    expect(sectionForEntry(at('CDNR'))).toBe('7A');
    // The tables carrying a 2 survived the normalisation once digits stopped being stripped, and they
    // are amendment tables: B2BA belongs in 7B, not in the ordinary 5A total.
    expect(sectionForEntry(at('B2NEG'))).toBe('7A');
    expect(sectionForEntry(at('B2BA'))).toBe('7B');
    expect(sectionForEntry(at('CDNRA'))).toBe('7B');
    expect(sectionForEntry(at('ECOA'))).toBe('7B');
    expect(sectionForEntry(at('ECO'))).toBe('4');
    expect(
      sectionForEntry({ ...at('B2B'), reverseCharge: true }),
    ).toBe('4');
  });

  it('names a blocked category from the ledger, and nothing otherwise', () => {
    expect(inferBlockedRule('Motor Vehicles — Company Car')?.rule).toBe('S17(5)-vehicle');
    expect(inferBlockedRule('Staff Welfare — Food & Beverages')?.rule).toBe('S17(5)-food');
    expect(inferBlockedRule('Building Material — Warehouse')?.rule).toBe('S17(5)-works-contract');
    expect(inferBlockedRule('Purchases — Trading Stock')).toBeNull();
  });
});

describe('reconcile2b: the nine buckets', () => {
  it('bucket 1 claims the matched bill, and bucket 3 counts the days left on the unfiled one', () => {
    const { rows, buckets } = board({
      gstr2b: [row2b('e1', ACME, 'INV-01/2026', '2026-10-02', { taxable: 10000, cgst: 900, sgst: 900 })],
      vouchers: [
        bill('INV-01/2026', 'v1', '2026-10-02', ACME, { taxable: 10000, cgst: 900, sgst: 900 }),
        bill('INV-77', 'v2', '2026-10-09', BETA, { taxable: 5000, igst: 900 }),
      ],
    });
    const matched = rowFor(rows, '2b-e1');
    expect(matched.bucket).toBe('matched');
    expect(matched.bucketNumber).toBe(1);
    expect(matched.taxTotal).toBe(1800);
    expect(matched.claimable).toBe(1800);
    expect(matched.atRisk).toBe(0);
    expect(matched.matchedVoucherId).toBe('v1');
    expect(matched.sourceSection).toBe('5A');
    expect(matched.owner).toBe('Books preparer');
    expect(matched.ownerSource).toBe('default');
    // The number the operator typed (INV-01/2026) and the portal's (same string) tie despite punctuation.
    expect(matched.docRef).toBe('29AABCA1234F1Z5/INV012026');

    const missing = rowFor(rows, 'bk-v2');
    expect(missing.bucket).toBe('in_books_not_2b');
    expect(missing.bucketNumber).toBe(3);
    expect(missing.claimable).toBe(0);
    expect(missing.atRisk).toBe(900);
    expect(missing.wall).toBe('2027-11-30');
    expect(missing.daysToWall).toBe(390);
    expect(missing.expiring).toBe(false);
    expect(missing.actionTaken).toBe('do not claim; the row shows the days left before the s.16(4) wall');
    expect(buckets.matched.count).toBe(1);
    expect(buckets.in_books_not_2b.tax).toBe(900);
  });

  it('matches across the date tolerance and refuses a bill dated outside it', () => {
    const mk = (voucherDate: string) =>
      board({
        gstr2b: [row2b('d', ACME, 'INV-8', '2026-10-10', { taxable: 1000, cgst: 90, sgst: 90 })],
        vouchers: [bill('INV-8', 'dv', voucherDate, ACME, { taxable: 1000, cgst: 90, sgst: 90 })],
      }).rows[0].bucket;
    expect(mk('2026-10-13')).toBe('matched'); // 3 days: inside §29.2 line 2857
    expect(mk('2026-10-14')).toBe('in_2b_not_books'); // 4 days: outside it
  });

  it('bucket 2 claims the lower of the two sides, and consumes the voucher so it is not also bucket 3', () => {
    const { rows } = board({
      gstr2b: [row2b('e2', ACME, 'INV-55', '2026-10-11', { taxable: 9000, cgst: 810, sgst: 810 })],
      // The books say 10,000 + 900 + 900 against the portal's 9,000 + 810 + 810.
      vouchers: [bill('INV-55', 'v4', '2026-10-10', ACME, { taxable: 10000, cgst: 900, sgst: 900 }, 'Freight Inward')],
    });
    const mismatch = rowFor(rows, '2b-e2');
    expect(mismatch.bucket).toBe('value_mismatch');
    expect(mismatch.bucketNumber).toBe(2);
    expect(mismatch.taxTotal).toBe(1620);
    expect(mismatch.claimable).toBe(1620);
    expect(mismatch.atRisk).toBe(1620);
    expect(mismatch.difference).toBe(1180);
    expect(mismatch.matchedVoucherId).toBe('v4');
    expect(rows.some((row) => row.id === 'bk-v4')).toBe(false);
  });

  it('bucket 4 parks an unbooked 2B row for a human save', () => {
    const { rows } = board({
      gstr2b: [row2b('e4', BETA, 'INV-66', '2026-10-20', { taxable: 4000, cgst: 360, sgst: 360 })],
    });
    const parked = rowFor(rows, '2b-e4');
    expect(parked.bucket).toBe('in_2b_not_books');
    expect(parked.bucketNumber).toBe(4);
    expect(parked.claimable).toBe(0);
    expect(parked.atRisk).toBe(0);
    expect(parked.taxableBooks).toBeNull();
    expect(parked.tax2b).toEqual(heads({ CGST: 360, SGST: 360 }));
    expect(parked.note).toBe('create the purchase voucher from the 2B row (prefilled, always a human save)');
  });

  it('bucket 5 holds both copies when one invoice is reported by two GSTINs of one PAN', () => {
    const { rows, buckets } = board({
      gstr2b: [
        row2b('d1', ACME, 'INV-90', '2026-10-04', { taxable: 2000, cgst: 180, sgst: 180 }),
        row2b('d2', ACME_UNIT, 'INV-90', '2026-10-04', { taxable: 2000, cgst: 180, sgst: 180 }),
      ],
    });
    expect(rows.map((row) => row.bucket)).toEqual(['duplicate_supplier_entry', 'duplicate_supplier_entry']);
    expect(buckets.duplicate_supplier_entry.count).toBe(2);
    expect(buckets.duplicate_supplier_entry.tax).toBe(720);
    // §29.2 bucket 5: hold both, claim neither — and neither counts as at risk, because the credit
    // is not missing, it is double.
    expect(rows.every((row) => row.claimable === 0 && row.atRisk === 0)).toBe(true);
    expect(rows[0].docRef).not.toBe(rows[1].docRef);
  });

  it('bucket 5 flags the repeat copy of a document key, leaving the original to match normally', () => {
    const { rows, buckets } = board({
      gstr2b: [
        row2b('p1', ACME, 'INV-91', '2026-10-05', { taxable: 1000, cgst: 90, sgst: 90 }),
        row2b('p2', ACME, 'INV-91', '2026-10-05', { taxable: 1000, cgst: 90, sgst: 90 }),
      ],
      vouchers: [bill('INV-91', 'vp1', '2026-10-05', ACME, { taxable: 1000, cgst: 90, sgst: 90 })],
    });
    expect(rowFor(rows, '2b-p1').bucket).toBe('matched');
    expect(rowFor(rows, '2b-p2').bucket).toBe('duplicate_supplier_entry');
    expect(rowFor(rows, '2b-p2').note).toBe('hold both, claim neither until resolved');
    expect(buckets.matched.count).toBe(1);
    expect(buckets.duplicate_supplier_entry.count).toBe(1);
    // The voucher served the first copy, so it cannot also stand as an unbooked bill.
    expect(rows.some((row) => row.id === 'bk-vp1')).toBe(false);
  });

  it('bucket 6 reads an IGST/split disagreement as a place-of-supply problem', () => {
    const { rows } = board({
      gstr2b: [row2b('h1', ACME, 'INV-92', '2026-10-06', { taxable: 10000, cgst: 900, sgst: 900 })],
      vouchers: [bill('INV-92', 'v9', '2026-10-06', ACME, { taxable: 10000, igst: 1800 })],
    });
    const row = rowFor(rows, '2b-h1');
    expect(row.bucket).toBe('rate_tax_type_mismatch');
    expect(row.bucketNumber).toBe(6);
    expect(row.taxTotal).toBe(1800);
    expect(row.claimable).toBe(0);
    expect(row.matchedVoucherId).toBe('v9');
    expect(rows.some((row) => row.id === 'bk-v9')).toBe(false);
  });

  it('bucket 7 keeps each blocked category under its own rule code', () => {
    const { rows } = board({
      gstr2b: [
        row2b('b1', ACME, 'INV-93', '2026-10-07', { taxable: 50000, cgst: 4500, sgst: 4500 }),
        row2b('b2', BETA, 'INV-94', '2026-10-08', { taxable: 8000, cgst: 720, sgst: 720 }),
      ],
      vouchers: [
        bill('INV-93', 'vb1', '2026-10-07', ACME, { taxable: 50000, cgst: 4500, sgst: 4500 }, 'Motor Vehicles — Company Car'),
        bill('INV-94', 'vb2', '2026-10-08', BETA, { taxable: 8000, cgst: 720, sgst: 720 }, 'Staff Welfare — Food & Beverages'),
      ],
    });
    const car = rowFor(rows, '2b-b1');
    const catering = rowFor(rows, '2b-b2');
    expect(car.bucket).toBe('blocked_ineligible');
    expect(car.bucketNumber).toBe(7);
    expect(car.reversalRule).toBe('S17(5)-vehicle');
    expect(car.claimable).toBe(0);
    expect(car.ruleDetail).toMatch(/motor vehicles/);
    expect(catering.bucket).toBe('blocked_ineligible');
    expect(catering.reversalRule).toBe('S17(5)-food');
    expect(catering.note).toMatch(/ITC Reversed \(S17\(5\)-food\)/);
  });

  it('bucket 7 also catches a books-only bill on a blocked ledger before it can be chased', () => {
    const { rows } = board({
      vouchers: [bill('INV-99', 'vb3', '2026-10-09', ACME, { taxable: 4000, cgst: 360, sgst: 360 }, 'Alcohol — Client Entertainment')],
    });
    const row = rowFor(rows, 'bk-vb3');
    expect(row.bucket).toBe('blocked_ineligible');
    expect(row.reversalRule).toBe('S17(5)-alcohol');
    expect(row.sourceSection).toBe('5A');
    expect(row.docRef).toBe('BOOKS/INV99');
    expect(row.atRisk).toBe(0);
  });

  it('bucket 9 expires a bill past the wall instead of chasing it, and counts that as risk', () => {
    const { rows } = board(
      { vouchers: [bill('INV-300', 'vt', '2027-04-10', ACME, { taxable: 12000, igst: 2160 })] },
      { period: '2027-04', from: '2027-04-01', to: '2027-04-30', asOf: '2027-07-01', fyEndYear: 2028, gstr9FiledOn: '2027-06-15' },
    );
    const row = rowFor(rows, 'bk-vt');
    expect(row.bucket).toBe('time_barred');
    expect(row.bucketNumber).toBe(9);
    expect(row.reversalRule).toBe('S16(4)-time-bar');
    expect(row.atRisk).toBe(2160);
    expect(row.wall).toBe('2027-06-15');
    expect(row.ruleDetail).toMatch(/s\.16\(4\) wall 2028-11-30/);
    expect(row.note).toMatch(/never silently/);
  });

  it('bucket 8 absorbs whole matched rows and leaves a partly reversed row where it was', () => {
    const rule42 = { commonCredit: heads({ CGST: 1260, SGST: 1260 }), exemptTurnover: 100000, totalTurnover: 150000 };
    const { rows, buckets, proRata } = board(
      {
        // Small row first: the 1,680 the Rule 42 ratio takes covers it entirely and then part of the next.
        gstr2b: [
          row2b('r1', BETA, 'INV-96', '2026-10-13', { taxable: 4000, cgst: 360, sgst: 360 }),
          row2b('r2', ACME, 'INV-95', '2026-10-12', { taxable: 10000, cgst: 900, sgst: 900 }),
        ],
        vouchers: [
          bill('INV-96', 'vr1', '2026-10-13', BETA, { taxable: 4000, cgst: 360, sgst: 360 }),
          bill('INV-95', 'vr2', '2026-10-12', ACME, { taxable: 10000, cgst: 900, sgst: 900 }),
        ],
      },
      { rule42 },
    );
    // 2/3 of 2,520 common credit = 1,680 to reverse: r1's 720 whole, then 960 of r2's 1,800.
    expect(proRata).toEqual({ required: 1680, assigned: 720, partial: 960, unallocated: 0 });
    const small = rowFor(rows, '2b-r1');
    const big = rowFor(rows, '2b-r2');
    expect(small.bucket).toBe('pro_rata_reversal');
    expect(small.bucketNumber).toBe(8);
    expect(small.reversalRule).toBe('R42-ratio');
    expect(small.claimable).toBe(0);
    expect(small.reversedAmount).toBe(720);
    expect(small.note).toMatch(/Rule 42 — exempt turnover 1,00,000 of total 1,50,000/);
    expect(big.bucket).toBe('matched');
    expect(big.reversedAmount).toBe(960);
    // A part-reversed row stays visible where it was, so the bucket totals never double-count (TC-310).
    expect(buckets.pro_rata_reversal.count).toBe(1);
    expect(buckets.matched.count).toBe(1);
  });

  it('routes every row exactly once and ties to the file’s own totals (TC-310)', () => {
    const { tie, buckets } = board({
      gstr2b: [
        row2b('t1', ACME, 'INV-100', '2026-10-02', { taxable: 10000, cgst: 900, sgst: 900 }),
        row2b('t2', BETA, 'INV-101', '2026-10-03', { taxable: 5000, igst: 900, cess: 200 }),
      ],
      vouchers: [
        bill('INV-100', 'vt1', '2026-10-02', ACME, { taxable: 10000, cgst: 900, sgst: 900 }),
        bill('INV-102', 'vt2', '2026-10-15', ACME, { taxable: 5000, cgst: 450, sgst: 450 }),
      ],
    });
    expect(tie).toEqual({
      fileTaxable: 15000,
      rowTaxable: 15000,
      // The tie uses the file's money on both sides, cess included — t2 carries 200 of it.
      fileTax: 2900,
      rowTax: 2900,
      ties: true,
    });
    expect(buckets.matched.count + buckets.in_2b_not_books.count + buckets.in_books_not_2b.count).toBe(3);
  });

  it('confesses to a ₹1 tolerance instead of applying it quietly (§29.2 line 2857)', () => {
    const dataset = {
      gstr2b: [row2b('z1', ACME, 'INV-103', '2026-10-02', { taxable: 10000, cgst: 900, sgst: 901 })],
      vouchers: [bill('INV-103', 'vz1', '2026-10-02', ACME, { taxable: 10000, cgst: 900, sgst: 900 })],
    };
    const strict = board(dataset);
    expect(rowFor(strict.rows, '2b-z1').bucket).toBe('value_mismatch');
    expect(strict.tie.ties).toBe(true);
    const loose = board(dataset, { valueTolerance: 'one_rupee' });
    expect(rowFor(loose.rows, '2b-z1').bucket).toBe('matched');
    expect(loose.notes.join(' ')).toMatch(/recorded decision/);
    expect(strict.notes.join(' ')).not.toMatch(/recorded decision/);
  });

  it('reports what the 2B slice actually holds instead of asserting an old limitation', () => {
    const { notes, rows } = board({
      gstr2b: [
        row2b('q1', ACME, 'INV-104', '2026-10-02', { taxable: 1000, cgst: 90, sgst: 90 }),
        row2b('q2', ACME, 'BOE-9', '2026-10-02', { taxable: 2000, igst: 360 }, { section: 'IMPG' }),
      ],
    });
    expect(notes.join(' ')).toMatch(/carries 2 rows across GSTR-3B sections 5A, 3A/);
    expect(rowFor(rows, '2b-q2').sourceSection).toBe('3A');
    // A single-section slice states nothing, because there is nothing to warn about.
    expect(board({ gstr2b: [row2b('q3', ACME, 'INV-105', '2026-10-02', { taxable: 100, cgst: 9, sgst: 9 })] }).notes).toEqual([]);
  });
});

describe('the Rule 36(4) ceiling and the at-risk figure', () => {
  it('caps each head at min(books, 2B) and shows the blocked remainder', () => {
    const { ceiling } = board({
      gstr2b: [row2b('c1', ACME, 'INV-110', '2026-10-02', { taxable: 10000, cgst: 900, sgst: 900 })],
      vouchers: [
        bill('INV-110', 'vc1', '2026-10-02', ACME, { taxable: 10000, cgst: 900, sgst: 900 }),
        bill('INV-111', 'vc2', '2026-10-15', BETA, { taxable: 20000, cgst: 1800, sgst: 1800 }),
      ],
    });
    expect(ceiling.books).toEqual(heads({ CGST: 2700, SGST: 2700 }));
    expect(ceiling.file2b).toEqual(heads({ CGST: 900, SGST: 900 }));
    expect(ceiling.claimable).toEqual(heads({ CGST: 900, SGST: 900 }));
    expect(ceiling.blocked).toEqual(heads({ CGST: 1800, SGST: 1800 }));
    // Nothing was claimed that the statement did not give (Rule 36(4) is a hard line, not a warning).
    expect(ceiling.claimable.IGST).toBe(0);
  });

  it('sums at risk as buckets 3 + 9 + the expiring slice of 2 (TC-324)', () => {
    const rows = [
      { bucket: 'in_books_not_2b', taxTotal: 900, expiring: false },
      { bucket: 'time_barred', taxTotal: 2160, expiring: false },
      { bucket: 'value_mismatch', taxTotal: 500, expiring: true },
      { bucket: 'value_mismatch', taxTotal: 700, expiring: false },
      { bucket: 'matched', taxTotal: 5000, expiring: true },
    ] as unknown as DispositionRow[];
    const risk = itcAtRisk(rows, { expiringWindowDays: 30 });
    expect(risk.buckets).toEqual({ bucket3: 900, bucket9: 2160, bucket2Expiring: 500 });
    expect(risk.total).toBe(3560);
    expect(risk.basis).toMatch(/buckets 3 \+ 9 \+ the expiring portion of 2/);
    expect(risk.basis).toMatch(/30d/);
  });

  it('treats the expiring window as an input, and never flags a safe bucket', () => {
    const dataset = {
      gstr2b: [row2b('x1', ACME, 'INV-120', '2027-11-05', { taxable: 1000, cgst: 90, sgst: 90 })],
      vouchers: [
        bill('INV-120', 'wx1', '2027-11-05', ACME, { taxable: 1000, cgst: 90, sgst: 90 }),
        bill('INV-121', 'wx2', '2027-11-05', BETA, { taxable: 1000, igst: 180 }),
      ],
    };
    const near = options({ period: '2027-11', from: '2027-11-01', to: '2027-11-30', asOf: '2028-11-10', fyEndYear: 2028, expiringWindowDays: 30 });
    const board30 = reconcile2b({ ...emptyDataset('2028-11-10'), ...dataset }, near);
    const chased = rowFor(board30.rows, 'bk-wx2');
    expect(chased.bucket).toBe('in_books_not_2b');
    expect(chased.daysToWall).toBe(20);
    expect(chased.expiring).toBe(true);
    // A matched row 20 days from its wall is not at risk — the credit is already safe.
    expect(rowFor(board30.rows, '2b-x1').expiring).toBe(false);
    const board5 = reconcile2b(
      { ...emptyDataset('2028-11-10'), ...dataset },
      { ...near, expiringWindowDays: 5 },
    );
    expect(rowFor(board5.rows, 'bk-wx2').expiring).toBe(false);
    // The bucket-3 credit is at risk either way; the window only decides whether it is called expiring.
    expect(board5.itcAtRisk).toBe(180);
    expect(board30.itcAtRisk).toBe(180);
  });
});

describe('decisions are durable history, not a status field', () => {
  const decision = (over: Partial<ItcDecisionRecord> = {}): ItcDecisionRecord => ({
    period: PERIOD,
    docRef: '29AABCA1234F1Z5/INV01',
    bucket: 'matched',
    decidedBy: 'CA Meera',
    decidedAt: '2026-11-05T10:00:00.000Z',
    actionTaken: 'Claimed in 3B line 4',
    ...over,
  });

  it('keeps the latest answer per document, newest first, and filters by period', () => {
    const dataset = {
      itcDecisions: [
        decision({ decidedAt: '2026-11-05T10:00:00.000Z', actionTaken: 'first answer' }),
        decision({ decidedAt: '2026-11-20T10:00:00.000Z', actionTaken: 'amended after 1A' }),
        decision({ docRef: 'OTHER/INV77', decidedAt: '2026-11-06T10:00:00.000Z' }),
        decision({ period: '2026-09', decidedAt: '2026-10-05T10:00:00.000Z' }),
      ],
    };
    const live = readItcDecisions(dataset as unknown as ErpDataset, PERIOD);
    expect(live.map((row) => row.docRef)).toEqual(['29AABCA1234F1Z5/INV01', 'OTHER/INV77']);
    expect(live[0].actionTaken).toBe('amended after 1A');
    expect(readItcDecisions(dataset as unknown as ErpDataset)).toHaveLength(3);
  });

  it('drops a stored row it cannot read instead of guessing a bucket', () => {
    const dataset = {
      itcDecisions: [
        decision(),
        { period: PERIOD, docRef: 42, bucket: 'matched', decidedBy: 'x', decidedAt: 'now', actionTaken: '' },
        { period: PERIOD, docRef: 'X/1', bucket: 7, decidedBy: 'x', decidedAt: 'now', actionTaken: '' },
      ],
    };
    expect(readItcDecisions(dataset as unknown as ErpDataset)).toHaveLength(1);
  });

  it('the board adopts a recorded decision: its owner, its action, its stamp', () => {
    const { rows } = board(
      {
        gstr2b: [row2b('dc1', ACME, 'INV-01', '2026-10-02', { taxable: 10000, cgst: 900, sgst: 900 })],
        vouchers: [bill('INV-01', 'vdc1', '2026-10-02', ACME, { taxable: 10000, cgst: 900, sgst: 900 })],
        itcDecisions: [decision({ bucket: 'value_mismatch', decidedBy: 'CA Meera', actionTaken: 'Supplier asked to amend' })],
      },
    );
    const row = rowFor(rows, '2b-dc1');
    expect(row.docRef).toBe('29AABCA1234F1Z5/INV01');
    expect(row.owner).toBe('CA Meera');
    expect(row.ownerSource).toBe('decision');
    expect(row.actionTaken).toBe('Supplier asked to amend');
    expect(row.decidedAt).toBe('2026-11-05T10:00:00.000Z');
    // The engine still reports the bucket it computed: a decision records who owns the line, not what
    // the money is, so a mis-keyed bucket cannot silently rewrite the return.
    expect(row.bucket).toBe('matched');
  });

  it('ignores a decision handed over out of order by taking the newer stamp', () => {
    const { rows } = board(
      { gstr2b: [row2b('dc2', ACME, 'INV-02', '2026-10-02', { taxable: 1000, cgst: 90, sgst: 90 })] },
      {
        decisions: [
          decision({ docRef: '29AABCA1234F1Z5/INV02', decidedAt: '2026-11-20T00:00:00.000Z', decidedBy: 'Newer owner', actionTaken: 'newer' }),
          decision({ docRef: '29AABCA1234F1Z5/INV02', decidedAt: '2026-11-05T00:00:00.000Z', decidedBy: 'Older owner', actionTaken: 'older' }),
        ],
      },
    );
    expect(rowFor(rows, '2b-dc2').owner).toBe('Newer owner');
    expect(rowFor(rows, '2b-dc2').actionTaken).toBe('newer');
  });

  it('writes a sentence an auditor can read, including the override (§29.2 line 2868)', () => {
    const stamp = itcDecisionStamp(
      decision({
        bucket: 'time_barred',
        toleranceUsed: 'one_rupee',
        journalId: 'j-99',
        overrideApprover: 'Partner Ravi',
        overrideReason: 'supplier filed late, section 16(4) relief claimed',
      }) as ItcDecision,
    );
    expect(stamp).toContain(`${PERIOD} · 29AABCA1234F1Z5/INV01`);
    expect(stamp).toContain('bucket Time-barred (s.16(4))');
    expect(stamp).toContain('action: Claimed in 3B line 4');
    expect(stamp).toContain('tolerance one_rupee');
    expect(stamp).toContain('reversal journal j-99');
    expect(stamp).toContain('override approved by Partner Ravi — supplier filed late, section 16(4) relief claimed');
    expect(stamp).not.toMatch(/^\{/);
    expect(itcDecisionStamp(decision({ actionTaken: '' }) as ItcDecision)).toContain('no action recorded');
  });
});

describe('reversalEntriesFor: one draft per rule (§29.3 line 2869)', () => {
  it('splits two blocked categories into two drafts instead of dumping them into one table row', () => {
    const { rows } = board({
      gstr2b: [
        row2b('rv1', ACME, 'INV-200', '2026-10-07', { taxable: 50000, cgst: 4500, sgst: 4500 }),
        row2b('rv2', BETA, 'INV-201', '2026-10-08', { taxable: 8000, cgst: 720, sgst: 720 }),
      ],
      vouchers: [
        bill('INV-200', 'rvb1', '2026-10-07', ACME, { taxable: 50000, cgst: 4500, sgst: 4500 }, 'Motor Vehicles — Company Car'),
        bill('INV-201', 'rvb2', '2026-10-08', BETA, { taxable: 8000, cgst: 720, sgst: 720 }, 'Staff Welfare — Food & Beverages'),
      ],
    });
    const drafts = reversalEntriesFor(rows, options());
    expect(drafts).toHaveLength(2);
    expect(drafts.map((draft) => draft.rule).sort()).toEqual(['S17(5)-food', 'S17(5)-vehicle']);
    const car = drafts.find((draft) => draft.rule === 'S17(5)-vehicle');
    expect(car?.amounts).toEqual(heads({ CGST: 4500, SGST: 4500 }));
    expect(car?.total).toBe(9000);
    expect(car?.voucherNumbers).toEqual(['INV-200']);
    expect(car?.gstr9Table).toBe('7E');
    expect(car?.journals.length).toBeGreaterThan(0);
    expect(car?.journals.every((journal) => journal.debitLedger.startsWith('ITC Reversed'))).toBe(true);
    expect(car?.journals.every((journal) => journal.amount > 0)).toBe(true);
    expect(car?.formula).toBeTruthy();
    expect(car?.inputs.length).toBeGreaterThan(0);
    // GSTR-9 Table 7 is read per rule, so the food draft must not carry the car.
    expect(drafts.find((draft) => draft.rule === 'S17(5)-food')?.voucherNumbers).toEqual(['INV-201']);
  });

  it('raises a time-bar write-off for expired credit and nothing for a clean month', () => {
    const opts = options({
      period: '2027-04',
      from: '2027-04-01',
      to: '2027-04-30',
      asOf: '2027-07-01',
      fyEndYear: 2028,
      gstr9FiledOn: '2027-06-15',
    });
    const expired = reconcile2b(
      { ...emptyDataset('2027-07-01'), vouchers: [bill('INV-210', 'ex1', '2027-04-10', ACME, { taxable: 12000, igst: 2160 })] },
      opts,
    );
    const drafts = reversalEntriesFor(expired.rows, opts);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].rule).toBe('S16(4)-time-bar');
    expect(drafts[0].amounts).toEqual(heads({ IGST: 2160 }));
    expect(drafts[0].voucherIds).toEqual(['ex1']);
    expect(drafts[0].inputs.map((input) => input.value)).toContain('2027-06-15');

    const clean = board({
      gstr2b: [row2b('ok1', ACME, 'INV-220', '2026-10-02', { taxable: 1000, cgst: 90, sgst: 90 })],
      vouchers: [bill('INV-220', 'okb1', '2026-10-02', ACME, { taxable: 1000, cgst: 90, sgst: 90 })],
    });
    expect(reversalEntriesFor(clean.rows, options())).toHaveLength(0);
  });

  it('puts the Rule 42 computation ahead of the blocked drafts', () => {
    const rule42 = { commonCredit: heads({ CGST: 600, SGST: 600 }), exemptTurnover: 100000, totalTurnover: 150000 };
    const { rows, proRata } = board(
      {
        gstr2b: [row2b('r42', ACME, 'INV-230', '2026-10-12', { taxable: 4000, cgst: 360, sgst: 360 })],
        vouchers: [bill('INV-230', 'r42b', '2026-10-12', ACME, { taxable: 4000, cgst: 360, sgst: 360 })],
      },
      { rule42 },
    );
    const drafts = reversalEntriesFor(rows, options({ rule42 }));
    expect(drafts[0].rule).toBe('R42-ratio');
    expect(drafts[0].total).toBe(800);
    expect(proRata).toEqual({ required: 800, assigned: 720, partial: 0, unallocated: 80 });
  });
});

describe('§29.4 IMS: the consent layer', () => {
  const decision = (over: Partial<ImsDecisionRecord> = {}): ImsDecisionRecord => ({
    docRef: '29AABCA1234F1Z5/INV01',
    direction: 'buyer',
    action: 'accept',
    note: 'Agreed with the supplier',
    decidedBy: 'CA Meera',
    decidedAt: '2026-11-05T10:00:00.000Z',
    ...over,
  });

  it('labels every state the transition table can move between', () => {
    const states = Object.keys(IMS_TRANSITIONS) as (keyof typeof IMS_TRANSITIONS)[];
    expect(states).toHaveLength(7);
    expect(Object.keys(IMS_STATUS_LABEL).sort()).toEqual([...states].sort());
    for (const state of states) {
      // No self-transition: that is how the reducer spots an illegal move.
      expect(IMS_TRANSITIONS[state]).not.toContain(state);
      expect(IMS_STATUS_LABEL[state].source).toMatch(/§29\.4 line 28\d\d/);
    }
    expect(imsCanMove('pending', 'accepted')).toBe(true);
    expect(imsCanMove('not_shown', 'accepted')).toBe(false);
    expect(imsCanMove('overridden_by_law', 'pending')).toBe(false);
  });

  it('refuses an illegal move by leaving the state where it was', () => {
    expect(statusAfterDecision('not_shown', decision() as ImsDecision)).toBe('not_shown');
    expect(statusAfterDecision('pending', decision() as ImsDecision)).toBe('accepted');
    expect(statusAfterDecision('pending', decision({ action: 'reject', reasonCode: 'duplicate' }) as ImsDecision)).toBe('rejected');
    expect(statusAfterDecision('pending', decision({ action: 'partly', valueAccepted: 500 }) as ImsDecision)).toBe('partly');
    expect(statusAfterDecision('pending', decision({ action: 'hold' }) as ImsDecision)).toBe('held');
    // accepted → pending is not a thing: a filed consent is amended, not withdrawn.
    expect(statusAfterDecision('accepted', decision({ action: 'hold' }) as ImsDecision)).toBe('accepted');
    expect(statusAfterDecision('rejected', decision() as ImsDecision)).toBe('accepted');
  });

  it('replays a document’s history oldest-first into today’s state', () => {
    const dataset = {
      imsDecisions: [
        decision({ action: 'reject', reasonCode: 'rate_dispute', decidedAt: '2026-11-05T10:00:00.000Z', note: 'Rate disputed' }),
        decision({ decidedAt: '2026-04-02T10:00:00.000Z', note: 'Accepted first, out of order in the slice' }),
        decision({ action: 'hold', decidedAt: '2026-11-20T10:00:00.000Z', note: 'Held after the supplier filed 1A' }),
      ],
    } as unknown as ErpDataset;
    // pending → accepted → rejected → held: all three moves are legal, and the order matters.
    expect(imsStatusFor(dataset, 'buyer', '29AABCA1234F1Z5/INV01')).toBe('held');
    expect(imsStatusFor(dataset, 'supplier', '29AABCA1234F1Z5/INV01')).toBe('pending');
    expect(imsStatusFor(dataset, 'buyer', 'UNKNOWN')).toBe('pending');
    const live = readImsDecisions(dataset);
    expect(live).toHaveLength(1);
    expect(live[0].action).toBe('hold');
    expect(live[0].decidedAt).toBe('2026-11-20T10:00:00.000Z');
  });

  it('validates a decision the way §29.4 lines 2886-2887 require', () => {
    expect(validateImsDecision(decision() as ImsDecision)).toEqual([]);
    expect(validateImsDecision(decision({ note: '   ' }) as ImsDecision).join(' ')).toMatch(/free text is mandatory/);
    expect(validateImsDecision(decision({ action: 'reject' }) as ImsDecision).join(' ')).toMatch(/five reason codes/);
    expect(validateImsDecision(decision({ action: 'partly' }) as ImsDecision).join(' ')).toMatch(/needs the accepted value/);
    expect(validateImsDecision(decision({ action: 'partly', valueAccepted: 0 }) as ImsDecision).join(' ')).toMatch(/needs the accepted value/);
    expect(validateImsDecision(decision({ reasonCode: 'made_up' }) as ImsDecision).join(' ')).toMatch(/Unknown reject reason code/);
    expect(validateImsDecision(decision({ action: 'reject', reasonCode: 'duplicate', note: 'Twice in 2B' }) as ImsDecision)).toEqual([]);
    expect(IMS_REJECT_REASONS.map((entry) => entry.code)).toEqual([
      'goods_not_received',
      'wrong_quantity',
      'already_booked',
      'duplicate',
      'rate_dispute',
    ]);
  });

  it('says which amendment path a disagreement takes (§27.1 line 2645)', () => {
    expect(amendmentDirection({ status: 'accepted', periodFiledGstr1: true, insideGstr1aWindow: true })).toEqual({
      target: 'none',
      reason: 'Nothing to amend — accepted in IMS.',
    });
    expect(amendmentDirection({ status: 'rejected', periodFiledGstr1: false, insideGstr1aWindow: true }).target).toBe('IMS only');
    expect(amendmentDirection({ status: 'held', periodFiledGstr1: true, insideGstr1aWindow: true }).target).toBe('GSTR-1A');
    expect(amendmentDirection({ status: 'held', periodFiledGstr1: true, insideGstr1aWindow: false }).target).toBe('GSTR-1 next period');
  });

  it('tests overridden_by_law on all three statutory conditions together (§29.4 line 2884)', () => {
    const all = { validDocumentHeld: true, goodsReceived: true, taxPaidBySupplier: true, reflectedIn2b: true };
    expect(overriddenByLaw(all).eligible).toBe(true);
    expect(overriddenByLaw(all).tests).toHaveLength(3);
    const unpaid = overriddenByLaw({ ...all, taxPaidBySupplier: false });
    expect(unpaid.eligible).toBe(false);
    expect(unpaid.tests[2].passed).toBe(false);
    // Paid but not yet reflected in 2B is the same failure: the third test is a conjunction.
    expect(overriddenByLaw({ ...all, reflectedIn2b: false }).eligible).toBe(false);
    expect(overriddenByLaw({ ...all, goodsReceived: false }).tests.filter((test) => !test.passed)).toHaveLength(1);
  });

  it('keeps bulk accept to rows with no mismatch (§29.4 line 2885)', () => {
    const rows = [
      { id: 'a', bucket: 'matched', difference: 0, docName: 'Matched' },
      { id: 'b', bucket: 'matched', difference: 12, docName: 'Rate / tax-type mismatch' },
      { id: 'c', bucket: 'in_books_not_2b', difference: 0, docName: 'In books, not in 2B' },
    ] as unknown as DispositionRow[];
    const gate = bulkAcceptable(rows);
    expect(gate.ids).toEqual(['a']);
    expect(gate.refused.map((refused) => refused.id)).toEqual(['b', 'c']);
    expect(gate.refused[0].reason).toMatch(/bulk accept is limited to rows with no mismatch/);
  });

  it('names the direction, the state and the evidence in the change-log sentence', () => {
    const stamp = imsDecisionStamp(
      decision({ action: 'partly', valueAccepted: 1500.5, reasonCode: 'rate_dispute', irn: 'ABC123' }) as ImsDecision,
    );
    expect(stamp).toContain('Buyer 29AABCA1234F1Z5/INV01');
    expect(stamp).toContain('IMS Partly accepted');
    expect(stamp).toContain('Agreed with the supplier');
    expect(stamp).toContain('value accepted ₹1500.50');
    expect(stamp).toContain('reason rate_dispute');
    expect(stamp).toContain('IRN ABC123');
    expect(stamp).not.toMatch(/^\{/);
    expect(imsDecisionStamp(decision({ direction: 'supplier' }) as ImsDecision)).toContain('Supplier');
    expect(imsDecisionStamp(decision({ action: 'hold' }) as ImsDecision)).toContain('IMS Hold for later');
    expect(imsDecisionStamp(decision({ action: 'reject', reasonCode: 'duplicate' }) as ImsDecision)).toContain('IMS Rejected');
  });
});
