// P-188, P-189 and P-007 — multi-currency.
//
// The books stay rupee-denominated. A voucher's `lines`, its GST split and every
// report downstream read rupees, because that is what `computeVoucherTotals` and
// `voucherToLedgerEntries` have always produced. What this module owns is the
// *original* currency terms carried on `voucher.currency`, the dated standard-rate
// curve behind them, and the two things a CA ultimately wants from that pair: the
// exchange difference realised when a foreign bill is settled, and the revaluation
// of whatever is still open at a closing date.
//
// Nothing here imports `dataset.ts` — the rate tables hang off the dataset, and a
// cycle between the two would make the module order-dependent.
import type { ISODate } from '@/types/admin';
import type {
  CurrencyMaster,
  CurrencyRef,
  ErpDataset,
  ErpPeriod,
  FxRate,
  Voucher,
  VoucherType,
} from '@/types/erp';
import { round2 } from './money';

export const BASE_CURRENCY = 'INR';

/**
 * P-007 — the currency this company keeps its books in. The field has existed on the config since
 * the F12 screen; from this pass the rate curve reads it, so a company whose base is AED treats
 * the rupee as the foreign side rather than the other way round.
 */
export function baseCurrencyOf(dataset: { config?: { baseCurrency?: string } }): string {
  const code = (dataset.config?.baseCurrency ?? '').trim().toUpperCase();
  return code || BASE_CURRENCY;
}

export function currencySymbol(code: string): string {
  const wanted = code.trim().toUpperCase();
  const symbol = CURRENCY_CATALOG.find((entry) => entry.code === wanted)?.symbol ?? wanted;
  // An alphabetic symbol (AED, SAR, CHF) needs a space before the figure; a glyph does not.
  return /[A-Za-z]$/.test(symbol) ? `${symbol} ` : symbol;
}

/**
 * The two system ledgers an exchange difference is posted to. Kept separate rather
 * than one signed account so the trial balance shows a gain on the income side and a
 * loss on the expense side, which is how the P&L is read at year end.
 */
export const FX_GAIN_LEDGER = 'Foreign Exchange Gain';
export const FX_LOSS_LEDGER = 'Foreign Exchange Loss';

/** A ceiling that catches a mistyped rate (₹1,250 to the dollar) without blocking a real one. */
const MAX_RATE = 100_000;

/**
 * The ISO 4217 set an Indian importer, exporter or service exporter actually
 * invoices in. Rupee first, because it is always the base and always available.
 */
export const CURRENCY_CATALOG: CurrencyMaster[] = [
  { code: 'INR', name: 'Indian Rupee', symbol: '₹' },
  { code: 'USD', name: 'US Dollar', symbol: '$' },
  { code: 'EUR', name: 'Euro', symbol: '€' },
  { code: 'GBP', name: 'Pound Sterling', symbol: '£' },
  { code: 'AED', name: 'UAE Dirham', symbol: 'AED' },
  { code: 'AUD', name: 'Australian Dollar', symbol: 'A$' },
  { code: 'CAD', name: 'Canadian Dollar', symbol: 'C$' },
  { code: 'CNY', name: 'Chinese Yuan', symbol: 'CN¥' },
  { code: 'JPY', name: 'Japanese Yen', symbol: '¥' },
  { code: 'SGD', name: 'Singapore Dollar', symbol: 'S$' },
  { code: 'CHF', name: 'Swiss Franc', symbol: 'CHF' },
  { code: 'SAR', name: 'Saudi Riyal', symbol: 'SAR' },
  { code: 'LKR', name: 'Sri Lankan Rupee', symbol: 'LKR' },
  { code: 'NPR', name: 'Nepalese Rupee', symbol: 'NPR' },
];

export function defaultCurrencies(): CurrencyMaster[] {
  return CURRENCY_CATALOG.map((currency) => ({ ...currency }));
}

/**
 * A short opening curve so a company created today can enter a dollar bill without
 * first typing rates. Two points per currency: the fiscal-year opening and the
 * current standard rate. Values are indicative, not a feed — the currency screen
 * says so rather than implying a live source.
 */
