import type {
  ErpDataset,
  LedgerEntry,
  ScenarioCashAssumptions,
  ScenarioView,
  Voucher,
} from '@/types/erp';
import { visibleVouchers } from './dataset';
import { VOUCHER_META } from './constants';
import { voucherToLedgerEntries } from './gst';
import { round2 } from './money';

/**
 * P-101 — scenario views.
 *
 * A chartered accountant does not ask a business for "the accounts". She asks for the
 * accounts *on a basis*: the statutory books, the management reading that includes the
 * bills still in draft, the projection that counts the optional entries. Tally has carried
 * that idea for twenty years as alternate and optional groups precisely so that one set of
 * vouchers can answer two questions without anybody having to post a document they do not
 * believe in.
 *
 * The whole module rests on one seam. Every statement engine in this application reads
 * `dataset.ledgers` (see `accounts.ts` and `cashflow.ts`) or `dataset.vouchers` (see
 * `bills.ts`, `gstReturns.ts`, `gstFiling.ts`), and both of those are derived from the same
 * voucher list by `datasetLedgersFor`. So a scenario is not a second copy of the books and
 * not a filter bolted onto each report: it is a *variant dataset* — a different voucher list
 * with its ledgers rebuilt — and every existing engine then reads the right numbers without
 * knowing a scenario exists. That is why this file returns an `ErpDataset` and nothing exotic.
 *
 * Three honest limits are worth stating, because each one is a place where a cheaper
 * implementation would have quietly lied:
 *
 * 1. `voucherToLedgerEntries` refuses to post an optional voucher (gst.ts:85). That guard is
 *    correct and stays. Here it is honoured by *asking a different question* — the what-if
 *    builds entries from a copy with the flag lifted, so the number exists only inside the
 *    scenario dataset and can never reach the real books.
 * 2. A voucher waiting on approval is never pulled in by any scenario. "Include drafts" means
 *    drafts; an approval-pending document is withheld by a control the operator does not own,
 *    and a what-if that walks around it would be teaching people to ignore their own limits.
 * 3. Memorandum-class documents (quotation, purchase order, delivery challan, receipt note,
 *    rejection, attendance, memorandum) have no debit and credit to invent. Including them
 *    reports a *value*, separately, and never adds it to a statement — exactly as §"memorandum
 *    records" behaves in the day book.
 */

export const BASE_SCENARIO_ID = 'base';

/** What a firm that has never touched the screen assumes about its own money. */
export const DEFAULT_CASH_ASSUMPTIONS: ScenarioCashAssumptions = {
  receivableLagDays: 7,
  payableLagDays: 2,
  badDebtPercent: 0,
  minCashBalance: 0,
  includeUnbilledOrders: false,
};

/** The statutory reading: posted vouchers only, nothing invented, nothing re-based. */
export function baseScenario(): ScenarioView {
  const now = new Date().toISOString();
  return {
    id: BASE_SCENARIO_ID,
    name: 'Books as posted',
    note: 'Posted vouchers only. This is the statutory reading every return is filed from.',
    includeOptional: false,
    includeDrafts: false,
    includeMemorandum: false,
    createdBy: 'system',
    createdAt: now,
  };
}

export function findScenario(dataset: ErpDataset, id?: string): ScenarioView | null {
  if (!id || id === BASE_SCENARIO_ID) return null;
  return dataset.scenarios?.find((row) => row.id === id) ?? null;
}

/**
 * A saved report view can point at a scenario somebody has since deleted. The report must
 * still open — silently falling back to the books would print statutory figures under a
 * management label — so the screen asks this and shows the answer as a warning strip.
 */
export function scenarioProblem(dataset: ErpDataset, id?: string): string | null {
  if (!id || id === BASE_SCENARIO_ID) return null;
  const found = dataset.scenarios?.find((row) => row.id === id);
  if (!found) return `The scenario "${id}" this view was saved against no longer exists.`;
  return null;
}

export function mergeCashAssumptions(
  scenario: { cash?: Partial<ScenarioCashAssumptions> } | null | undefined,
): ScenarioCashAssumptions {
  const cash = scenario?.cash ?? {};
  const clamp = (value: number | undefined, fallback: number, max: number): number => {
    const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
    return Math.min(Math.max(Math.round(n), 0), max);
  };
  return {
    receivableLagDays: clamp(cash.receivableLagDays, DEFAULT_CASH_ASSUMPTIONS.receivableLagDays, 365),
    payableLagDays: clamp(cash.payableLagDays, DEFAULT_CASH_ASSUMPTIONS.payableLagDays, 365),
    badDebtPercent: clamp(cash.badDebtPercent, 0, 100),
    minCashBalance: Number.isFinite(cash.minCashBalance) ? round2(cash.minCashBalance!) : 0,
    includeUnbilledOrders: cash.includeUnbilledOrders === true,
  };
}

