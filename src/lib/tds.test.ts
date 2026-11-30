import { describe, expect, it } from 'vitest';
import type { ErpDataset, TdsChallan, Voucher } from '@/types/erp';
import { emptyDataset } from './dataset';
import {
  ACT_CUTOVER,
  CHALLAN_HEADS,
  FORM_TRANSITION,
  GOODS_1H_PARTY_TEST,
  GOVERNING_CITES,
  HIGHER_PAN_RATE,
  LATE_FEE_PER_DAY,
  PAN_UPLIFT_EXCEPTION_CEILING,
  SELLER_TURNOVER_206C_1H,
  TCS_VALUE_TEST,
  TCS_TYPES,
  TDS_SECTIONS,
  THRESHOLD_194Q,
  WITHDRAWAL_206C_1H,
  actVersionFor,
  assessmentYearOf,
  challanBalance,
  challanPeriod,
  challanSubHeadOf,
  complianceEvent,
  computeTds,
  computeTcs,
  depositDueDate,
  financialYearStartYear,
  form141DueDate,
  formFor,
  impliedDeductions,
  interestMonths,
  isValidBsr,
  isValidPan,
  isValidTan,
  lateFee,
  matchDeductees,
  panFromGstin,
  panStatusFor,
  parseTracesCsv,
  periodTag,
  quarterOf,
  quarterWindow,
  readComplianceEvents,
  requires194Q,
  requires206C,
  resolveSection,
  searchSections,
  statementDueDate,
  suggestSectionsForVoucher,
  taxYearOf,
  tcsCodeForItem,
  tcsNonCollectionRate,
  validateChallan,
} from './tds';

function voucher(patch: Partial<Voucher> = {}): Voucher {
  return {
    id: 'v-1',
    clientId: 'c-1',
    number: 'PUR-9001',
    type: 'purchase',
    date: '2025-11-05',
    partyName: 'Alpha Contractors LLP',
    lines: [{ ledgerName: 'Contracting charges', taxable: 200000, gstRate: 18 }],
    subtotal: 200000,
    cgst: 36000,
    sgst: 36000,
    igst: 0,
    total: 272000,
    createdAt: '2025-11-05T10:00:00.000Z',
    status: 'posted',
    ...patch,
  };
}

function datasetWith(patch: Partial<ErpDataset> = {}): ErpDataset {
  return { ...emptyDataset('2026-01-15'), ...patch };
}

function challan(patch: Partial<TdsChallan> = {}): TdsChallan {
  return {
    id: 'ch-1',
    bsr: '0509120',
    cin: '050912000012345',
    depositDate: '2025-10-07',
    head: '194C - Contracts',
    quarter: 'Q2',
    amount: 4000,
    ...patch,
  };
}

/* ------------------------------------------------------------------ *
 * 1. Rate resolution, including the u/s 206AA consequence
 * ------------------------------------------------------------------ */