export function defaultFxRates(today: ISODate = new Date().toISOString().slice(0, 10) as ISODate): FxRate[] {
  const year = Number(today.slice(0, 4));
  const start = `${year}-04-01` as ISODate;
  const opening: Record<string, number> = {
    USD: 83.2, EUR: 90.1, GBP: 105.4, AED: 22.66, AUD: 55.1, CAD: 60.9,
    CNY: 11.6, JPY: 0.552, SGD: 62.1, CHF: 94.3, SAR: 22.2, LKR: 0.282, NPR: 0.524,
  };
  const now: Record<string, number> = {
    USD: 84.45, EUR: 97.6, GBP: 112.8, AED: 23.0, AUD: 56.2, CAD: 61.7,
    CNY: 11.9, JPY: 0.571, SGD: 63.4, CHF: 101.2, SAR: 22.5, LKR: 0.288, NPR: 0.531,
  };
  const points: FxRate[] = [];
  for (const code of Object.keys(opening)) {
    points.push({ code, date: start, rate: opening[code] });
    points.push({ code, date: today, rate: now[code] });
  }
  return points;
}

export function isKnownCurrency(code: unknown): code is string {
  return typeof code === 'string' && CURRENCY_CATALOG.some((entry) => entry.code === code.trim().toUpperCase());
}

export function currencyMeta(code: string): CurrencyMaster | undefined {
  const wanted = code.trim().toUpperCase();
  return CURRENCY_CATALOG.find((entry) => entry.code === wanted);
}

/** A usable rate is a finite number above zero and below the typo ceiling. */
export function cleanRate(value: unknown): number | null {
  const rate = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(rate) || rate <= 0 || rate > MAX_RATE) return null;
  return rate;
}

/**
 * The rupee value of one unit of `code` on `date`.
 *
 * The newest point that is not after the date wins, so a rate published on the 10th
 * cannot change a bill booked on the 4th. When a back-dated voucher is entered before
 * any point exists, the earliest known point for that currency is used rather than
 * refusing the entry — the screen shows which rate was applied.
 */
export function rateOn(
  dataset: Pick<ErpDataset, 'fxRates'> & { config?: { baseCurrency?: string } },
  code: string,
  date: ISODate,
): { rate: number; asOf: ISODate; fallback: boolean } | null {
  const wanted = code.trim().toUpperCase();
  if (wanted === baseCurrencyOf(dataset)) return { rate: 1, asOf: date, fallback: false };
  const points = (dataset.fxRates ?? [])
    .filter((point) => point.code === wanted)
    .filter((point) => cleanRate(point.rate) !== null)
    .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
  if (points.length === 0) return null;
  const upto = points.filter((point) => point.date <= date);
  if (upto.length > 0) {
    const last = upto[upto.length - 1];
    return { rate: last.rate, asOf: last.date, fallback: false };
  }
  const first = points[0];
  return { rate: first.rate, asOf: first.date, fallback: true };
}

export function toBase(foreign: number, rate: number): number {
  return round2((Number(foreign) || 0) * (cleanRate(rate) ?? 0));
}

export function toForeign(base: number, rate: number): number {
  const clean = cleanRate(rate);
  return clean ? round2((Number(base) || 0) / clean) : 0;
}

