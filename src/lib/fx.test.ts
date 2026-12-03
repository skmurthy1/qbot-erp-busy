import { describe, expect, it } from 'vitest';
import type { ISODate } from '@/types/admin';
import type { CurrencyMaster, ErpDataset, ErpPeriod, FxRate, Voucher } from '@/types/erp';
import {
  BASE_CURRENCY,
  CURRENCY_CATALOG,
  FX_GAIN_LEDGER,
  FX_LOSS_LEDGER,
  cleanRate,
  currencyMeta,
  defaultCurrencies,
  defaultFxRates,
  fxOverview,
  fxToCsv,
  isForeign,
  isKnownCurrency,
  rateOn,
  realisationJournal,
  realisationReport,
  revaluationJournal,
  revaluationReport,
  settlements,
  termsFor,
  toBase,
  toForeign,
  validateRateInput,
} from './fx';

const TODAY = '2026-11-20' as ISODate;
const PERIOD: ErpPeriod = { from: '2026-04-01', to: '2027-03-31', label: 'FY 2026-27' };

/** The curve every test reads: two USD points and one EUR point. */
const RATES: FxRate[] = [
  { code: 'USD', date: '2026-04-01', rate: 83.2 },
  { code: 'USD', date: '2026-11-01', rate: 84.45 },
  { code: 'EUR', date: '2026-09-15', rate: 97.6 },
];

function currencies(): CurrencyMaster[] {
  return defaultCurrencies();
}

function voucher(patch: Partial<Voucher>): Voucher {
  return {
    id: patch.id ?? 'v-1',
    clientId: 'cl-1',
    number: patch.number ?? 'SAL/2026-27/0001',
    type: patch.type ?? 'sales',
    date: (patch.date ?? '2026-06-10') as ISODate,
    partyName: patch.partyName ?? 'Coastal Exports LLC',
    lines: patch.lines ?? [],
    subtotal: patch.subtotal ?? 0,
    cgst: patch.cgst ?? 0,
    sgst: patch.sgst ?? 0,
    igst: patch.igst ?? 0,
    total: patch.total ?? 0,
    createdAt: patch.createdAt ?? '2026-06-10T10:00:00.000Z',
    ...patch,
  } as Voucher;
}

function dataset(partial: Partial<ErpDataset> = {}): ErpDataset {
  return {
    units: [],
    attributes: [],
    vouchers: [],
    ledgers: [],
    accounts: [],
    stockItems: [],
    godowns: [],
    orders: [],
    requisitions: [],
    audit: [],
    period: PERIOD,
    gstr2b: [],
    gstFilings: [],
    brs: { lines: [], matches: [] },
    employees: [],
    salaryRuns: [],
    attendance: [],
    costCentres: [],
    budgets: [],
    fixedAssets: [],
    tdsChallans: [],
    interestSchemes: [],
    features: {
      accounting: true,
      inventory: true,
      gst: true,
      orders: true,
      payroll: true,
      eInvoice: false,
      eWayBill: true,
      multiCurrency: true,
      costCentres: true,
      budgets: false,
      fixedAssets: true,
      tds: true,
      interest: true,
      billwise: true,
    },
    config: {
      entryMode: 'accounting',
      numbering: 'automatic',
      warnDuplicate: true,
      blockNegativeStock: true,
      blockExpiryStock: true,
      showBalancesUnderCursor: true,
      printCopies: 1,
      defaultNarration: '',
      baseCurrency: 'INR',
      amountDecimals: 2,
    },
    periodLock: { mode: 'none' },
    operators: [],
    currencies: currencies(),
    fxRates: RATES,
    landedCosts: [],
    defaults: [],
    ewaySets: [],
    printTemplates: [],
    ...partial,
  };
}

/** A USD bill of `foreign` at `rate`, rupee-denominated at the same product. */
function foreignBill(
  id: string,
  type: Voucher['type'],
  date: ISODate,
  foreign: number,
  rate: number,
  party = 'Coastal Exports LLC',
): Voucher {
  const base = toBase(foreign, rate);
  return voucher({
    id,
    number: `${type === 'sales' ? 'SAL' : type === 'purchase' ? 'PUR' : type === 'receipt' ? 'RCP' : 'PAY'}/2026-27/${id}`,
    type,
    date,
    partyName: party,
    lines: type === 'sales' || type === 'purchase' ? [{ ledgerName: 'Goods', taxable: base, gstRate: 0 }] : [],
    subtotal: type === 'sales' || type === 'purchase' ? base : 0,
    total: base,
    currency: { code: 'USD', rate, foreignAmount: foreign, outstandingForeign: foreign },
  });
}