describe('rate resolution (§30.2 lines 2928-2936)', () => {
  it('splits 194C by party class', () => {
    const firm = computeTds({ sectionKey: '194C', amount: 200000, panAvailable: true, deducteeClass: 'firm', onDate: '2025-11-05' });
    const individual = computeTds({ sectionKey: '194C', amount: 200000, panAvailable: true, deducteeClass: 'individual', onDate: '2025-11-05' });
    expect([firm.rate, individual.rate]).toEqual([2, 1]);
    expect([firm.amount, individual.amount]).toEqual([4000, 2000]);
    expect(firm.applicable).toBe(true);
  });

  it('escalates to 20% when the PAN is not on file (u/s 206AA)', () => {
    const withPan = computeTds({ sectionKey: '194C', amount: 200000, panAvailable: true, deducteeClass: 'firm', onDate: '2025-11-05' });
    const without = computeTds({ sectionKey: '194C', amount: 200000, panAvailable: false, deducteeClass: 'firm', onDate: '2025-11-05' });
    expect(withPan.escalated).toBe(false);
    expect(without.escalated).toBe(true);
    expect(without.rate).toBe(HIGHER_PAN_RATE);
    expect(without.amount).toBe(40000);
    expect(without.escalationReason).toContain('206AA');
  });

  it('re-computes at the normal rate when the PAN flips back to valid', () => {
    const inoperative = computeTds({
      sectionKey: '194H', amount: 120000, panAvailable: true, panStatus: 'inoperative', onDate: '2025-11-05',
    });
    const valid = computeTds({ sectionKey: '194H', amount: 120000, panAvailable: true, panStatus: 'valid', onDate: '2025-11-05' });
    expect(inoperative.rate).toBe(HIGHER_PAN_RATE);
    // App. J.2 line 4945 seeds commission / brokerage at 2% (the 2024 cut from 5%).
    expect(valid.rate).toBe(2);
    expect(valid.amount).toBe(2400);
    expect(valid.escalated).toBe(false);
  });

  it('caps the uplift at 5% for 194O and 194Q', () => {
    expect(PAN_UPLIFT_EXCEPTION_CEILING).toBe(5);
    const marketplace = computeTds({ sectionKey: '194O', amount: 400000, panAvailable: false, onDate: '2025-11-05' });
    expect(marketplace.rate).toBe(5);
    const goods = computeTds({
      sectionKey: '194Q', amount: 6000000, panAvailable: false, deducteeClass: 'firm', onDate: '2025-11-05',
    });
    expect(goods.rate).toBe(5);
  });

  it('takes salary TDS from the payroll engine, never a flat rate', () => {
    const bare = computeTds({ sectionKey: '192', amount: 1200000, panAvailable: true, onDate: '2025-11-05' });
    expect(bare.amount).toBe(0);
    expect(bare.issues.join(' ')).toContain('payroll');
    const slotted = computeTds({ sectionKey: '192', amount: 1200000, panAvailable: true, onDate: '2025-11-05', slabRate: 10 });
    expect(slotted.amount).toBe(120000);
  });

  it('honours a DTAA lower rate on 195 and flags the resident-only types', () => {
    const treaty = computeTds({
      sectionKey: '195', amount: 500000, panAvailable: true, deducteeClass: 'non_resident', onDate: '2025-11-05', treatyRate: 10,
    });
    expect(treaty.rate).toBe(10);
    expect(treaty.form).toBe('27Q');
    const residentMismatch = computeTds({
      sectionKey: '194-IA', amount: 6000000, panAvailable: true, deducteeClass: 'non_resident', onDate: '2025-11-05',
    });
    expect(residentMismatch.issues.join(' ')).toContain('144');
  });

  it('refuses a withdrawn provision on a later voucher', () => {
    const goods = computeTds({ sectionKey: '194C', amount: 200000, panAvailable: true, onDate: '2025-11-05' });
    expect(goods.form).toBe('26Q');
    const bullion = TCS_TYPES.find((row) => row.key === 'bullion');
    expect(bullion?.withdrawnOn ?? null).not.toBe(WITHDRAWAL_206C_1H);
    const after = requires206C({ typeKey: 'goods_1h', amount: 6000000, onDate: '2026-05-10' });
    expect(after.applies).toBe(false);
    expect(after.reason.toLowerCase()).toContain('withdraw');
  });
});

/* ------------------------------------------------------------------ *
 * 2. Quarter and period boundaries — SPEC-155 / TC-330
 * ------------------------------------------------------------------ */

