import type { CashPlan, ErpDataset, ScenarioCashAssumptions, Voucher } from '@/types/erp';
import type { ISODate } from '@/types/admin';
import { buildBills, type BillRow } from './bills';
import { activeVouchers } from './dataset';
import { addDays, daysBetween, monthBounds, startOfMonth, todayLocal } from './date';
import { fiscalYearStartYear, filingCalendar } from './gstFiling';
import { gstr3bSummary } from './gstReturns';
import { payrollVoucherDate, salaryLine } from './payroll';
import { effectiveDateOf, pdcRows } from './pdc';
import { round2 } from './money';
import { cashBalanceAt } from './cashflow';

/**
 * P-096 — forward cash-flow projection.
 *
 * Every other statement in this application looks backwards. The trial balance, the P&L, the
 * cash-flow statement and the GST registers all answer "what happened", and they answer it
 * exactly, because the evidence is in the books. A business owner asking "will I be able to
 * pay on the 5th" needs the opposite direction, and the opposite direction has no evidence —
 * only promises, dates, and the firm's own habits. Which is exactly why this file is written
 * the way it is.
 *
 * Three rules hold the whole thing together.
 *
 * **1. Every rupee names where it came from.** A projection that shows one number is a
 *    guess wearing a decimal point. Each row here carries a `source` and a `basis` sentence,
 *    and `SOURCE_RULES` states the policy behind the source in the register's own words, so
 *    the screen can show its work. Five of the six sources are arithmetic on records the
 *    firm already keeps — bills, post-dated instruments, the payroll register, the GST
 *    calendar, the plan book — and only the lag assumption is a judgement.
 *
 * **2. Measured beats assumed, and says which it is.** The app knows which bills this firm's
 *    customers actually paid and on what day, so `partyLagStats` takes the median of that
 *    behaviour and uses it wherever the sample is big enough; a new customer with no history
 *    falls back to the scenario assumption, and the row is labelled `assumed` rather than
 *    quietly dressed up as fact. A projection's value is that the owner can argue with it.
 *
 * **3. Nothing is counted twice, and nothing is dropped silently.** The double-count risks in
 *    a projection like this are structural, not theoretical: a post-dated cheque both settles a
 *    bill *and* is a dated movement; a salary voucher both closes the payroll cost *and* is a
 *    movement; a write-off is money that will not come but still sits in receivables. So the
 *    money that is already decided by the books is taken first (path A, `bankingDate` after
 *    today), and the bill path only projects what `buildBills` still shows as outstanding —
 *    which, because `allocationIndex` counts a settlement the day it is entered, is already
 *    net of the cheques in hand. Everything the projection refuses is *counted* in `excluded`
 *    and printed under the chart. A silent omission is how a forecast becomes a lie.
 *
 * What is deliberately **not** modelled: loan and EMI schedules. This application has no loan
 * ledger, and inventing one inside a projection engine would put a number on screen that no
 * voucher can be reconciled to. The `cashPlans` register in P-096 exists precisely so that an
 * EMI is a *record the firm typed* — with an amount, a cadence and an anchor date — rather
 * than a coefficient somebody chose for it.
 */

export const DEFAULT_PROJECTION_MONTHS = 6;
export const MAX_PROJECTION_MONTHS = 24;

/** The six places future money can come from, and the policy behind each. */
export type PlanSource =
  | 'booked'
  | 'bills'
  | 'payroll'
  | 'gst'
  | 'plan'
  | 'order';

export interface SourceRule {
  label: string;
  /** The policy, in the register's own voice: what the engine is entitled to assume. */
  rule: string;
}

