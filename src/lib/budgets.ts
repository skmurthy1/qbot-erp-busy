import type { ISODate } from '@/types/admin';
import type {
  Budget,
  BudgetControl,
  ErpDataset,
  Voucher,
} from '@/types/erp';
import { LEDGER_GROUP_LABEL } from './constants';
import { allocatedLines, budgetVsActual, centreSubtree } from './cost';
import { round2 } from './money';
import { resolveGroupLedger } from './groups';

/**
 * P-185 — the budget request-and-release flow, and the one place §32.1 control modes bite.
 *
 * A budget is two different things, and the app has been conflating them: a number a firm plans
 * against, and a limit somebody has actually agreed to hold spend to. The first is a request. It
 * binds nothing until a person with the right releases it, which is the only reason a budget
 * report is worth arguing about in a meeting. So `status` says whether the limit is agreed,
 * `proposed` holds a revision while it waits, and `control` says what an entry that crosses the
 * line does — warn, hold in the approval queue, or refuse the save outright.
 *
 * The gate is deliberately computed rather than stored. A voucher was posted against whatever
 * the books looked like that day, and re-deriving the figure when the report runs is what keeps
 * the entry screen and the utilisation table quoting the same number.
 */

/** `proposed` binds nothing; an old row with no status was already agreed, so it keeps binding. */
export function isBindingBudget(budget: Budget): boolean {
  return (budget.status ?? 'approved') === 'approved';
}

export function budgetControl(budget: Budget): BudgetControl {
  return budget.control ?? 'warn';
}

const STRICTNESS: Record<BudgetControl, number> = { none: 0, warn: 1, approve: 2, block: 3 };

export type BudgetVerdict = 'ok' | 'warn' | 'approval' | 'block';

export interface BudgetGateInput {
  /** The voucher date — a budget only covers the period it was drawn for. */
  date: ISODate;
  /** Rupees this entry adds to the spend, debit-positive. */
  amount: number;
  ledgerName?: string;
  /** The resolved group of that ledger, so a group budget can match without a lookup here. */
  groupName?: string;
  costCentreId?: string;
  /** On an alter: the entry's own postings must not be counted twice against itself. */
  excludeVoucherId?: string;
}

export interface BudgetBreach {
  budget: Budget;
  name: string;
  mode: BudgetControl;
  limit: number;
  actual: number;
  projected: number;
  overBy: number;
  consumedPercent: number | null;
}

export interface BudgetGateResult {
  verdict: BudgetVerdict;
  /** The strictest control among the budgets this entry crosses; `none` when nothing binds. */
  mode: BudgetControl;
  breaches: BudgetBreach[];
  /** The tightest binding budget covering the entry, crossed or not — what the meter shows. */
  nearest?: BudgetBreach;
  message: string;
}

function sameName(left: string | undefined, right: string | undefined): boolean {
  return (left ?? '').trim().toLowerCase() === (right ?? '').trim().toLowerCase();
}

function groupCovers(budgetGroup: string, entryGroup: string): boolean {
  const wanted = resolveGroupLedger(budgetGroup) ?? budgetGroup;
  if (sameName(wanted, entryGroup)) return true;
  const label = LEDGER_GROUP_LABEL[entryGroup as keyof typeof LEDGER_GROUP_LABEL];
  return Boolean(label && sameName(label, budgetGroup));
}

/** Whether this budget is even about this entry: scope first, then the date. */
function coversEntry(dataset: ErpDataset, budget: Budget, input: BudgetGateInput): boolean {
  if (input.date < budget.from || input.date > budget.to) return false;
  if (budget.costCentreId) {
    if (!input.costCentreId) return false;
    if (input.costCentreId === budget.costCentreId) return true;
    const centre = dataset.costCentres.find((row) => row.id === budget.costCentreId);
    if (!centre) return false;
    // A budget on "Region / West" is a ceiling on everything below it, which is exactly how the
    // utilisation report rolls a parent up; the two must agree or the gate contradicts the screen.
    const names = dataset.costCentres.map((row) => row.name);
    const subtree = centreSubtree(names, centre.name);
    const target = dataset.costCentres.find((row) => row.id === input.costCentreId);
    return Boolean(target && subtree.includes(target.name));
  }
  if (budget.ledgerName) return sameName(budget.ledgerName, input.ledgerName);
  if (budget.groupName) return Boolean(input.groupName && groupCovers(budget.groupName, input.groupName));
  return false;
}