describe('the 1 April 2026 transition (SPEC-155 line 2914)', () => {
  it('places 31 March and 1 April in different quarters and years', () => {
    expect(quarterOf('2026-03-31')).toBe('Q4');
    expect(quarterOf('2026-04-01')).toBe('Q1');
    expect(financialYearStartYear('2026-03-31')).toBe(2025);
    expect(financialYearStartYear('2026-04-01')).toBe(2026);
    expect(actVersionFor('2026-03-31')).toBe('1961');
    expect(actVersionFor('2026-04-01')).toBe('2025');
    expect(ACT_CUTOVER).toBe('2026-04-01');
  });

  it('relabels Assessment Year as Tax Year only from 1 April 2026', () => {
    expect(periodTag('2026-03-31')).toEqual({ version: '1961', label: 'Assessment Year', value: '2026-27' });
    expect(periodTag('2026-04-01')).toEqual({ version: '2025', label: 'Tax Year', value: '2026-27' });
    expect(taxYearOf('2026-04-01')).toBe('2026-27');
    expect(assessmentYearOf('2026-03-31')).toBe('2026-27');
  });

  it('emits 26Q for a Q4 FY 2025-26 deduction and 140 for a Q1 TY 2026-27 one', () => {
    expect(formFor('194C', '2026-03-31')?.form).toBe('26Q');
    expect(formFor('194C', '2026-04-01')?.form).toBe('140');
    expect(computeTds({ sectionKey: '194C', amount: 200000, panAvailable: true, onDate: '2026-03-31' }).dueDate).toBe('2026-05-31');
    expect(computeTds({ sectionKey: '194C', amount: 200000, panAvailable: true, onDate: '2026-04-01' }).dueDate).toBe('2026-07-31');
    expect(statementDueDate({ form: '144', quarter: 'Q4', fyStartYear: 2026, actVersion: '2025' })).toBe('2027-04-15');
  });

  it('keeps the March deposit and the Form 141 clock distinct', () => {
    expect(depositDueDate('2026-03-20')).toBe('2026-04-30');
    expect(depositDueDate('2026-02-20')).toBe('2026-03-07');
    // §30.1 line 2905 — Form 141 is "within 30 days of the month-end", not the
    // quarterly cycle: a 10 Feb deduction lands on 30 Mar (28 Feb + 30 days).
    expect(form141DueDate('2026-02-10')).toBe('2026-03-30');
    expect(form141DueDate('2026-03-31')).toBe('2026-04-30');
    expect(quarterWindow('Q2', 2025)).toEqual({ from: '2025-07-01', to: '2025-09-30' });
    const q4 = challanPeriod(challan({ quarter: 'Q4', depositDate: '2026-04-20' }));
    expect(q4?.fyStartYear).toBe(2025);
  });

  it('anchors a challan to the quarter it pays, not the month it was filed (§30.3 line 2940)', () => {
    // March deductions may go to 30 April; a Q4 challan deposited then still
    // belongs to FY 2025-26. Sliding it a year further strands the deposit
    // against an empty quarter and TRACES raises a short-payment demand.
    const q4April = challanPeriod(challan({ quarter: 'Q4', depositDate: '2026-04-20' }));
    expect(q4April?.window).toEqual({ from: '2026-01-01', to: '2026-03-31' });
    expect(q4April?.periodLabel).toBe('Assessment Year 2026-27');
    expect(q4April?.actVersion).toBe('1961');
    const q4Inside = challanPeriod(challan({ quarter: 'Q4', depositDate: '2026-02-07' }));
    expect(q4Inside?.fyStartYear).toBe(2025);
    const q3January = challanPeriod(challan({ quarter: 'Q3', depositDate: '2026-01-31' }));
    expect(q3January?.fyStartYear).toBe(2025);
    expect(q3January?.window).toEqual({ from: '2025-10-01', to: '2025-12-31' });
    const q2October = challanPeriod(challan({ quarter: 'Q2', depositDate: '2025-10-07' }));
    expect(q2October?.fyStartYear).toBe(2025);
    expect(challanPeriod(challan({ quarter: 'Q9', depositDate: '2026-02-07' }))).toBeNull();
  });

  it('counts a month or part of a month for interest (TC-336)', () => {
    expect(interestMonths('2025-06-02', '2025-07-08')).toBe(2);
    expect(interestMonths('2025-06-02', '2025-06-30')).toBe(1);
    expect(interestMonths('2025-07-08', '2025-06-02')).toBe(0);
  });

  it('caps the late fee at the tax in the statement (s.427)', () => {
    expect(LATE_FEE_PER_DAY).toBe(200);
    expect(lateFee(10, 50000)).toBe(2000);
    expect(lateFee(1000, 50000)).toBe(50000);
    expect(lateFee(0, 50000)).toBe(0);
  });
});

/* ------------------------------------------------------------------ *
 * 3. Appendix J seed integrity
 * ------------------------------------------------------------------ */