/** Rates carry four places; amounts carry two. A derived rate must not inherit money rounding. */
function rateRound(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * Currency terms for a voucher whose lines are already in rupees. Two ways in:
 *
 * - Only a rate is supplied (or none, and the published curve is used) — the foreign
 *   amount follows the rupee total, which is the importer's flow: ₹8,44,500 at 84.45
 *   is a USD 10,000 bill.
 * - Only a foreign amount is supplied — the rate follows, `rupees ÷ foreign`, which is
 *   the exporter's flow: the invoice was raised in dollars and the rupee line has
 *   already been written.
 *
 * The published curve is never rewritten by either. A voucher whose rate differs from
 * the table simply carries the rate it was really booked at.
 */
export function termsFor(
  dataset: Pick<ErpDataset, 'fxRates'> & { config?: { baseCurrency?: string } },
  code: string,
  date: ISODate,
  baseAmount: number,
  options: { rate?: number; foreignAmount?: number } = {},
): CurrencyRef | null {
  const wanted = code.trim().toUpperCase();
  if (!wanted || wanted === baseCurrencyOf(dataset)) return null;
  const base = Math.abs(Number(baseAmount) || 0);
  const rate = cleanRate(options.rate);
  const foreign = cleanRate(options.foreignAmount);
  if (foreign !== null && rate === null && base > 0) {
    return { code: wanted, rate: rateRound(base / foreign), foreignAmount: round2(foreign), outstandingForeign: round2(foreign) };
  }
  const clean = rate ?? rateOn(dataset, wanted, date)?.rate ?? 0;
  if (clean <= 0) return null;
  const amount = foreign ?? toForeign(base, clean);
  return { code: wanted, rate: clean, foreignAmount: round2(amount), outstandingForeign: round2(amount) };
}

export function isForeign(voucher: Voucher, base: string = BASE_CURRENCY): boolean {
  const ref = voucher.currency;
  return (
    !!ref &&
    ref.code.trim().toUpperCase() !== base.trim().toUpperCase() &&
    (cleanRate(ref.rate) ?? 0) > 0 &&
    ref.foreignAmount > 0
  );
}

function partyKey(name: string): string {
  return name.trim().toLowerCase();
}

/** Bills and payments that carry currency terms, oldest first. A draft or approval-pending
 *  document has moved no money, so it cannot be open or settled exposure yet. */
function fxVouchers(dataset: ErpDataset): Voucher[] {
  const base = baseCurrencyOf(dataset);
  return dataset.vouchers
    .filter(
      (voucher) =>
        !voucher.deleted &&
        !voucher.optional &&
        (voucher.status === undefined || voucher.status === 'posted') &&
        isForeign(voucher, base),
    )
    .sort((a, b) => (a.date === b.date ? a.number.localeCompare(b.number) : a.date < b.date ? -1 : 1));
}

const RECEIVABLE_TYPES: VoucherType[] = ['sales'];
const PAYABLE_TYPES: VoucherType[] = ['purchase'];

function directionOf(voucher: Voucher): 'receivable' | 'payable' | null {
  // A credit note on a foreign invoice is the customer's claim against us, and a
  // debit note on a foreign purchase is ours, so the sign of the total flips the
  // direction rather than the type.
  if (RECEIVABLE_TYPES.includes(voucher.type)) return voucher.total < 0 ? 'payable' : 'receivable';
  if (PAYABLE_TYPES.includes(voucher.type)) return voucher.total < 0 ? 'receivable' : 'payable';
  return null;
}

function settles(voucher: Voucher): boolean {
  return voucher.type === 'receipt' || voucher.type === 'payment';
}

/**
 * Pair every foreign receipt or payment against the oldest open foreign bill of the
 * same party and currency, in date order. A settlement bigger than the bill spills
 * onto the next one, which is what a short payment does to a running account.
 */
export interface FxSettlement {
  billId: string;
  billNumber: string;
  billDate: ISODate;
  settleId: string;
  settleNumber: string;
  settleDate: ISODate;
  partyName: string;
  code: string;
  settledForeign: number;
  billRate: number;
  settleRate: number;
  /** Rupees gained (positive) or lost (negative) on this settlement. */
  difference: number;
}

export function settlements(dataset: ErpDataset): FxSettlement[] {
  const books = fxVouchers(dataset);
  const open = books
    .filter((voucher) => directionOf(voucher) !== null)
    .map((voucher) => {
      const ref = voucher.currency as CurrencyRef;
      return { voucher, remaining: round2(ref.outstandingForeign ?? ref.foreignAmount) };
    });
  const out: FxSettlement[] = [];

  for (const payment of books.filter((voucher) => settles(voucher))) {
    const ref = payment.currency as CurrencyRef;
    let toApply = round2(ref.outstandingForeign ?? ref.foreignAmount);
    if (toApply <= 0) continue;
    for (const slot of open) {
      if (toApply <= 0) break;
      if (slot.remaining <= 0) continue;
      if (slot.voucher.type === payment.type) continue;
      if (partyKey(slot.voucher.partyName) !== partyKey(payment.partyName)) continue;
      if (slot.voucher.currency?.code !== ref.code) continue;
      if (slot.voucher.date > payment.date) continue;
      const applied = Math.min(slot.remaining, toApply);
      slot.remaining = round2(slot.remaining - applied);
      toApply = round2(toApply - applied);
      const billRate = slot.voucher.currency?.rate ?? 0;
      // Receiving foreign currency: more rupees per unit than when the bill was
      // booked is a gain. Paying it out is the mirror image.
      const signed = payment.type === 'receipt' ? 1 : -1;
      const difference = round2(applied * (ref.rate - billRate) * signed);
      out.push({
        billId: slot.voucher.id,
        billNumber: slot.voucher.number,
        billDate: slot.voucher.date,
        settleId: payment.id,
        settleNumber: payment.number,
        settleDate: payment.date,
        partyName: payment.partyName,
        code: ref.code,
        settledForeign: applied,
        billRate,
        settleRate: ref.rate,
        difference,
      });
    }
  }
  return out;
}

export interface RealisationRow extends FxSettlement {
  side: 'gain' | 'loss';
}

/**
 * P-189 — the exchange difference that has actually been earned or paid, restricted
 * to settlements that fall inside the reporting period.
 */
export function realisationReport(
  dataset: ErpDataset,
  period: ErpPeriod,
): { rows: RealisationRow[]; gain: number; loss: number; net: number } {
  const rows: RealisationRow[] = settlements(dataset)
    .filter((row) => row.settleDate >= period.from && row.settleDate <= period.to)
    .map((row) => ({ ...row, side: row.difference >= 0 ? 'gain' : 'loss' }));
  const gain = round2(rows.filter((row) => row.difference > 0).reduce((sum, row) => sum + row.difference, 0));
  const loss = round2(Math.abs(rows.filter((row) => row.difference < 0).reduce((sum, row) => sum + row.difference, 0)));
  return { rows, gain, loss, net: round2(gain - loss) };
}

export interface FxBill {
  voucherId: string;
  number: string;
  date: ISODate;
  partyName: string;
  direction: 'receivable' | 'payable';
  code: string;
  billRate: number;
  foreignAmount: number;
  outstandingForeign: number;
  baseValue: number;
  closingRate: number;
  revalued: number;
  difference: number;
  side: 'gain' | 'loss';
}

/**
 * P-189 — restate the open foreign exposure at `asOf`. Tally reverses this in the
 * next year, so the report keeps the closing rate it used visible instead of
 * burying it in a figure.
 */
export function revaluationReport(
  dataset: ErpDataset,
  asOf: ISODate,
): { rows: FxBill[]; gain: number; loss: number; net: number } {
  const settledByBill = new Map<string, number>();
  for (const row of settlements(dataset)) {
    settledByBill.set(row.billId, round2((settledByBill.get(row.billId) ?? 0) + row.settledForeign));
  }
  const rows: FxBill[] = [];
  for (const voucher of fxVouchers(dataset)) {
    if (directionOf(voucher) === null) continue;
    if (voucher.date > asOf) continue;
    const ref = voucher.currency as CurrencyRef;
    const settled = settledByBill.get(voucher.id) ?? 0;
    const outstanding = round2(Math.max(0, (ref.outstandingForeign ?? ref.foreignAmount) - settled));
    if (outstanding <= 0) continue;
    const closing = rateOn(dataset, ref.code, asOf);
    if (!closing) continue;
    const baseValue = toBase(outstanding, ref.rate);
    const revalued = toBase(outstanding, closing.rate);
    const raw = revalued - baseValue;
    // A debtor worth more rupees than when it was booked is a gain; a creditor that
    // grew is a loss. The sign flips with the direction of the bill.
    const signed = directionOf(voucher) === 'receivable' ? raw : -raw;
    rows.push({
      voucherId: voucher.id,
      number: voucher.number,
      date: voucher.date,
      partyName: voucher.partyName,
      direction: directionOf(voucher) as 'receivable' | 'payable',
      code: ref.code,
      billRate: ref.rate,
      foreignAmount: ref.foreignAmount,
      outstandingForeign: outstanding,
      baseValue,
      closingRate: closing.rate,
      revalued,
      difference: round2(signed),
      side: signed >= 0 ? 'gain' : 'loss',
    });
  }
  const gain = round2(rows.filter((row) => row.difference > 0).reduce((sum, row) => sum + row.difference, 0));
  const loss = round2(Math.abs(rows.filter((row) => row.difference < 0).reduce((sum, row) => sum + row.difference, 0)));
  return { rows, gain, loss, net: round2(gain - loss) };
}

/**
 * One balanced exchange-difference entry. The ledger engine gives a journal a single
 * debit and a single credit (§17), so a difference is posted as a pair of ledger names
 * rather than as one multi-line voucher — the currency screen raises one journal per row.
 */
export interface FxJournalPair {
  date: ISODate;
  debit: string;
  credit: string;
  amount: number;
  narration: string;
}

/**
 * A gain credits income and debits the party, because the party's rupee value is what
 * moved; a loss is the mirror. Returned as drafts, not written — posting them is the
 * operator's decision, the same rule the GST reversal drafts follow.
 */
export function realisationJournal(rows: RealisationRow[], asOf: ISODate): FxJournalPair[] {
  return rows
    .filter((row) => row.difference !== 0)
    .map((row) => {
      const amount = round2(Math.abs(row.difference));
      const narration = `FX ${row.difference > 0 ? 'gain' : 'loss'} on ${row.settleNumber} vs ${row.billNumber}`;
      return row.difference > 0
        ? { date: asOf, debit: row.partyName, credit: FX_GAIN_LEDGER, amount, narration }
        : { date: asOf, debit: FX_LOSS_LEDGER, credit: row.partyName, amount, narration };
    });
}

export function revaluationJournal(rows: FxBill[], asOf: ISODate): FxJournalPair[] {
  return rows
    .filter((row) => row.difference !== 0)
    .map((row) => {
      const amount = round2(Math.abs(row.difference));
      const narration = `Revalue ${row.code} ${row.outstandingForeign} on ${row.number} at ${row.closingRate}`;
      return row.difference > 0
        ? { date: asOf, debit: row.partyName, credit: FX_GAIN_LEDGER, amount, narration }
        : { date: asOf, debit: FX_LOSS_LEDGER, credit: row.partyName, amount, narration };
    });
}

export interface FxOverview {
  bills: number;
  openBills: number;
  foreignTotalBase: number;
  openBase: number;
  openRevalued: number;
  settledForeign: number;
  gain: number;
  loss: number;
  net: number;
  rates: { code: string; rate: number; asOf: ISODate }[];
}

/** Everything the currency screen header and the closing note need, in one read. */
export function fxOverview(dataset: ErpDataset, period: ErpPeriod, asOf: ISODate): FxOverview {
  const books = fxVouchers(dataset);
  const realisation = realisationReport(dataset, period);
  const revalued = revaluationReport(dataset, asOf);
  const codes = Array.from(new Set(books.map((voucher) => voucher.currency?.code ?? '').filter(Boolean)));
  return {
    bills: books.length,
    openBills: revalued.rows.length,
    foreignTotalBase: round2(books.reduce((sum, voucher) => sum + (voucher.total || 0), 0)),
    openBase: round2(revalued.rows.reduce((sum, row) => sum + row.baseValue, 0)),
    openRevalued: round2(revalued.rows.reduce((sum, row) => sum + row.revalued, 0)),
    settledForeign: round2(realisation.rows.reduce((sum, row) => sum + row.settledForeign, 0)),
    gain: realisation.gain,
    loss: realisation.loss,
    net: realisation.net,
    rates: codes.map((code) => {
      const found = rateOn(dataset, code, asOf);
      return { code, rate: found?.rate ?? 0, asOf: found?.asOf ?? asOf };
    }),
  };
}

const CSV_COLUMNS = {
  realisation: ['bill', 'bill_date', 'settlement', 'settle_date', 'party', 'currency', 'settled_foreign', 'bill_rate', 'settle_rate', 'difference_inr'],
  revaluation: ['bill', 'bill_date', 'party', 'direction', 'currency', 'outstanding_foreign', 'bill_rate', 'closing_rate', 'value_inr', 'revalued_inr', 'difference_inr'],
} as const;

export function fxToCsv(scope: 'realisation', dataset: ErpDataset, period: ErpPeriod): string;
export function fxToCsv(scope: 'revaluation', dataset: ErpDataset, period: ErpPeriod): string;
export function fxToCsv(scope: 'realisation' | 'revaluation', dataset: ErpDataset, period: ErpPeriod): string {
  const escape = (value: string | number) => {
    const text = String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [CSV_COLUMNS[scope].join(',')];
  if (scope === 'realisation') {
    for (const row of realisationReport(dataset, period).rows) {
      lines.push([
        row.billNumber, row.billDate, row.settleNumber, row.settleDate, row.partyName, row.code,
        row.settledForeign, row.billRate, row.settleRate, row.difference,
      ].map(escape).join(','));
    }
  } else {
    for (const row of revaluationReport(dataset, period.to).rows) {
      lines.push([
        row.number, row.date, row.partyName, row.direction, row.code, row.outstandingForeign,
        row.billRate, row.closingRate, row.baseValue, row.revalued, row.difference,
      ].map(escape).join(','));
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Guards a currency edit before it reaches the reducer. A rate table with a zero or
 * negative point would silently turn every foreign voucher into a rupee one, so the
 * whole write is refused rather than clamped.
 */
export function validateRateInput(
  input: {
    code?: string;
    date?: string;
    rate?: unknown;
  },
  base: string = BASE_CURRENCY,
): { ok: true; code: string; date: ISODate; rate: number } | { ok: false; error: string } {
  const code = (input.code ?? '').trim().toUpperCase();
  if (!isKnownCurrency(code)) return { ok: false, error: 'unknown_currency' };
  if (code === base.trim().toUpperCase()) return { ok: false, error: 'base_currency_rate' };
  if (!input.date || !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return { ok: false, error: 'invalid_date' };
  const rate = cleanRate(input.rate);
  if (rate === null) return { ok: false, error: 'invalid_rate' };
  return { ok: true, code, date: input.date as ISODate, rate };
}