export const SOURCE_RULES: Record<PlanSource, SourceRule> = {
  booked: {
    label: 'Already in the books',
    rule: 'A posted receipt, payment or contra whose banking day has not arrived. The firm has '
      + 'decided this money moves; a post-dated instrument projects on the cheque date, not the voucher date.',
  },
  bills: {
    label: 'Open bills',
    rule: 'Outstanding bill-wise value after every allocation the books already hold. It lands on its '
      + 'due date plus the median delay this firm has actually measured for that party, and bad-debt '
      + 'cover is taken off inflows when the scenario asks for it.',
  },
  payroll: {
    label: 'Salaries',
    rule: 'Net pay on the last day of each month with no posted Pay Voucher yet, from the live employee '
      + 'master and the attendance register. Employer PF and TDS leave on their own statutory dates, so '
      + 'they are projected separately from the net pay.',
  },
  gst: {
    label: 'GST payments',
    rule: 'Net 3-B liability for a month that has closed and has not been paid, taken from the same '
      + 'gstr3bSummary the return is filed from. A filed return with a paid stamp is settled money and is '
      + 'not projected again; a filed return with a shortfall projects the shortfall.',
  },
  plan: {
    label: 'Plan book',
    rule: 'A movement the firm told the application about and the books have no voucher for — a loan EMI, '
      + 'rent, a tax instalment, a dividend. Monthly and quarterly plans repeat from their anchor date; '
      + 'a paused plan is skipped and counted.',
  },
  order: {
    label: 'Unbilled orders',
    rule: 'Only when the scenario asks for it: an order the firm has not yet raised a document against, '
      + 'at its full value less whatever a voucher already links to it. An order is a wish, not a '
      + 'receivable, which is why it is off by default.',
  },
};

export interface ProjectedItem {
  id: string;
  date: ISODate;
  direction: 'in' | 'out';
  /** Always positive; `direction` carries the sign. */
  amount: number;
  source: PlanSource;
  party?: string;
  /** The document or plan this row stands for. */
  detail: string;
  /** Why this date, for this row. Printed in the "show my working" column. */
  basis: string;
  /** 'measured' = the books decided it; 'assumed' = an assumption filled the gap. */
  confidence: 'measured' | 'assumed';
}

export interface ProjectionBucket {
  period: string;
  label: string;
  from: ISODate;
  to: ISODate;
  opening: number;
  in: number;
  out: number;
  net: number;
  closing: number;
  /** Where the month's money comes from and goes, so a spike is explainable. */
  sources: { source: PlanSource; label: string; in: number; out: number }[];
}

export interface LagStat {
  median: number;
  samples: number;
  /** Whose behaviour this is. 'all parties' when nobody has a big enough sample. */
  scope: string;
}

export interface ProjectionOptions {
  today?: ISODate;
  months?: number;
  assumptions: ScenarioCashAssumptions;
  /** Shown in the basis line so a scenario's assumptions travel with the figures. */
  basis?: string;
}

export interface ProjectionExcluded {
  /** Receivables written off — money the firm has decided not to chase. */
  writtenOff: { count: number; value: number };
  /** Receivables frozen by a dispute; excluded until the dispute is closed. */
  frozen: { count: number; value: number };
  /** Cheques stopped, bounced or cancelled: the bank will not move this money. */
  blockedInstruments: { count: number; value: number };
  /** Advances and on-account money: cash already received, so not a future inflow. */
  advances: { count: number; value: number };
  /** Plan rows whose anchor date has already passed. */
  stalePlanRows: number;
  /** Plans switched off. */
  pausedPlans: number;
  /** Documents standing in an approval queue — never counted, whatever the scenario. */
  heldForApproval: number;
}