describe('App. J ships as versioned reference data', () => {
  it('cites a document line for every section and collection type', () => {
    // A row may carry a compound citation ("App. J.2 line 4941 / App. J.1 line
    // 4919") plus an inline gloss in brackets; every cited part has to name a
    // real line of the blueprint. The gloss is stripped first because it can
    // itself contain a slash ("₹50,000 / ₹1 lakh senior").
    const CITE = /^(?:(?:App\. J\.\d|§30\.\d|SPEC-\d+) lines? \d{4}(?:-\d{4})?)$/;
    const everyPartCites = (value: string) =>
      value.replace(/ \([^)]*\)/g, '').split(' / ').every((part) => CITE.test(part.trim()));
    for (const row of TDS_SECTIONS) {
      expect(everyPartCites(row.sourceRef)).toBe(true);
      expect(row.sourceRef).toContain('App. J.2');
      expect(row.key).toBeTruthy();
      expect(row.legacySection).toBeTruthy();
      expect(row.act2025).toMatch(/^(39[0-9]|195|197|206AA)/);
      expect(['primary', 'secondary', 'folklore']).toContain(row.confidence);
    }
    for (const row of TCS_TYPES) {
      expect(everyPartCites(row.sourceRef)).toBe(true);
      expect(/App\. J\.3|§30\.2/.test(row.sourceRef)).toBe(true);
      expect(row.event).toBeTruthy();
    }
  });

  it('keeps the form pair table verbatim from §30.1', () => {
    expect(FORM_TRANSITION).toHaveLength(11);
    expect(FORM_TRANSITION.map((row) => row.sourceRef)).toEqual(
      Array.from({ length: 11 }, (_unused, index) => `§30.1 line ${2901 + index}`),
    );
    expect(FORM_TRANSITION.find((row) => row.legacy === 'Form 24Q')?.next).toBe('Form 138');
    expect(FORM_TRANSITION.find((row) => row.legacy === 'Form 27EQ')?.next).toBe('Form 143');
    expect(GOVERNING_CITES.map((row) => row.cite)).toEqual(['s.397(3)(b) read with Rule 219', 'Rule 218', 'Rule 215', 's.398(3)(a)', 's.427']);
  });

  it('marks only the four challan-cum-statement types', () => {
    expect(TDS_SECTIONS.filter((row) => row.challanCumStatement).map((row) => row.key).sort()).toEqual(
      ['194-IA', '194-IB', '194-IC', '194-ID'],
    );
    expect(TDS_SECTIONS.filter((row) => row.rateBasis === 'slab').map((row) => row.key)).toEqual(['192']);
  });

  it('uses only the seeded challan heads', () => {
    const majors = new Set(CHALLAN_HEADS.map((head) => head.major));
    for (const row of TDS_SECTIONS) {
      if (!row.selectable) continue;
      expect(majors.has(row.challanHead)).toBe(true);
      expect(row.challanSubHead.length).toBeGreaterThan(3);
    }
    expect(challanSubHeadOf('194-IA - Property (0005)')).toBe('0005');
  });

  it('finds the old number as a synonym, never as the key (App. J.5 line 4991)', () => {
    expect(resolveSection('194J')?.key).toBe('194J');
    expect(resolveSection('393 + payment code')?.legacySection).toBeTruthy();
    expect(searchSections('194J').length).toBeGreaterThan(0);
    expect(searchSections('brokerage').map((row) => row.key)).toContain('194H');
    expect(searchSections('nonexistent-thing').length).toBe(0);
  });

  it('derives the PAN from the GSTIN only when the format is right', () => {
    expect(panFromGstin('29AAABC1234D1Z5')).toBe('AAABC1234D');
    expect(panFromGstin('29A')).toBeNull();
    expect(isValidPan('AAABC1234D')).toBe(true);
    expect(isValidPan('AAABC1234D5')).toBe(false);
    expect(isValidTan('ABCD12345E')).toBe(true);
    expect(isValidTan('ABC12345E')).toBe(false);
    expect(isValidBsr('0509120')).toBe(true);
    expect(isValidBsr('050912001')).toBe(false);
    expect(panStatusFor({ gstin: '29AAABC1234D1Z5' }).status).toBe('valid');
    expect(panStatusFor({}).status).toBe('missing');
    expect(panStatusFor({ gstin: '29XX' }).status).toBe('missing');
  });
});

/* ------------------------------------------------------------------ *
 * 4. Challan over / short payment arithmetic
 * ------------------------------------------------------------------ */