/**
 * What the entry being altered has already contributed, so editing a bill does not count it
 * twice. The sum is taken the way `budgetVsActual` takes it — the ledger legs inside the budget's
 * own scope, and for a centre budget the allocated lines — because a back-out using different maths
 * from the report would either hide an overrun or invent one.
 */
function alreadyBooked(dataset: ErpDataset, budget: Budget, voucherId: string): number {
  const net = (rows: { debit: number; credit: number }[]) =>
    round2(rows.reduce((sum, row) => sum + row.debit - row.credit, 0));
  const entries = dataset.ledgers.filter((entry) => entry.voucherId === voucherId);

  if (budget.ledgerName) {
    return net(entries.filter((entry) => sameName(entry.ledgerName, budget.ledgerName)));
  }
  if (budget.groupName) {
    const group = budget.groupName;
    return net(entries.filter((entry) => groupCovers(group, entry.group)));
  }
  if (budget.costCentreId) {
    const centre = dataset.costCentres.find((row) => row.id === budget.costCentreId);
    const subtree = centre
      ? centreSubtree(dataset.costCentres.map((row) => row.name), centre.name)
      : [];
    const ids = new Set(
      subtree.map((name) => dataset.costCentres.find((row) => row.name === name)?.id ?? name),
    );
    ids.add(budget.costCentreId);
    const lines = allocatedLines(dataset, { from: dataset.period.from, to: dataset.period.to })
      .filter((line) => line.voucherId === voucherId && ids.has(line.centreId));
    return round2(lines.reduce((sum, line) => sum + line.amount, 0));
  }
  return 0;
}

function breachOf(
  budget: Budget,
  name: string,
  limit: number,
  actual: number,
  amount: number,
): BudgetBreach {
  const projected = round2(actual + amount);
  const overBy = round2(projected - limit);
  return {
    budget,
    name,
    mode: budgetControl(budget),
    limit,
    actual,
    projected,
    overBy,
    consumedPercent: limit > 0 ? round2((projected / limit) * 100) : null,
  };
}

/**
 * The gate every entry screen asks before it saves. Only released budgets are considered, the
 * entry's own postings are backed out on an alter, and the strictest control among the budgets it
 * crosses wins — a firm that sets one head to `block` does not want the warning from another.
 */
export function budgetGate(dataset: ErpDataset, input: BudgetGateInput): BudgetGateResult {
  const amount = round2(Number(input.amount) || 0);
  const rows = budgetVsActual(dataset, dataset.period.from, dataset.period.to);
  const binding: BudgetBreach[] = [];

  for (const row of rows) {
    if (!isBindingBudget(row.budget)) continue;
    if (!coversEntry(dataset, row.budget, input)) continue;
    const remove = input.excludeVoucherId
      ? alreadyBooked(dataset, row.budget, input.excludeVoucherId)
      : 0;
    const actual = round2(row.actual - remove);
    const breach = breachOf(row.budget, row.name, row.limit, actual, amount);
    // An entry that *reduces* spend cannot breach a limit, and a zero or negative limit never
    // divides: over-run is measured in rupees, exactly as the report shows it.
    if (amount > 0 && breach.overBy > 0 && breach.mode !== 'none') binding.push(breach);
    else binding.push({ ...breach, overBy: 0 });
  }

  const breaches = binding
    .filter((row) => row.overBy > 0)
    .sort(
      (left, right) =>
        STRICTNESS[right.mode] - STRICTNESS[left.mode] || right.overBy - left.overBy,
    );
  const nearest = binding
    .filter((row) => row.limit > 0)
    .sort((left, right) => (right.consumedPercent ?? 0) - (left.consumedPercent ?? 0))[0];

  if (!breaches.length) {
    return {
      verdict: 'ok',
      mode: nearest?.mode ?? 'none',
      breaches: [],
      nearest,
      message: nearest
        ? `${nearest.name}: ₹${nearest.projected.toFixed(0)} of a ₹${nearest.limit.toFixed(0)} budget (${nearest.consumedPercent ?? 0}% used).`
        : 'No released budget covers this entry.',
    };
  }

  const top = breaches[0];
  const money = `₹${top.projected.toFixed(0)} against the ₹${top.limit.toFixed(0)} on ${top.name} — ₹${top.overBy.toFixed(0)} over`;
  const verdict: BudgetVerdict = top.mode === 'block' ? 'block' : top.mode === 'approve' ? 'approval' : 'warn';
  const message =
    top.mode === 'block'
      ? `${money}. This budget is set to hard block, so the entry cannot be saved.`
      : top.mode === 'approve'
        ? `${money}. This budget stops with approval, so the entry goes to the maker-checker queue.`
        : `${money}. This budget warns only, so it saves and the overrun stays on record.`;

  return { verdict, mode: top.mode, breaches, nearest: nearest ?? top, message };
}