/** One line, printed above every figure, that says which books the figure came from. */
export function scenarioBasis(scenario: ScenarioView | null): string {
  if (!scenario) return 'Books as posted';
  const parts: string[] = [];
  if (scenario.includeDrafts) parts.push('drafts posted');
  if (scenario.includeOptional) parts.push('optional records counted');
  if (scenario.includeMemorandum) parts.push('memorandum value shown');
  if (scenario.asOf) parts.push(`up to ${scenario.asOf}`);
  if (parts.length === 0) return `${scenario.name} — same documents as the books`;
  return `${scenario.name} — ${parts.join(', ')}`;
}

export interface ScenarioCount {
  count: number;
  value: number;
}

const EMPTY_COUNT: ScenarioCount = { count: 0, value: 0 };

export interface ScenarioReading {
  /** null means the statutory reading. */
  scenario: ScenarioView | null;
  /** A dataset the whole application can consume: scenario vouchers, rebuilt ledgers. */
  dataset: ErpDataset;
  basis: string;
  /** Documents this reading adds on top of the books, counted and valued. */
  added: { optional: ScenarioCount; drafts: ScenarioCount };
  /** Memorandum-class documents: value only, never posted. */
  memorandum: ScenarioCount;
  /** Documents standing in an approval queue. No scenario may count them; this is the tally. */
  heldForApproval: number;
  /** The figures on screen differ from the books. False for the statutory reading. */
  changed: boolean;
}

function isPostingType(voucher: Voucher): boolean {
  // Two independent refusals, both real: the document's class may carry no debit and credit
  // at all, and a single posting-class voucher may still be flagged not to post.
  return VOUCHER_META[voucher.type].posting && voucher.posting !== false;
}

function voucherValue(voucher: Voucher): number {
  return round2(Number.isFinite(voucher.total) ? voucher.total : 0);
}

/**
 * Decide, for one document, whether the scenario counts it. Exported because `readScenario`
 * and `scenarioDelta` have to give the same answer for the same voucher — the reading builds the
 * dataset from this decision and the panel reports the count — and two implementations of that
 * yes-or-no is how a report starts disagreeing with itself.
 */
export function scenarioInclusion(voucher: Voucher, scenario: ScenarioView | null): 'books' | 'optional' | 'draft' | 'memo' | 'excluded' {
  const settled = voucher.status === undefined || voucher.status === 'posted';
  if (!isPostingType(voucher)) {
    // Memorandum class: only ever a value, and only when asked for.
    return scenario?.includeMemorandum ? 'memo' : 'excluded';
  }
  if (voucher.optional) {
    if (settled && scenario?.includeOptional) return 'optional';
    return 'excluded';
  }
  if (settled) return 'books';
  if (voucher.status === 'approval') return 'excluded';
  if (scenario?.includeDrafts && (voucher.status === 'draft' || voucher.status === 'unposted')) return 'draft';
  return 'excluded';
}

/**
 * The document as the scenario sees it. `optional: false` and `status: 'posted'` are not
 * tricks to get past a guard — they are the literal content of the question "what if this
 * record were in the books?". Every engine in this application derives its numbers from the
 * voucher list, so the scenario answers that question once, here, instead of teaching twelve
 * call sites to remember a flag and guaranteeing that one of them forgets. The real dataset
 * is never mutated; these are copies, and the original documents keep their badges.
 */
function scenarioCopy(voucher: Voucher, way: 'books' | 'optional' | 'draft'): Voucher {
  if (way === 'optional') return { ...voucher, optional: false };
  if (way === 'draft') return { ...voucher, status: 'posted' };
  return voucher;
}

/**
 * The seam itself. `readScenario(base)` returns the dataset unchanged in every material
 * respect: the voucher list it selects is the list `datasetLedgersFor` already uses, and the
 * ledgers it rebuilds are the ledgers the reducer materialises on every write.
 */