describe('challan balance (§30.3 lines 2944-2950)', () => {
  const rows = [
    { id: 'd-1', voucherNumber: 'PUR-1', section: '194C', quarter: 'Q2', date: '2025-07-10', amount: 4000, base: 200000, deducteeName: 'Alpha', deducteePan: 'AAABC1234D', source: 'recorded' as const },
    { id: 'd-2', voucherNumber: 'PUR-2', section: '194C', quarter: 'Q2', date: '2025-08-10', amount: 6000, base: 300000, deducteeName: 'Beta', deducteePan: 'AAABC1234E', source: 'recorded' as const },
  ];

  it('reports a shortfall and charges interest on the unpaid part', () => {
    const balance = challanBalance({
      deductions: rows,
      challans: [challan({ amount: 7000 })],
      quarter: 'Q2',
      fyStartYear: 2025,
      today: '2025-11-30',
    });
    const head = balance.rows.find((row) => row.section === '194C');
    expect(head?.deducted).toBe(10000);
    expect(head?.deposited).toBe(7000);
    expect(head?.attributable).toBe(7000);
    expect(head?.shortfall).toBe(3000);
    expect(head?.excess).toBe(0);
    expect(head?.state).toBe('short');
    expect(head?.depositInterest).toBeGreaterThan(0);
    // FIFO: the July row is covered first
    expect(head?.lines[0].deposited).toBe(4000);
    expect(head?.lines[1].deposited).toBe(3000);
  });

  it('flags an over-deposit and the orphan challan that caused it', () => {
    const balance = challanBalance({
      deductions: rows,
      challans: [challan({ amount: 10000, cin: '050912000011111' }), challan({ id: 'ch-2', amount: 2500, cin: '050912000022222' })],
      quarter: 'Q2',
      fyStartYear: 2025,
      today: '2025-11-30',
    });
    const head = balance.rows.find((row) => row.section === '194C');
    expect(head?.excess).toBe(2500);
    expect(head?.state).toBe('excess');
    const orphan = balance.allocations.find((entry) => entry.challanId === 'ch-2');
    expect(orphan?.allocated).toBe(0);
    expect(head?.orphanChallans).toBe(1);
  });

  it('validates the challan fields the register needs', () => {
    expect(validateChallan(challan({ bsr: '' })).errors.join(' ')).toContain('BSR');
    expect(validateChallan(challan({ cin: '' })).errors.join(' ')).toContain('serial');
    expect(validateChallan(challan({ bsr: '050912001' })).warnings.join(' ')).toContain('7 digits');
    expect(validateChallan(challan({})).ok).toBe(true);
  });
});

/* ------------------------------------------------------------------ *
 * 5. TCS thresholds and the 206C(1H) withdrawal
 * ------------------------------------------------------------------ */