describe('rate curve', () => {
  it('treats the rupee as the base at one', () => {
    expect(rateOn(dataset(), BASE_CURRENCY, TODAY)).toEqual({ rate: 1, asOf: TODAY, fallback: false });
  });

  it('takes the newest point that is not after the date', () => {
    expect(rateOn(dataset(), 'USD', '2026-06-10')?.rate).toBe(83.2);
    expect(rateOn(dataset(), 'USD', '2026-11-01')?.rate).toBe(84.45);
    expect(rateOn(dataset(), 'USD', '2026-12-31')?.rate).toBe(84.45);
  });

  it('falls back to the earliest point and says so for a back-dated bill', () => {
    const found = rateOn(dataset(), 'USD', '2026-01-15');
    expect(found).toEqual({ rate: 83.2, asOf: '2026-04-01', fallback: true });
  });

  it('returns nothing for a currency with no published point', () => {
    expect(rateOn(dataset(), 'GBP', TODAY)).toBeNull();
    expect(rateOn(dataset({ fxRates: [] }), 'USD', TODAY)).toBeNull();
  });

  it('ignores an unusable point rather than valuing a bill at nil', () => {
    const broken = dataset({ fxRates: [{ code: 'USD', date: '2026-05-01', rate: 0 }] });
    expect(rateOn(broken, 'USD', TODAY)).toBeNull();
  });

  it('ships the catalogue and two dated points per currency by default', () => {
    expect(defaultCurrencies()[0].code).toBe('INR');
    expect(CURRENCY_CATALOG).toHaveLength(defaultCurrencies().length);
    const seeded = defaultFxRates(TODAY);
    expect(seeded.filter((point) => point.code === 'USD')).toHaveLength(2);
    expect(currencyMeta('usd')?.name).toBe('US Dollar');
    expect(isKnownCurrency('CHF')).toBe(true);
    expect(isKnownCurrency('XYZ')).toBe(false);
  });
});

describe('conversion and voucher terms', () => {
  it('converts both ways and refuses a rate that cannot be used', () => {
    expect(toBase(1000, 84.45)).toBe(84450);
    expect(toForeign(84450, 84.45)).toBe(1000);
    expect(toForeign(84450, 0)).toBe(0);
    expect(cleanRate('0')).toBeNull();
    expect(cleanRate('-5')).toBeNull();
    expect(cleanRate('999999')).toBeNull();
    expect(cleanRate('84.45')).toBe(84.45);
  });

  it('derives the foreign figure from a rupee total', () => {
    const terms = termsFor(dataset(), 'USD', '2026-06-10', 166400);
    expect(terms).toEqual({ code: 'USD', rate: 83.2, foreignAmount: 2000, outstandingForeign: 2000 });
  });

  it('derives the rate when the bill was raised in foreign money', () => {
    const terms = termsFor(dataset(), 'USD', '2026-06-10', 166400, { foreignAmount: 2000 });
    expect(terms?.rate).toBe(83.2);
    expect(terms?.foreignAmount).toBe(2000);
  });

  it('honours a rate typed on the voucher without touching the curve', () => {
    const terms = termsFor(dataset(), 'USD', '2026-06-10', 100000, { rate: 80 });
    expect(terms).toEqual({ code: 'USD', rate: 80, foreignAmount: 1250, outstandingForeign: 1250 });
  });

  it('carries no terms for a rupee voucher or an unknown currency', () => {
    expect(termsFor(dataset(), 'INR', TODAY, 5000)).toBeNull();
    expect(termsFor(dataset(), 'GBP', TODAY, 5000)).toBeNull();
    expect(termsFor(dataset({ fxRates: [] }), 'USD', TODAY, 5000)).toBeNull();
  });

  it('recognises a foreign voucher only when the terms are usable', () => {
    expect(isForeign(foreignBill('a', 'sales', '2026-06-10', 1000, 83.2))).toBe(true);
    expect(isForeign(voucher({ currency: { code: 'USD', rate: 0, foreignAmount: 100 } }))).toBe(false);
    expect(isForeign(voucher({ currency: { code: 'INR', rate: 1, foreignAmount: 100 } }))).toBe(false);
    expect(isForeign(voucher({}))).toBe(false);
  });
});