export interface CashProjection {
  today: ISODate;
  from: ISODate;
  to: ISODate;
  months: number;
  /** Cash and bank the projection starts from, with unbanked instruments taken out. */
  opening: number;
  /** What the ledger itself says, before that correction. */
  booksOpening: number;
  /** Post-dated money the ledger has counted and the bank has not moved. */
  unbankedAdjustment: number;
  buckets: ProjectionBucket[];
  items: ProjectedItem[];
  totals: { in: number; out: number; net: number; closing: number };
  /** The tightest closing balance in the horizon, and the month it happens in. */
  worst: { period: string; label: string; closing: number };
  /** The first day the running balance falls below the scenario minimum. */
  breach: { date: ISODate; balance: number; shortfall: number; days: number } | null;
  minCashBalance: number;
  assumptions: ScenarioCashAssumptions;
  lag: { receivable: LagStat | null; payable: LagStat | null };
  /** How many of the projected rupees are measured rather than assumed. */
  coverage: { measured: number; assumed: number };
  excluded: ProjectionExcluded;
  basis: string;
}

function money(value: number): number {
  return round2(Math.abs(Number.isFinite(value) ? value : 0));
}

/**
 * The day the bank actually moves the money. P-180 already established this vocabulary:
 * an instrument's own date outranks the voucher date, and `effectiveDate` outranks the
 * voucher date for a back-dated or forward-dated entry.
 */
function bankingDate(voucher: Voucher): ISODate {
  if (voucher.cheque?.date) return voucher.cheque.date;
  return effectiveDateOf(voucher);
}

const MONEY_TYPES: Voucher['type'][] = ['receipt', 'payment', 'contra'];

/**
 * How this firm's customers and suppliers actually behave, measured off the settled bills.
 * A party with fewer than two settled documents has no behaviour to measure, and the caller
 * falls back to the scenario assumption instead of inventing a pattern from one sample.
 */
export function partyLagStats(
  bills: BillRow[],
  direction: 'in' | 'out',
): { overall: LagStat | null; byParty: Map<string, LagStat> } {
  const wanted = direction === 'in' ? 'receivable' : 'payable';
  const lags: number[] = [];
  const perParty = new Map<string, number[]>();
  for (const row of bills) {
    if (row.direction !== wanted) continue;
    if (row.status !== 'settled' || !row.lastAllocationDate) continue;
    const lag = daysBetween(row.dueDate, row.lastAllocationDate);
    lags.push(lag);
    const bucket = perParty.get(row.partyName) ?? [];
    bucket.push(lag);
    perParty.set(row.partyName, bucket);
  }
  const median = (values: number[]): number => {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  };
  const byParty = new Map<string, LagStat>();
  for (const [party, values] of perParty) {
    if (values.length < 2) continue;
    byParty.set(party, { median: median(values), samples: values.length, scope: party });
  }
  return {
    overall: lags.length >= 3 ? { median: median(lags), samples: lags.length, scope: 'all parties' } : null,
    byParty,
  };
}

/**
 * Repetition for a plan row. `once` is its own date; monthly and quarterly plans walk forward
 * from the anchor, and a day-of-month the target month does not have (the 31st in February)
 * lands on that month's last day, which is what a standing instruction does in a bank.
 */
export function cashPlanOccurrences(plan: CashPlan, from: ISODate, to: ISODate): ISODate[] {
  if (plan.cadence === 'once') {
    return plan.anchor >= from && plan.anchor <= to ? [plan.anchor] : [];
  }
  const step = plan.cadence === 'quarterly' ? 3 : 1;
  const anchorDay = Number(plan.anchor.slice(8, 10)) || 1;
  const out: ISODate[] = [];
  let cursor = startOfMonth(from < plan.anchor ? plan.anchor : from);
  const last = startOfMonth(to);
  let guard = 0;
  while (cursor <= last && guard < 400) {
    guard += 1;
    if (cursor >= startOfMonth(plan.anchor) && (monthsFrom(plan.anchor, cursor) % step === 0)) {
      const bounds = monthBounds(cursor);
      const day = Math.min(anchorDay, Number(bounds.to.slice(8, 10)));
      const date = `${bounds.from.slice(0, 8)}${String(day).padStart(2, '0')}` as ISODate;
      if (date >= from && date <= to) out.push(date);
    }
    cursor = monthBounds(cursor, 1).from;
  }
  return out;
}