describe('TCS triggers (§30.2 line 2936, App. J.3)', () => {
  it('triggers 194Q only on the bill that crosses ₹50 lakh', () => {
    expect(THRESHOLD_194Q).toBe(5000000);
    const before = requires194Q({ priorAggregate: 4000000, amount: 500000 });
    expect(before.applies).toBe(false);
    const crossing = requires194Q({ priorAggregate: 4800000, amount: 500000 });
    expect(crossing.applies).toBe(true);
    expect(crossing.crossing).toBe(true);
    // §30.2 line 2931 — only the excess over ₹50 lakh on the crossing bill is
    // taxed; the ₹4.8 lakh already billed stays as filed.
    expect(crossing.taxableBase).toBe(300000);
    const later = requires194Q({ priorAggregate: 5300000, amount: 400000 });
    expect(later.crossing).toBe(false);
    expect(later.taxableBase).toBe(400000);
    const computed = computeTds({
      sectionKey: '194Q', amount: 500000, panAvailable: true, deducteeClass: 'firm', onDate: '2025-11-05', runningAggregate: 4800000,
    });
    expect(computed.base).toBe(300000);
    // App. J.2 line 4959 seeds 194Q at 0.5%, so the crossing bill gives ₹1,500.
    expect(computed.amount).toBe(1500);
  });

  it('applies the ₹50 lakh per-party FY test and the ₹1 crore turnover floor', () => {
    expect(TCS_VALUE_TEST).toBe(1000000);
    expect(SELLER_TURNOVER_206C_1H).toBe(10000000);
    expect(GOODS_1H_PARTY_TEST).toBe(5000000);
    // 206C(1H) is a running per-buyer FY test (§30.2 line 2931), so the value
    // check reads the aggregate, not this bill alone. Dates stay in the last
    // covered quarter: the provision died on 1 April 2025 (§30.2 line 2935).
    const small = requires206C({
      typeKey: 'goods_1h', amount: 400000, onDate: '2025-03-20', sellerTurnoverPriorFY: 15000000, fyAggregate: 0,
    });
    expect(small.applies).toBe(false);
    expect(small.reason).toContain('party test');
    const big = requires206C({
      typeKey: 'goods_1h', amount: 600000, onDate: '2025-03-20', sellerTurnoverPriorFY: 15000000, fyAggregate: 4800000,
    });
    expect(big.applies).toBe(true);
    expect(big.code).toBe('R');
    expect(big.collectOn).toBe(400000);
    const lowTurnover = requires206C({
      typeKey: 'goods_1h', amount: 6000000, onDate: '2025-03-20', sellerTurnoverPriorFY: 8000000,
    });
    expect(lowTurnover.applies).toBe(false);
    expect(lowTurnover.reason).toContain('turnover');
    const noTurnoverCache = requires206C({ typeKey: 'goods_1h', amount: 6000000, onDate: '2025-03-20' });
    expect(noTurnoverCache.applies).toBe(false);
    expect(noTurnoverCache.reason).toContain('unresolvable');
  });

  it('refuses 206C(1H) on a 2026 invoice (TC-335)', () => {
    const refusal = requires206C({
      typeKey: 'goods_1h', amount: 6000000, onDate: '2026-04-15', sellerTurnoverPriorFY: 15000000,
    });
    expect(refusal.applies).toBe(false);
    expect(refusal.reason).toContain('withdrawn');
    const row = TCS_TYPES.find((entry) => entry.key === 'goods_1h');
    expect(row?.withdrawnOn).toBe(WITHDRAWAL_206C_1H);
    // §30.2 line 2935 — the row stays so historical quarters reconcile, but the
    // live rate reads 0 and only the effective-dated priorRate collects.
    expect(row?.rate).toBe(0);
    expect(row?.priorRate).toBe(0.5);
    const stillLive = requires206C({ typeKey: 'scrap', amount: 60000, onDate: '2026-04-15' });
    expect(stillLive.applies).toBe(true);
  });

  it('maps a stock item to a collection code and the non-collection rate', () => {
    // §30.2 line 2936 letters: liquor A, timber B, forest produce C, tendu I,
    // scrap E, mining H, minerals J, motor vehicle L, bullion K, MA–MJ, O, T, Q.
    expect(tcsCodeForItem({ name: 'Gold bullion 24ct' })?.code).toBe('K');
    expect(tcsCodeForItem({ name: 'Aluminium scrap' })?.code).toBe('E');
    expect(tcsCodeForItem({ name: 'Maruti sedan', hsn: '87032315' })?.code).toBe('L');
    expect(tcsCodeForItem({ name: 'A4 ream paper' })).toBeNull();
    const doubled = tcsNonCollectionRate(1);
    expect(doubled.rate).toBe(5);
    expect(tcsNonCollectionRate(5).rate).toBe(10);
    // K carries the ₹10 lakh value test, so the code maps but collection only
    // fires above it (§30.2 line 2936).
    const under = requires206C({ typeKey: 'bullion', amount: 500000, onDate: '2025-11-05' });
    expect(under.applies).toBe(false);
    expect(under.reason).toContain('value test');
    const over = requires206C({ typeKey: 'bullion', amount: 2500000, onDate: '2025-11-05' });
    expect(over.applies).toBe(true);
    expect(over.rate).toBe(1);
    const computed = computeTcs({ typeKey: 'scrap', amount: 200000, onDate: '2025-11-05', buyerName: 'Delta Ltd' });
    expect(computed.amount).toBe(2000);
    expect(computed.formLegacy).toBe('27EQ');
    // §30.1 line 2898 — the form follows the period of deduction, never the
    // filing date: FY 2025-26 TCS still files on 27EQ, FY 2026-27 on 143.
    expect(computed.form).toBe('27EQ');
    const nextYear = computeTcs({ typeKey: 'scrap', amount: 200000, onDate: '2026-11-05', buyerName: 'Delta Ltd' });
    expect(nextYear.form).toBe('143');
  });
});

/* ------------------------------------------------------------------ *
 * 6. What the books imply, and the department read-back
 * ------------------------------------------------------------------ */