describe('realisation', () => {
  it('leaves a draft or approval-pending bill out of exposure and settlement', () => {
    const ds = dataset({
      vouchers: [
        foreignBill('bill', 'sales', '2026-06-10', 2000, 83.2),
        { ...foreignBill('draft', 'sales', '2026-06-11', 900, 83.2), status: 'draft' },
        { ...foreignBill('queue', 'sales', '2026-06-12', 800, 83.2), status: 'approval' },
        foreignBill('recv', 'receipt', '2026-08-10', 2000, 84.45),
      ],
    });
    expect(settlements(ds)).toHaveLength(1);
    expect(fxOverview(ds, PERIOD, TODAY).bills).toBe(2);
    expect(revaluationReport(ds, TODAY).rows.map((row) => row.voucherId)).toEqual([]);
  });

  it('gains when rupees are worth more at settlement than at booking', () => {
    const ds = dataset({
      vouchers: [
        foreignBill('bill', 'sales', '2026-06-10', 2000, 83.2),
        foreignBill('recv', 'receipt', '2026-08-10', 2000, 84.45),
      ],
    });
    const rows = settlements(ds);
    expect(rows).toHaveLength(1);
    expect(rows[0].settledForeign).toBe(2000);
    expect(rows[0].difference).toBe(2500);
    const report = realisationReport(ds, PERIOD);
    expect(report.gain).toBe(2500);
    expect(report.loss).toBe(0);
    expect(report.net).toBe(2500);
  });

  it('signs a payment out the other way', () => {
    const ds = dataset({
      vouchers: [
        foreignBill('bill', 'purchase', '2026-06-10', 2000, 83.2, 'Rajesh Fabric Mills'),
        foreignBill('pay', 'payment', '2026-08-10', 2000, 84.45, 'Rajesh Fabric Mills'),
      ],
    });
    const report = realisationReport(ds, PERIOD);
    expect(report.gain).toBe(0);
    expect(report.loss).toBe(2500);
    expect(report.net).toBe(-2500);
  });

  it('spills a short payment across the next open bill', () => {
    const ds = dataset({
      vouchers: [
        foreignBill('b1', 'sales', '2026-06-01', 1000, 83.2),
        foreignBill('b2', 'sales', '2026-06-20', 1500, 83.2),
        foreignBill('recv', 'receipt', '2026-08-01', 2500, 84.45),
      ],
    });
    const rows = settlements(ds);
    expect(rows.map((row) => row.billId)).toEqual(['b1', 'b2']);
    expect(rows.map((row) => row.settledForeign)).toEqual([1000, 1500]);
  });

  it('keeps a settlement with a different party or currency out of the pairing', () => {
    const ds = dataset({
      vouchers: [
        foreignBill('b1', 'sales', '2026-06-01', 1000, 83.2),
        foreignBill('recv', 'receipt', '2026-08-01', 1000, 84.45, 'Someone Else'),
      ],
    });
    expect(settlements(ds)).toEqual([]);
  });

  it('will not settle a bill that has not been raised yet', () => {
    const ds = dataset({
      vouchers: [
        foreignBill('recv', 'receipt', '2026-05-01', 1000, 84.45),
        foreignBill('b1', 'sales', '2026-06-01', 1000, 83.2),
      ],
    });
    expect(settlements(ds)).toEqual([]);
  });

  it('restricts the report to settlements inside the window', () => {
    const ds = dataset({
      vouchers: [
        foreignBill('bill', 'sales', '2026-06-10', 2000, 83.2),
        foreignBill('recv', 'receipt', '2026-08-10', 2000, 84.45),
      ],
    });
    expect(realisationReport(ds, { ...PERIOD, from: '2026-09-01', to: '2026-09-30' }).rows).toEqual([]);
  });

  it('drafts a balanced journal that credits the gain account', () => {
    const ds = dataset({
      vouchers: [
        foreignBill('bill', 'sales', '2026-06-10', 2000, 83.2),
        foreignBill('recv', 'receipt', '2026-08-10', 2000, 84.45),
      ],
    });
    const pairs = realisationJournal(realisationReport(ds, PERIOD).rows, TODAY);
    expect(pairs).toEqual([
      {
        date: TODAY,
        debit: 'Coastal Exports LLC',
        credit: FX_GAIN_LEDGER,
        amount: 2500,
        narration: 'FX gain on RCP/2026-27/recv vs SAL/2026-27/bill',
      },
    ]);
  });

  it('drafts the mirror for a loss', () => {
    const ds = dataset({
      vouchers: [
        foreignBill('bill', 'purchase', '2026-06-10', 2000, 83.2, 'Rajesh Fabric Mills'),
        foreignBill('pay', 'payment', '2026-08-10', 2000, 84.45, 'Rajesh Fabric Mills'),
      ],
    });
    const pairs = realisationJournal(realisationReport(ds, PERIOD).rows, TODAY);
    expect(pairs[0].debit).toBe(FX_LOSS_LEDGER);
    expect(pairs[0].credit).toBe('Rajesh Fabric Mills');
    expect(pairs[0].amount).toBe(2500);
    expect(pairs[0].narration).toContain('FX loss');
  });
});