export function readScenario(dataset: ErpDataset, scenario: ScenarioView | null): ScenarioReading {
  const approvalQueue = dataset.vouchers.filter(
    (voucher) => !voucher.deleted && voucher.status === 'approval',
  ).length;
  if (!scenario) {
    // The statutory reading is the dataset, returned untouched. Not a rebuild that happens to be
    // equal to it — the same ledgers the reducer materialised, so a report opened on "Books as
    // posted" cannot differ from a report nobody switched a basis on.
    return {
      scenario: null,
      dataset,
      basis: scenarioBasis(null),
      added: { optional: { ...EMPTY_COUNT }, drafts: { ...EMPTY_COUNT } },
      memorandum: { ...EMPTY_COUNT },
      heldForApproval: approvalQueue,
      changed: false,
    };
  }
  const live = visibleVouchers(dataset);
  const vouchers: Voucher[] = [];
  const memoDocs: Voucher[] = [];
  const added = { optional: { count: 0, value: 0 }, drafts: { count: 0, value: 0 } };
  let memoValue = 0;
  // The approval queue is counted on the documents that exist today, whatever date the basis
  // stops at: it is a control statistic about the firm, not a figure in a statement.
  const held = live.filter((voucher) => voucher.status === 'approval').length;
  // A cut-off applies to the document list, not to the ledger rows alone. Every statement engine
  // reads either `vouchers` or `ledgers`, and both are built here, so a basis that stops on a
  // date has to hand both views the same books — otherwise the P&L respects the cut and the
  // receivables ageing quietly does not.
  const asOf = scenario.asOf;
  const inScope = asOf ? live.filter((voucher) => voucher.date <= asOf) : live;

  for (const voucher of inScope) {
    const way = scenarioInclusion(voucher, scenario);
    if (way === 'excluded') continue;
    if (way === 'memo') {
      memoDocs.push(voucher);
      memoValue = round2(memoValue + voucherValue(voucher));
      continue;
    }
    vouchers.push(scenarioCopy(voucher, way));
    if (way === 'optional') {
      added.optional.count += 1;
      added.optional.value = round2(added.optional.value + voucherValue(voucher));
    } else if (way === 'draft') {
      added.drafts.count += 1;
      added.drafts.value = round2(added.drafts.value + voucherValue(voucher));
    }
  }

  // Rebuilt the way the reducer rebuilds it on every write (reducer.ts materialises
  // `ledgers: datasetLedgersFor(dataset)`), from the scenario's own voucher list — which is why
  // no separate date filter is needed here.
  const ledgers: LedgerEntry[] = vouchers.flatMap((voucher) =>
    voucherToLedgerEntries(voucher, dataset.accounts),
  );

  const changed =
    added.optional.count > 0 || added.drafts.count > 0 || memoDocs.length > 0 || Boolean(asOf);

  return {
    scenario,
    dataset: { ...dataset, vouchers, ledgers },
    basis: scenarioBasis(scenario),
    added,
    memorandum: memoDocs.length ? { count: memoDocs.length, value: memoValue } : { ...EMPTY_COUNT },
    heldForApproval: held,
    changed,
  };
}

/**
 * How a scenario differs from the books, in the two numbers anybody actually argues about:
 * the trial-balance credit side (turnover) and the cash-and-bank balance. Used by the
 * scenario list so a saved basis states its own consequence instead of just a name.
 */
export function scenarioDelta(dataset: ErpDataset, scenario: ScenarioView): {
  turnover: number;
  cash: number;
  documents: number;
} {
  const reading = readScenario(dataset, scenario);
  const base = readScenario(dataset, null).dataset.ledgers;
  const alt = reading.dataset.ledgers;
  // Turnover is what the sales ledgers were credited with; cash is what the money ledgers
  // hold. Both are asset-side sign conventions the rest of the app already uses (accounts.ts
  // closes `cash` and `bank` on the debit side), so the delta reads the same way here.
  const turnover = (rows: LedgerEntry[]) =>
    round2(rows.filter((row) => row.group === 'sales').reduce((sum, row) => sum + row.credit - row.debit, 0));
  const cashOf = (rows: LedgerEntry[]) =>
    round2(
      rows
        .filter((row) => row.group === 'cash' || row.group === 'bank')
        .reduce((sum, row) => sum + row.debit - row.credit, 0),
    );
  return {
    turnover: round2(turnover(alt) - turnover(base)),
    cash: round2(cashOf(alt) - cashOf(base)),
    // One reading, counted once — this function is called per scenario on every render of the
    // scenario list, and `readScenario` rebuilds the ledger for the whole voucher set.
    documents:
      reading.added.optional.count + reading.added.drafts.count + reading.memorandum.count,
  };
}

/**
 * A scenario is only worth saving if it moves a number. This is the note the screen shows
 * when it does not, which is a real finding and not an error: the operator asked to include
 * drafts and the firm has none, so the basis is the books.
 */
export function scenarioIsRedundant(reading: ScenarioReading): boolean {
  return !reading.changed;
}