/** The sentence written into the approval request when a budgeted entry is held. */
export function budgetApprovalStamp(result: BudgetGateResult): string {
  const top = result.breaches[0];
  if (!top) return 'Over budget';
  return `Over budget: ${top.name} ₹${top.projected.toFixed(0)} of ₹${top.limit.toFixed(0)} (+₹${top.overBy.toFixed(0)})`;
}

/**
 * The gate read across a whole voucher. An entry spends against every ledger line it touches, so a
 * bill that puts ₹40,000 on Office rent and ₹5,000 on Repairs has to be tested against both
 * budgets, and the strictest answer is the one the save obeys. Only the taxable value counts: a
 * firm budgets expense heads, not the GST column, and including tax would make every standard-rate
 * entry look 18% more dangerous than the money actually committed.
 */
export function voucherBudgetGate(dataset: ErpDataset, voucher: Voucher): BudgetGateResult {
  const rank: Record<BudgetVerdict, number> = { ok: 0, warn: 1, approval: 2, block: 3 };
  let worst: BudgetGateResult = { verdict: 'ok', mode: 'none', breaches: [], message: '' };
  for (const line of voucher.lines ?? []) {
    const amount = round2(Number(line.taxable) || 0);
    if (amount <= 0) continue;
    const account = dataset.accounts.find((row) => sameName(row.name, line.ledgerName));
    const groupName = account?.group
      ? LEDGER_GROUP_LABEL[account.group] ?? account.group
      : undefined;
    const result = budgetGate(dataset, {
      date: voucher.date,
      amount,
      ledgerName: line.ledgerName,
      groupName,
      costCentreId: line.costCentreId,
      // The voucher's own postings are backed out, which is a no-op on a create and the whole
      // point on an alter.
      excludeVoucherId: voucher.id,
    });
    if (rank[result.verdict] > rank[worst.verdict]) worst = result;
  }
  return worst;
}

export interface BudgetRequestRow {
  budget: Budget;
  kind: 'new' | 'revision';
  requestedBy: string;
  requestedAt?: string;
  requestedDays: number;
  /** What is being asked for: the new limit, or the revision sitting in front of the approver. */
  askLimit: number;
  currentLimit: number;
  delta: number;
  askControl: BudgetControl;
  note?: string;
}

/**
 * The approver's queue: budgets still awaiting their first release, and live budgets carrying a
 * revision. Ordered by how long it has waited, because a request waiting three weeks is the
 * finding, not the count.
 */
export function pendingBudgetRequests(dataset: ErpDataset, today: ISODate): BudgetRequestRow[] {
  const rows: BudgetRequestRow[] = [];
  const dayMs = 86_400_000;
  for (const budget of dataset.budgets) {
    const revision = budget.proposed;
    if (revision) {
      rows.push({
        budget,
        kind: 'revision',
        requestedBy: revision.requestedBy,
        requestedAt: revision.requestedAt,
        requestedDays: daysBetween(revision.requestedAt?.slice(0, 10), today, dayMs),
        askLimit: Number(revision.limit) || 0,
        currentLimit: Number(budget.limit) || 0,
        delta: round2((Number(revision.limit) || 0) - (Number(budget.limit) || 0)),
        askControl: revision.control ?? budgetControl(budget),
        note: revision.note,
      });
    } else if (budget.status === 'proposed') {
      rows.push({
        budget,
        kind: 'new',
        requestedBy: budget.requestedBy ?? '',
        requestedAt: budget.requestedAt,
        requestedDays: daysBetween(budget.requestedAt?.slice(0, 10), today, dayMs),
        askLimit: Number(budget.limit) || 0,
        currentLimit: 0,
        delta: Number(budget.limit) || 0,
        askControl: budgetControl(budget),
        note: budget.decisionNote,
      });
    }
  }
  return rows.sort((left, right) => right.requestedDays - left.requestedDays);
}