function monthsFrom(anchor: ISODate, cursor: ISODate): number {
  const [ay, am] = anchor.split('-').map(Number);
  const [cy, cm] = cursor.split('-').map(Number);
  return (cy - ay) * 12 + (cm - am);
}

function monthLabelOf(period: string): string {
  const [year, month] = period.split('-').map(Number);
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${names[month - 1]} ${String(year).slice(2)}`;
}

/**
 * The projection. `dataset` may be a scenario dataset — that is the point of P-101 existing,
 * and the reason the engine reads nothing but `dataset` fields.
 */
export function projectCashFlow(
  dataset: ErpDataset,
  options: ProjectionOptions,
): CashProjection {
  const today = options.today ?? todayLocal();
  const months = Math.min(Math.max(Math.round(options.months ?? DEFAULT_PROJECTION_MONTHS), 1), MAX_PROJECTION_MONTHS);
  const assumptions = options.assumptions;
  const horizonEnd = monthBounds(today, months - 1).to;
  const dayAfter = addDays(today, 1);
  const items: ProjectedItem[] = [];
  const excluded: ProjectionExcluded = {
    writtenOff: { count: 0, value: 0 },
    frozen: { count: 0, value: 0 },
    blockedInstruments: { count: 0, value: 0 },
    advances: { count: 0, value: 0 },
    stalePlanRows: 0,
    pausedPlans: 0,
    heldForApproval: 0,
  };

  const bills = buildBills(dataset, { asOf: today }).bills;
  const lagIn = partyLagStats(bills, 'in');
  const lagOut = partyLagStats(bills, 'out');
  // Counted, not assumed away: an approval queue the operator does not own is the one reason
  // a bill this firm owes may not move on the day the projection says it will.
  excluded.heldForApproval = dataset.vouchers.filter(
    (voucher) => !voucher.deleted && voucher.status === 'approval',
  ).length;

  // ---- Path A — money the books have already decided. -------------------------------
  const instrumentState = new Map(pdcRows(dataset, today).map((row) => [row.voucher.id, row]));
  // Remembered so path B does not also describe an unallotted receipt as money already banked:
  // a cheque dated ahead sits in the projection, not in the exclusions.
  const bookedIds = new Set<string>();
  // Rupees the ledger has already counted but the bank has not been asked to move — a receipt
  // keyed on the 24th whose cheque is dated the 8th. Left alone, the projection would show that
  // money in the opening balance *and* in the future list, so the opening is corrected by this
  // figure and the correction is printed rather than hidden.
  let unbanked = 0;
  for (const voucher of activeVouchers(dataset)) {
    if (voucher.status !== undefined && voucher.status !== 'posted') continue;
    if (!MONEY_TYPES.includes(voucher.type)) continue;
    // A contra moves money between two of the firm's own accounts. The combined cash-and-bank
    // position this report tracks does not change, so projecting it would double-count the
    // same rupee on both sides of the month.
    if (voucher.type === 'contra') continue;
    const when = bankingDate(voucher);
    if (when <= today) continue; // already inside the opening balance
    if (when > horizonEnd) {
      // Past the horizon the movement is neither projected nor removed from the opening figure.
      // The money is real and merely late; taking it out here would drop it off the sheet, which
      // is the silent omission this whole report is written against.
      continue;
    }
    if (voucher.date <= today) {
      unbanked = round2(unbanked + (voucher.type === 'payment' ? -money(voucher.total) : money(voucher.total)));
    }
    const instrument = instrumentState.get(voucher.id);
    if (instrument && !instrument.outstanding) {
      excluded.blockedInstruments.count += 1;
      excluded.blockedInstruments.value = round2(excluded.blockedInstruments.value + money(voucher.total));
      continue;
    }
    bookedIds.add(voucher.id);
    items.push({
      id: `bk-${voucher.id}`,
      date: when,
      direction: voucher.type === 'payment' ? 'out' : 'in',
      amount: money(voucher.total),
      source: 'booked',
      party: voucher.partyName,
      detail: `${voucher.number}${instrument ? ` · chq ${instrument.chequeNumber}` : ''}`,
      basis: instrument
        ? `Post-dated instrument dated ${when}${
            voucher.allocations?.length
              ? '; the bill it was allotted to is already settled'
              : '; the money has not been banked yet'
          }.`
        : `Posted voucher dated ${when}.`,
      confidence: 'measured',
    });
  }

  // ---- Path B — the bills that are still open. -------------------------------------
  const badDebt = Math.min(Math.max(assumptions.badDebtPercent, 0), 100) / 100;
  for (const row of bills) {
    if (row.billType !== 'invoice') {
      // §20.1 unallotted money — an advance with no bill to consume it, or cash taken on account.
      // Where the money has already moved it is not a future movement, so it is counted out loud
      // rather than dropped; where path A is already projecting the cheque, it stays there.
      if (Math.abs(row.outstanding) > 0.005 && !bookedIds.has(row.voucherId)) {
        excluded.advances.count += 1;
        excluded.advances.value = round2(excluded.advances.value + Math.abs(row.outstanding));
      }
      continue;
    }
    if (row.outstanding <= 0.005) {
      if (row.outstanding < -0.005) {
        excluded.advances.count += 1;
        excluded.advances.value = round2(excluded.advances.value + Math.abs(row.outstanding));
      }
      continue;
    }
    if (row.status === 'write-off') {
      if (row.direction === 'receivable') {
        excluded.writtenOff.count += 1;
        excluded.writtenOff.value = round2(excluded.writtenOff.value + row.outstanding);
      }
      continue;
    }
    if (row.status === 'frozen') {
      excluded.frozen.count += 1;
      excluded.frozen.value = round2(excluded.frozen.value + row.outstanding);
      continue;
    }
    if (row.status === 'settled') continue;

    const incoming = row.direction === 'receivable';
    const stat = incoming ? lagIn : lagOut;
    const partyStat = stat.byParty.get(row.partyName) ?? null;
    const fallback = incoming ? assumptions.receivableLagDays : assumptions.payableLagDays;
    const lag = partyStat ? partyStat.median : stat.overall ? stat.overall.median : fallback;
    const measured = Boolean(partyStat || stat.overall);
    const duePlusLag = addDays(row.dueDate, lag);
    const overdue = row.dueDate < today;
    const when: ISODate = duePlusLag > today ? duePlusLag : dayAfter;
    let amount = money(row.outstanding);
    if (incoming && badDebt > 0) amount = round2(amount * (1 - badDebt));
    if (amount <= 0) continue;
    items.push({
      id: `bl-${row.id}`,
      date: when,
      direction: incoming ? 'in' : 'out',
      amount,
      source: 'bills',
      party: row.partyName,
      detail: `${row.number} · ${row.band}`,
      basis: overdue
        ? `Overdue since ${row.dueDate}; projected at the first day of the horizon rather than a date it has already missed.`
        : `Due ${row.dueDate}${row.dueDateSource === 'credit-days' ? ' (credit days, no date on the invoice)' : ''} plus ${lag}d ${
            partyStat ? `measured from ${partyStat.samples} settled bills of ${row.partyName}` : stat.overall ? `measured from ${stat.overall.samples} settled bills` : 'from the scenario assumption'
          }.`,
      confidence: measured ? 'measured' : 'assumed',
    });
  }

  // ---- Path C — salaries for a month nobody has run yet. ---------------------------
  const runMonths = new Set(
    dataset.salaryRuns
      .filter((run) => {
        if (!run.voucherId) return false;
        const voucher = dataset.vouchers.find((row) => row.id === run.voucherId);
        return Boolean(voucher) && !voucher?.deleted && bankingDate(voucher!) <= today;
      })
      .map((run) => run.month),
  );
  for (let offset = 0; offset < months; offset += 1) {
    const bounds = monthBounds(today, offset);
    const period = bounds.from.slice(0, 7);
    if (runMonths.has(period)) continue;
    const payable = dataset.employees.filter(
      (employee) => employee.active && employee.joinDate <= bounds.to,
    );
    if (payable.length === 0) continue;
    const net = round2(
      payable.reduce((sum, employee) => sum + salaryLine(employee).net, 0),
    );
    const charges = round2(
      payable.reduce((sum, employee) => {
        const line = salaryLine(employee);
        return sum + line.pf + line.tds;
      }, 0),
    );
    // P-056/P-057 raise a Pay Voucher on the last day of the salary month. For a month that
    // is already running that date is in the past, so the money is projected at month end —
    // the day the pay actually leaves — rather than back-dated into the opening balance.
    const postedOn = payrollVoucherDate(period, today);
    const when: ISODate = postedOn > today ? postedOn : bounds.to;
    items.push({
      id: `pr-${period}`,
      date: when,
      direction: 'out',
      amount: net,
      source: 'payroll',
      detail: `${payable.length} employee${payable.length === 1 ? '' : 's'}`,
      basis: `Net pay for ${period}, from the live employee master. No Pay Voucher is posted for this month yet.`,
      confidence: 'assumed',
    });
    if (charges > 0) {
      // The deposit falls in the following month on its own statutory date; if that is past
      // the horizon it is not projected, which is stated rather than hidden.
      const statuary = addDays(bounds.to, 15);
      if (statuary <= horizonEnd && statuary > today) {
        items.push({
          id: `pf-${period}`,
          date: statuary,
          direction: 'out',
          amount: charges,
          source: 'payroll',
          detail: `PF and TDS for ${period}`,
          basis: 'Deducted contributions and tax deposited on the 15th of the following month.',
          confidence: 'assumed',
        });
      }
    }
  }

  // ---- Path D — GST the firm owes and has not paid. --------------------------------
  const startYear = fiscalYearStartYear(today);
  const calendars = [startYear, startYear + 1].flatMap((year) => filingCalendar(dataset, year, today));
  const seenPeriods = new Set<string>();
  for (const month of calendars) {
    if (seenPeriods.has(month.period)) continue;
    seenPeriods.add(month.period);
    if (month.from > horizonEnd) continue;
    const summary = gstr3bSummary(dataset, month.from, month.to);
    const owed = round2(summary.payable + summary.payableRcm);
    if (owed <= 0.5) continue;
    const stamp = dataset.gstFilings.find((entry) => entry.period === month.period)?.gstr3b;
    const paid = stamp?.paid ?? 0;
    const shortfall = round2(owed - paid);
    if (shortfall <= 0.5) continue;
    const when: ISODate = month.gstr3bDue > today ? month.gstr3bDue : dayAfter;
    if (when > horizonEnd) continue;
    items.push({
      id: `gs-${month.period}`,
      date: when,
      direction: 'out',
      amount: shortfall,
      source: 'gst',
      detail: `GSTR-3B ${month.label}`,
      basis: stamp
        ? `Filed with a payment of ${paid.toFixed(2)} against a liability of ${owed.toFixed(2)}; the balance is still owed.`
        : month.gstr3b === 'overdue'
          ? `Return for ${month.label} is overdue; projected at the next working day of the horizon.`
          : `Net liability of ${month.label}, taken from the same summary the return is filed from.`,
      confidence: 'measured',
    });
  }

  // ---- Path E — the plan book. ----------------------------------------------------
  for (const plan of dataset.cashPlans ?? []) {
    if (plan.active === false) {
      excluded.pausedPlans += 1;
      continue;
    }
    const dates = cashPlanOccurrences(plan, dayAfter, horizonEnd);
    if (dates.length === 0 && plan.anchor < today) excluded.stalePlanRows += 1;
    dates.forEach((date, index) => {
      items.push({
        id: `cp-${plan.id}-${index}`,
        date,
        direction: plan.direction,
        amount: money(plan.amount),
        source: 'plan',
        detail: plan.name,
        basis: `${plan.cadence === 'once' ? 'One-off' : plan.cadence === 'quarterly' ? 'Quarterly' : 'Monthly'} plan from ${plan.anchor}${plan.note ? ` — ${plan.note}` : ''}.`,
        confidence: 'assumed',
      });
    });
  }

  // ---- Path F — orders, only when the scenario asks for a wish. -------------------
  if (assumptions.includeUnbilledOrders) {
    for (const order of dataset.orders) {
      if (order.status === 'cancelled' || order.status === 'closed') continue;
      if (order.kind !== 'sales_order' && order.kind !== 'purchase_order') continue;
      const billed = round2(
        activeVouchers(dataset)
          .filter((voucher) => voucher.orderId === order.id)
          .reduce((sum, voucher) => sum + Math.abs(voucher.total), 0),
      );
      const pending = round2(Math.abs(order.total) - billed);
      if (pending <= 0.005) continue;
      const when: ISODate = order.date > today ? order.date : dayAfter;
      if (when > horizonEnd) continue;
      items.push({
        id: `or-${order.id}`,
        date: when,
        direction: order.kind === 'sales_order' ? 'in' : 'out',
        amount: pending,
        source: 'order',
        party: order.partyName,
        detail: `${order.number} · ${order.kind === 'sales_order' ? 'Sales order' : 'Purchase order'}`,
        basis: `Order value less ${billed.toFixed(2)} already raised against it. An order is a wish, not a receivable.`,
        confidence: 'assumed',
      });
    }
  }

  // ---- Fold into buckets, walk the balance, find the breach. ----------------------
  items.sort((a, b) => a.date.localeCompare(b.date) || a.source.localeCompare(b.source));

  // One starting figure, shared by the month table and the day-by-day walk, so the breach date
  // can never contradict the closing balance printed above it.
  const startBalance = round2(cashBalanceAt(dataset, today) - unbanked);

  const buckets: ProjectionBucket[] = [];
  let opening = startBalance;
  for (let offset = 0; offset < months; offset += 1) {
    const bounds = monthBounds(today, offset);
    const from = bounds.from < today ? today : bounds.from;
    const rows = items.filter((item) => item.date >= from && item.date <= bounds.to);
    const inflow = round2(rows.filter((row) => row.direction === 'in').reduce((sum, row) => sum + row.amount, 0));
    const outflow = round2(rows.filter((row) => row.direction === 'out').reduce((sum, row) => sum + row.amount, 0));
    const bySource = new Map<PlanSource, { in: number; out: number }>();
    for (const row of rows) {
      const cell = bySource.get(row.source) ?? { in: 0, out: 0 };
      if (row.direction === 'in') cell.in = round2(cell.in + row.amount);
      else cell.out = round2(cell.out + row.amount);
      bySource.set(row.source, cell);
    }
    const closing = round2(opening + inflow - outflow);
    buckets.push({
      period: bounds.from.slice(0, 7),
      label: offset === 0 ? `${monthLabelOf(bounds.from.slice(0, 7))} (from the 1st)` : monthLabelOf(bounds.from.slice(0, 7)),
      from,
      to: bounds.to,
      opening,
      in: inflow,
      out: outflow,
      net: round2(inflow - outflow),
      closing,
      sources: [...bySource.entries()]
        .map(([source, cell]) => ({ source, label: SOURCE_RULES[source].label, ...cell }))
        .sort((a, b) => b.in + b.out - (a.in + a.out)),
    });
    opening = closing;
  }

  let running = startBalance;
  let breach: CashProjection['breach'] = null;
  for (const item of items) {
    running = round2(running + (item.direction === 'in' ? item.amount : -item.amount));
    if (running < assumptions.minCashBalance && !breach) {
      breach = {
        date: item.date,
        balance: running,
        shortfall: round2(assumptions.minCashBalance - running),
        days: daysBetween(today, item.date),
      };
    }
  }

  const worst = buckets.reduce((low, bucket) => (bucket.closing < low.closing ? bucket : low), buckets[0]);
  const measuredValue = round2(
    items.filter((item) => item.confidence === 'measured').reduce((sum, item) => sum + item.amount, 0),
  );
  const assumedValue = round2(
    items.filter((item) => item.confidence === 'assumed').reduce((sum, item) => sum + item.amount, 0),
  );

  return {
    today,
    from: today,
    to: horizonEnd,
    months,
    opening: startBalance,
    /** What the opening figure was corrected by; see the unbanked walk in path A. */
    booksOpening: cashBalanceAt(dataset, today),
    unbankedAdjustment: unbanked,
    buckets,
    items,
    totals: {
      in: round2(buckets.reduce((sum, bucket) => sum + bucket.in, 0)),
      out: round2(buckets.reduce((sum, bucket) => sum + bucket.out, 0)),
      net: round2(buckets.reduce((sum, bucket) => sum + bucket.net, 0)),
      closing: buckets.length ? buckets[buckets.length - 1].closing : startBalance,
    },
    worst: { period: worst.period, label: worst.label, closing: worst.closing },
    breach,
    minCashBalance: assumptions.minCashBalance,
    assumptions,
    lag: { receivable: lagIn.overall, payable: lagOut.overall },
    coverage: { measured: measuredValue, assumed: assumedValue },
    excluded,
    basis: options.basis ?? 'Books as posted',
  };
}

/** One-line answer to the question the owner actually walked in and asked. */
export function projectionHeadline(projection: CashProjection): string {
  if (projection.breach) {
    return `Cash falls below the minimum of ${projection.minCashBalance.toFixed(2)} on ${projection.breach.date} — short by ${projection.breach.shortfall.toFixed(2)}.`;
  }
  return `Cash stays above the minimum through ${projection.to}, ending at ${projection.totals.closing.toFixed(2)}.`;
}

export function cashProjectCsv(projection: CashProjection): (string | number)[][] {
  const rows: (string | number)[][] = [
    ['Cash-flow projection', projection.basis],
    ['From', projection.from, 'To', projection.to],
    ['Opening cash and bank', projection.opening],
    ...(projection.unbankedAdjustment
      ? [['Ledger showed', projection.booksOpening, 'less post-dated money not yet banked', projection.unbankedAdjustment]]
      : []),
    [],
    ['Month', 'Opening', 'In', 'Out', 'Net', 'Closing'],
    ...projection.buckets.map((bucket) => [
      bucket.label,
      bucket.opening,
      bucket.in,
      bucket.out,
      bucket.net,
      bucket.closing,
    ]),
    [],
    ['Date', 'Party', 'Particulars', 'Source', 'Confidence', 'In', 'Out', 'Why this date'],
    ...projection.items.map((item) => [
      item.date,
      item.party ?? '',
      item.detail,
      SOURCE_RULES[item.source].label,
      item.confidence,
      item.direction === 'in' ? item.amount : '',
      item.direction === 'out' ? item.amount : '',
      item.basis,
    ]),
    [],
    ['Excluded from the projection', 'Count', 'Value'],
    ['Written off', projection.excluded.writtenOff.count, projection.excluded.writtenOff.value],
    ['Frozen', projection.excluded.frozen.count, projection.excluded.frozen.value],
    ['Blocked instruments', projection.excluded.blockedInstruments.count, projection.excluded.blockedInstruments.value],
    ['Advances and on-account money', projection.excluded.advances.count, projection.excluded.advances.value],
    ['Plan rows already past', projection.excluded.stalePlanRows, ''],
    ['Paused plans', projection.excluded.pausedPlans, ''],
    ['Documents held for approval', projection.excluded.heldForApproval, ''],
  ];
  return rows;
}