describe('revaluation', () => {
  it('values the open part of a partly settled bill at the closing rate', () => {
    const ds = dataset({
      vouchers: [
        foreignBill('bill', 'sales', '2026-06-10', 4000, 83.2),
        foreignBill('recv', 'receipt', '2026-08-10', 2500, 84.45),
      ],
    });
    const report = revaluationReport(ds, TODAY);
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0].outstandingForeign).toBe(1500);
    expect(report.rows[0].baseValue).toBe(124800);
    expect(report.rows[0].revalued).toBe(126675);
    expect(report.rows[0].difference).toBe(1875);
    expect(report.gain).toBe(1875);
  });

  it('shows no exposure once a bill is fully settled', () => {
    const ds = dataset({
      vouchers: [
        foreignBill('bill', 'sales', '2026-06-10', 2000, 83.2),
        foreignBill('recv', 'receipt', '2026-08-10', 2000, 84.45),
      ],
    });
    expect(revaluationReport(ds, TODAY).rows).toEqual([]);
  });

  it('treats a bigger creditor as a loss', () => {
    const ds = dataset({
      vouchers: [foreignBill('bill', 'purchase', '2026-06-10', 2000, 83.2, 'Rajesh Fabric Mills')],
    });
    const report = revaluationReport(ds, TODAY);
    expect(report.rows[0].direction).toBe('payable');
    expect(report.loss).toBe(2500);
    expect(report.gain).toBe(0);
  });

  it('leaves a bill raised after the closing date out of the exposure', () => {
    const ds = dataset({ vouchers: [foreignBill('bill', 'sales', '2026-12-10', 2000, 83.2)] });
    expect(revaluationReport(ds, TODAY).rows).toEqual([]);
  });

  it('skips a currency with no closing rate rather than guessing', () => {
    const ds = dataset({
      vouchers: [
        voucher({
          id: 'eur',
          type: 'sales',
          date: '2026-10-01' as ISODate,
          total: 97600,
          currency: { code: 'GBP', rate: 112, foreignAmount: 871 },
        }),
      ],
    });
    expect(revaluationReport(ds, TODAY).rows).toEqual([]);
  });

  it('drafts a journal per open bill', () => {
    const ds = dataset({ vouchers: [foreignBill('bill', 'sales', '2026-06-10', 2000, 83.2)] });
    const pairs = revaluationJournal(revaluationReport(ds, TODAY).rows, TODAY);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].debit).toBe('Coastal Exports LLC');
    expect(pairs[0].credit).toBe(FX_GAIN_LEDGER);
    expect(pairs[0].amount).toBe(2500);
  });
});

describe('overview and export', () => {
  const ds = dataset({
    vouchers: [
      foreignBill('bill', 'sales', '2026-06-10', 4000, 83.2),
      foreignBill('recv', 'receipt', '2026-08-10', 2500, 84.45),
    ],
  });

  it('counts bills, open exposure and the settled figure in one read', () => {
    const overview = fxOverview(ds, PERIOD, TODAY);
    expect(overview.bills).toBe(2);
    expect(overview.openBills).toBe(1);
    expect(overview.settledForeign).toBe(2500);
    expect(overview.gain).toBe(3125);
    expect(overview.openBase).toBe(124800);
    expect(overview.openRevalued).toBe(126675);
    expect(overview.rates).toEqual([{ code: 'USD', rate: 84.45, asOf: '2026-11-01' }]);
  });

  it('quotes a CSV cell that contains a comma', () => {
    const noisy = dataset({
      vouchers: [foreignBill('bill', 'sales', '2026-06-10', 1000, 83.2, 'Coastal, Exports')],
    });
    const csv = revaluationCsv(noisy);
    expect(csv).toContain('"Coastal, Exports"');
    expect(csv.split('\n')[0]).toContain('outstanding_foreign');
  });

  it('writes a header even when there is nothing to report', () => {
    expect(fxToCsv('realisation', dataset(), PERIOD).trim().split('\n')).toHaveLength(1);
  });
});

function revaluationCsv(ds: ErpDataset): string {
  return fxToCsv('revaluation', ds, { ...PERIOD, to: TODAY });
}

/** The guard answers with a discriminated union; this unwraps only the refusals. */
function refusal(input: Parameters<typeof validateRateInput>[0]): string {
  const result = validateRateInput(input);
  if (result.ok) throw new Error(`expected a refusal for ${JSON.stringify(input)}`);
  return result.error;
}

describe('rate entry guard', () => {
  it('accepts a clean point', () => {
    expect(validateRateInput({ code: 'usd', date: '2026-11-20', rate: '84.45' })).toEqual({
      ok: true,
      code: 'USD',
      date: '2026-11-20',
      rate: 84.45,
    });
  });

  it('refuses each unusable input by name', () => {
    expect(refusal({ code: 'AAA', date: '2026-11-20', rate: 84 })).toBe('unknown_currency');
    expect(refusal({ code: 'INR', date: '2026-11-20', rate: 1 })).toBe('base_currency_rate');
    expect(refusal({ code: 'USD', date: '20-11-2026', rate: 84 })).toBe('invalid_date');
    expect(refusal({ code: 'USD', date: '2026-11-20', rate: 0 })).toBe('invalid_rate');
  });
});