function daysBetween(from: string | undefined, to: ISODate, dayMs: number): number {
  if (!from) return 0;
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / dayMs));
}

/** Why a request cannot be filed yet. Scope is exclusive: one ledger, one group, or one centre. */
export function budgetRequestErrors(
  budget: Partial<Budget>,
  options: { requireScope?: boolean } = {},
): string[] {
  const errors: string[] = [];
  if (!(budget.name ?? '').trim()) errors.push('Name the budget so the approver knows what is being asked for.');
  if (!(Number(budget.limit) > 0)) errors.push('A budget needs a positive limit — a zero ceiling blocks everything.');
  if (!budget.from || !budget.to) errors.push('Give the period the limit applies to.');
  else if (budget.to < budget.from) errors.push('The budget period ends before it starts.');
  const alert = Number(budget.alertPercent ?? 80);
  if (!Number.isFinite(alert) || alert <= 0 || alert > 100) {
    errors.push('The alert level is a percentage between 1 and 100.');
  }
  const scoped = [budget.ledgerName, budget.groupName, budget.costCentreId].filter(
    (value) => Boolean((value ?? '').toString().trim()),
  );
  // The store refuses a new budget that scopes nothing, so the validator has to say so too. A
  // caller checking only the number can switch the requirement off.
  if (options.requireScope !== false && scoped.length === 0) {
    errors.push('Say what the limit is on — a ledger, a group of accounts, or a cost centre.');
  }
  if (scoped.length > 1) {
    errors.push('A budget is drawn on one scope: a ledger, an account group, or a cost centre.');
  }
  return errors;
}

export interface DecisionActor {
  actor: string;
  at: string;
  note?: string;
}

/**
 * What the decision does to the row. Approving a revision moves the live limit and remembers the
 * one it replaced, so an audit of the quarter can show that the ceiling was raised in June rather
 * than pretending it was always that high. Rejecting a revision leaves the old limit binding —
 * the request disappears, the control does not — and rejecting a first-time budget leaves it
 * approved-by-nobody, so nothing it says binds spend.
 */
export function applyBudgetDecision(
  budget: Budget,
  decision: 'approved' | 'rejected',
  who: DecisionActor,
): Budget {
  const stamp = { decidedBy: who.actor, decidedAt: who.at, decisionNote: who.note };
  if (budget.proposed) {
    const patch = budget.proposed;
    if (decision === 'approved') {
      return {
        ...budget,
        status: 'approved',
        previousLimit: Number(budget.limit) || 0,
        limit: Number(patch.limit) || Number(budget.limit) || 0,
        control: patch.control ?? budget.control,
        alertPercent: Number(patch.alertPercent) || budget.alertPercent,
        proposed: undefined,
        ...stamp,
      };
    }
    // The old ceiling stays in force, and the row says so instead of relying on the default that
    // an absent status means agreed.
    return { ...budget, proposed: undefined, status: 'approved', ...stamp };
  }
  if (decision === 'approved') return { ...budget, status: 'approved', ...stamp };
  return { ...budget, status: 'rejected', ...stamp };
}

/**
 * Raising a revision. A live budget keeps binding at its old limit while the change waits, which
 * is the difference between a request and a decision: this writes the ask, and only
 * `applyBudgetDecision` moves the number. Whoever holds `budget.approve` decides — in a one-person
 * company that is the same name on both lines, and the budget screen says so on the release dialog
 * instead of pretending the separation was exercised.
 */
export function withBudgetProposal(
  budget: Budget,
  patch: { limit: number; control?: BudgetControl; alertPercent?: number; note?: string },
  who: { actor: string; at: string },
): Budget {
  return {
    ...budget,
    proposed: {
      limit: Number(patch.limit) || 0,
      control: patch.control,
      alertPercent: patch.alertPercent,
      note: patch.note,
      requestedBy: who.actor,
      requestedAt: who.at,
    },
  };
}