describe('books and read-back (UI-601, §30.5)', () => {
  it('suggests 194C for a contract ledger and 194I vs 194-I for rent', () => {
    const suggestions = suggestSectionsForVoucher(voucher(), 'firm');
    expect(suggestions.map((entry) => entry.section.key)).toContain('194C');
    const rent = suggestSectionsForVoucher(
      voucher({ id: 'v-2', number: 'PUR-9002', lines: [{ ledgerName: 'Plant and machinery rent', taxable: 120000, gstRate: 18 }] }),
      'company',
    );
    expect(rent.length).toBeGreaterThan(0);
    // App. J.2 lines 4946-4947 keep the two rent rows apart: plant hire reads
    // 194I, property rent reads 194-I.
    expect(rent.map((entry) => entry.section.key)).toContain('194I');
    const property = suggestSectionsForVoucher(
      voucher({ id: 'v-3', number: 'PUR-9003', lines: [{ ledgerName: 'Office rent paid to landlord', taxable: 120000, gstRate: 18 }] }),
      'individual',
    );
    expect(property.map((entry) => entry.section.key)).toContain('194-I');
    // §30.2 line 2928 is the rate the engine deducts: 2% on plant hire, 10% on
    // land and building. Getting this wrong is an eight-point over-deduction.
    expect(rent.find((entry) => entry.section.key === '194I')?.section.rate).toBe(2);
    expect(property.find((entry) => entry.section.key === '194-I')?.section.rate).toBe(10);
  });

  it('shows a missing deduction as an implied row, never a silent gap', () => {
    const dataset = datasetWith({ vouchers: [voucher()] });
    const implied = impliedDeductions(dataset);
    expect(implied.length).toBeGreaterThan(0);
    expect(implied.some((row) => row.section === '194C' && row.status === 'missing')).toBe(true);
    const recorded = datasetWith({
      vouchers: [
        voucher({
          tds: [{ id: 't-1', section: '194C', rate: 2, base: 200000, amount: 4000, deducteeName: 'Alpha Contractors LLP', deducteePan: 'AAABC1234D', quarter: 'Q2' }],
        }),
      ],
    });
    expect(impliedDeductions(recorded).every((row) => row.status !== 'missing')).toBe(true);
  });

  it('turns a TRACES paste into exceptions and journal drafts (TC-348)', () => {
    const dataset = datasetWith({
      vouchers: [
        voucher({
          tds: [{ id: 't-1', section: '194C', rate: 2, base: 200000, amount: 4000, deducteeName: 'Alpha Contractors LLP', deducteePan: 'AAABC1234D', quarter: 'Q2' }],
        }),
      ],
      tdsChallans: [challan({ amount: 4000 })],
    });
    const parsed = parseTracesCsv(
      ['kind,ref,cin,bsr,deposit_date,section,quarter,tax,interest,fee', 'challan,PUR-9001,050912000012345,0509120,2025-10-07,194C,Q2,3500,0,0'].join('\n'),
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows[0].kind).toBe('challan');
    const recon = matchDeductees(dataset, parsed.rows);
    expect(recon.challans.some((row) => row.disposition === 'challan_mismatch')).toBe(true);
    expect(recon.summary.challan_mismatch).toBeGreaterThan(0);
    expect(recon.journalDrafts.length).toBeGreaterThan(0);
    const garbage = parseTracesCsv('record,x\nbanana,1');
    expect(garbage.errors.join(' ')).toContain('banana');
  });

  it('persists compliance facts the frozen schema has no table for', () => {
    const dataset = datasetWith();
    const entry = complianceEvent('tds/15ca-ack', { id: 'r-1', srn: 'SRN123', part: 'C' });
    const saved: ErpDataset = {
      ...dataset,
      audit: [
        ...dataset.audit,
        {
          id: 'a-1',
          at: '2026-01-15T10:00:00.000Z',
          actor: 'CA Desk',
          action: entry.label,
          entity: entry.entity,
          detail: entry.detail,
        },
      ],
    };
    const back = readComplianceEvents<{ srn: string }>(saved, 'tds/15ca-ack');
    expect(back).toHaveLength(1);
    expect(back[0].srn).toBe('SRN123');
    expect(readComplianceEvents(saved, 'tds/traces-import')).toHaveLength(0);
  });
});
