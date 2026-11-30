import type { ISODate } from '@/types/admin';
import type { Budget, CostCentre, ErpDataset, Voucher, VoucherLine } from '@/types/erp';
import { LEDGER_GROUP_LABEL } from './constants';
import { round2 } from './money';
import { activeVouchers } from './dataset';
import { ledgerExtension, resolveGroupLedger } from './groups';

/**
 * Cost centres, budgets and allocation — blueprint §32 (lines 3048-3083).
 * A cost centre is an attribute of a posting, not a separate ledger (§32.1), so
 * every number here is derived from voucher lines and the `costCentreId` the
 * frozen schema already carries on `VoucherLine`. Ledger entries carry no centre,
 * which is why the utilisation report reads vouchers and reconciles back to the
 * posted lines rather than the other way round.
 */

/** §32.1 cost categories, verbatim. */
export const COST_CATEGORIES = [
  'Direct',
  'Indirect',
  'Fixed',
  'Variable',
  'Semi-variable',
  'Overhead',
] as const;

export type CostCategory = (typeof COST_CATEGORIES)[number];

/** §32.2 allocation bases, verbatim. */
export const ALLOCATION_BASES = [
  { id: 'headcount', label: 'Headcount', note: 'the classic rent / HR pool driver' },
  { id: 'area', label: 'Area', note: 'floor area for occupancy and utilities' },
  { id: 'machine-hours', label: 'Machine hours', note: 'manufacturing overheads' },
  { id: 'revenue', label: 'Revenue', note: 'spread on the turnover each centre produced' },
  {
    id: 'direct-cost-ratio',
    label: 'Direct-cost ratio',
    note: 'allocate in proportion to the direct cost already booked',
  },
] as const;

export type AllocationBasis = (typeof ALLOCATION_BASES)[number]['id'];

/** §32.2 allocation methods, verbatim. */
export const ALLOCATION_METHODS = [
  { id: 'direct', label: 'Direct on the voucher', note: 'the operator picks, or splits a line by ratio' },
  { id: 'rule', label: 'Rule-based (drawer)', note: 'a named rule with a source pool, a basis and a target set' },
  { id: 'recurring', label: 'Recurring', note: 'scheduled rule; idempotent per period' },
  { id: 'step-down', label: 'Step-down', note: 'service centres in an ordered sequence, each step removing its pool' },
] as const;

/** §32.1 budget control modes, verbatim. */
export const BUDGET_CONTROL_MODES = [
  { id: 'none', label: 'No control', tone: 'muted' },
  { id: 'warn', label: 'Warn', tone: 'warning' },
  { id: 'approve', label: 'Stop with approval', tone: 'primary' },
  { id: 'block', label: 'Hard block', tone: 'danger' },
] as const;

export type BudgetControlMode = (typeof BUDGET_CONTROL_MODES)[number]['id'];

/** The hierarchy separator: cost centres are named "Region / Branch / Unit". */
export const CENTRE_SEPARATOR = ' / ';

export function centrePath(name: string): string[] {
  return (name ?? '')
    .split(CENTRE_SEPARATOR)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function centreDepth(name: string): number {
  return Math.max(0, centrePath(name).length - 1);
}

export function centreParent(name: string): string {
  const parts = centrePath(name);
  return parts.length > 1 ? parts.slice(0, -1).join(CENTRE_SEPARATOR) : '';
}

/** Every centre below `root` in the name hierarchy, including itself. */
export function centreSubtree(names: string[], root: string): string[] {
  if (!root) return names.slice();
  const prefix = root + CENTRE_SEPARATOR;
  return names.filter((name) => name === root || name.startsWith(prefix));
}

export function centreCategory(centre: CostCentre): CostCategory | null {
  const needle = (centre.category ?? '').trim().toLowerCase();
  const match = COST_CATEGORIES.find((category) => category.toLowerCase() === needle);
  return match ?? null;
}

interface PostingScope {
  from?: ISODate;
  to?: ISODate;
}

function inScope(date: ISODate, scope: PostingScope): boolean {
  if (scope.from && date < scope.from) return false;
  if (scope.to && date > scope.to) return false;
  return true;
}

/** Posted vouchers only: drafts, unposted rows and tombstones never consume budget. */
export function postedVouchers(dataset: ErpDataset): Voucher[] {
  return activeVouchers(dataset).filter(
    (voucher) => voucher.status === undefined || voucher.status === 'posted',
  );
}

export interface AllocatedLine {
  voucherId: string;
  voucherNumber: string;
  date: ISODate;
  ledgerName: string;
  centreId: string;
  amount: number;
  category: CostCategory | null;
}

/** Every cost-centre tagged line in the period, resolved to a centre id. */
export function allocatedLines(dataset: ErpDataset, scope: PostingScope = {}): AllocatedLine[] {
  const centreIds = new Set(dataset.costCentres.map((centre) => centre.id));
  const nameToId = new Map(
    dataset.costCentres.map((centre) => [centre.name.trim().toLowerCase(), centre.id]),
  );
  const centreById = new Map(dataset.costCentres.map((centre) => [centre.id, centre]));
  const categoryOf = (id: string): CostCategory | null => {
    const centre = centreById.get(id);
    return centre ? centreCategory(centre) : null;
  };
  const rows: AllocatedLine[] = [];
  for (const voucher of postedVouchers(dataset)) {
    if (!inScope(voucher.date, scope)) continue;
    const collect = (line: VoucherLine) => {
      const raw = (line.costCentreId ?? '').trim();
      if (!raw) return;
      const id = centreIds.has(raw) ? raw : nameToId.get(raw.toLowerCase());
      if (!id) return;
      rows.push({
        voucherId: voucher.id,
        voucherNumber: voucher.number,
        date: voucher.date,
        ledgerName: line.ledgerName,
        centreId: id,
        amount: round2(Number(line.taxable) || 0),
        category: categoryOf(id),
      });
    };
    for (const line of voucher.lines) collect(line);
    for (const line of voucher.consumption ?? []) collect(line);
  }
  return rows;
}

export interface CostCentreUsage {
  id: string;
  name: string;
  path: string[];
  parent: string;
  depth: number;
  category: CostCategory | null;
  /** Postings tagged to this exact centre. */
  direct: number;
  /** This centre plus every centre beneath it in the hierarchy. */
  total: number;
  /** Share of all allocated spend, as a percentage. */
  share: number;
  lines: number;
  vouchers: string[];
  ledgers: Record<string, number>;
  byCategory: Partial<Record<CostCategory, number>>;
  budget: number;
  utilisationPercent: number | null;
  unused: boolean;
}

export interface CostCentreReport {
  rows: CostCentreUsage[];
  allocated: number;
  unallocated: number;
  postedSpend: number;
  coverage: number;
  from?: ISODate;
  to?: ISODate;
}

/**
 * Utilisation of every cost centre as at `asOf` (P-100, UI-604).
 *
 * `allocated` is the tagged spend, `unallocated` is the rest of the revenue
 * expenditure posted in the period — the "unallocated is a named bucket" test in
 * TC-320 — and `allocated + unallocated` therefore reconciles to the ledger.
 * §32.5: a centre with no posting in the period is hidden unless the caller asks
 * for it (`showUnused`), and `unused` stays on every row so the UI can say so.
 */
export function costCentreUtilisation(
  dataset: ErpDataset,
  asOf: ISODate,
  options: { from?: ISODate; showUnused?: boolean } = {},
): CostCentreReport {
  const scope = { from: options.from, to: asOf };
  const lines = allocatedLines(dataset, scope);
  const names = dataset.costCentres.map((centre) => centre.name);

  const directById = new Map<string, number>();
  const ledgersById = new Map<string, Record<string, number>>();
  const categoryById = new Map<string, Partial<Record<CostCategory, number>>>();
  const voucherById = new Map<string, Set<string>>();

  for (const line of lines) {
    directById.set(line.centreId, round2((directById.get(line.centreId) ?? 0) + line.amount));
    const ledgers = ledgersById.get(line.centreId) ?? {};
    ledgers[line.ledgerName] = round2((ledgers[line.ledgerName] ?? 0) + line.amount);
    ledgersById.set(line.centreId, ledgers);
    if (line.category) {
      const buckets = categoryById.get(line.centreId) ?? {};
      buckets[line.category] = round2((buckets[line.category] ?? 0) + line.amount);
      categoryById.set(line.centreId, buckets);
    }
    const vouchers = voucherById.get(line.centreId) ?? new Set<string>();
    vouchers.add(line.voucherId);
    voucherById.set(line.centreId, vouchers);
  }

  const allocated = round2(lines.reduce((sum, line) => sum + line.amount, 0));
  const unallocated = round2(unallocatedSpend(dataset, scope));
  const postedSpend = round2(allocated + unallocated);

  const rows = dataset.costCentres.map((centre) => {
    const subtree = centreSubtree(names, centre.name);
    const subtreeIds = new Set(
      dataset.costCentres.filter((entry) => subtree.includes(entry.name)).map((entry) => entry.id),
    );
    const total = round2(
      Array.from(subtreeIds).reduce((sum, id) => sum + (directById.get(id) ?? 0), 0),
    );
    const budget = round2(
      dataset.budgets
        .filter(
          (entry) =>
            entry.costCentreId === centre.id &&
            (!options.from || entry.to >= options.from) &&
            entry.from <= asOf,
        )
        .reduce((sum, entry) => sum + (Number(entry.limit) || 0), 0),
    );
    return {
      id: centre.id,
      name: centre.name,
      path: centrePath(centre.name),
      parent: centreParent(centre.name),
      depth: centreDepth(centre.name),
      category: centreCategory(centre),
      direct: directById.get(centre.id) ?? 0,
      total,
      share: allocated > 0 ? round2((total / allocated) * 100) : 0,
      lines: lines.filter((line) => line.centreId === centre.id).length,
      vouchers: Array.from(voucherById.get(centre.id) ?? []),
      ledgers: ledgersById.get(centre.id) ?? {},
      byCategory: categoryById.get(centre.id) ?? {},
      budget,
      utilisationPercent: budget > 0 ? round2((total / budget) * 100) : null,
      unused: total === 0,
    };
  });

  const ordered = rows.sort((left, right) => {
    if (left.depth !== right.depth) return left.depth - right.depth;
    return left.name.localeCompare(right.name);
  });

  return {
    rows: options.showUnused ? ordered : ordered.filter((row) => !row.unused),
    allocated,
    unallocated,
    postedSpend,
    coverage: postedSpend > 0 ? round2((allocated / postedSpend) * 100) : 0,
    from: options.from,
    to: asOf,
  };
}

/** Ledger name → flat group, from the masters first then from the postings. */
function ledgerGroupIndex(dataset: ErpDataset): (name: string) => string {
  const map = new Map<string, string>();
  for (const entry of dataset.ledgers) {
    const key = entry.ledgerName.trim().toLowerCase();
    if (!map.has(key)) map.set(key, entry.group);
  }
  for (const account of dataset.accounts) {
    map.set(account.name.trim().toLowerCase(), account.group);
  }
  return (name: string) => map.get(name.trim().toLowerCase()) ?? '';
}

/**
 * TC-320's named bucket: expense-side lines that carry no cost centre. Counting
 * them from the same voucher lines the report allocates from is what makes
 * `allocated + unallocated` equal the posted expense movement by construction.
 */
function unallocatedSpend(dataset: ErpDataset, scope: PostingScope): number {
  const groupOf = ledgerGroupIndex(dataset);
  let total = 0;
  for (const voucher of postedVouchers(dataset)) {
    if (!inScope(voucher.date, scope)) continue;
    for (const line of [...voucher.lines, ...(voucher.consumption ?? [])]) {
      if ((line.costCentreId ?? '').trim()) continue;
      const group = groupOf(line.ledgerName);
      if (group !== 'expense' && group !== 'purchase') continue;
      total += Number(line.taxable) || 0;
    }
  }
  return total;
}

export interface AllocationTarget {
  centreId?: string;
  name: string;
  /** Weight in whatever basis the rule uses; normalised inside the function. */
  weight?: number;
  /** Explicit percentage, when the rule is stated as ratios (60/40 split). */
  percent?: number;
}

export interface AllocationSlice {
  centreId: string;
  name: string;
  amount: number;
  percent: number;
}

/**
 * Split a pool across centres so the slices sum to the pool to the paisa
 * (SPEC-161). Weights are normalised when percentages are not given, and the
 * rounding residue is absorbed by the largest slice rather than dropped.
 */
export function allocateByCostCentre(
  amount: number,
  targets: AllocationTarget[],
  options: { residualTo?: 'largest' | 'first' } = {},
): AllocationSlice[] {
  const pool = round2(Number(amount) || 0);
  const clean = targets.filter((target) => target.name.trim() || target.centreId);
  if (clean.length === 0 || pool === 0) return [];
  const weightSum = clean.reduce((sum, target) => sum + Math.max(0, Number(target.weight) || 0), 0);
  const percentSum = clean.reduce((sum, target) => sum + Math.max(0, Number(target.percent) || 0), 0);

  const shares = clean.map((target) => {
    if (target.percent !== undefined && percentSum > 0) return Math.max(0, Number(target.percent) || 0) / percentSum;
    if (target.weight !== undefined && weightSum > 0) return Math.max(0, Number(target.weight) || 0) / weightSum;
    return 1 / clean.length;
  });

  const slices: AllocationSlice[] = clean.map((target, index) => ({
    centreId: target.centreId ?? target.name.trim(),
    name: target.name.trim() || target.centreId || '',
    amount: round2(pool * shares[index]),
    percent: round2(shares[index] * 100),
  }));

  const residual = round2(pool - slices.reduce((sum, slice) => sum + slice.amount, 0));
  if (Math.abs(residual) >= 0.01) {
    const anchor =
      options.residualTo === 'first'
        ? slices[0]
        : slices.reduce((best, slice) => (slice.amount > best.amount ? slice : best), slices[0]);
    anchor.amount = round2(anchor.amount + residual);
  }
  return slices;
}

export interface StepDownSlice {
  step: number;
  from: string;
  distributed: number;
  slices: AllocationSlice[];
}

export interface StepDownResult {
  steps: StepDownSlice[];
  /** What each centre is left holding once every step has run. */
  balances: Record<string, number>;
}

/**
 * Step-down allocation (§32.2): service centres are drained into the remaining
 * pools in the given order, and each step removes the pool it distributed, so a
 * centre never receives an allocation after it has been stepped out.
 */
export function stepDownAllocate(
  pools: Record<string, number>,
  order: string[],
  bases: Record<string, AllocationTarget[]>,
): StepDownResult {
  const balances = new Map(Object.entries(pools).map(([key, value]) => [key, round2(value)]));
  const queue = order.filter((name) => balances.has(name));
  const steps: StepDownSlice[] = [];

  queue.forEach((source, index) => {
    const pool = round2(balances.get(source) ?? 0);
    if (pool <= 0) return;
    const targets = (bases[source] ?? []).filter((target) => {
      const name = target.name.trim();
      if (!name || name === source) return false;
      const position = queue.indexOf(name);
      // Anything outside the step-down order is a production sink and stays a
      // target; a service centre already drained earlier in the order is dropped
      // (§32.2 / TC-368: "a step-down rule whose second step excludes the pool it
      // distributed").
      return position === -1 || position > index;
    });
    if (targets.length === 0) return;
    const slices = allocateByCostCentre(pool, targets);
    for (const slice of slices) {
      balances.set(slice.name, round2((balances.get(slice.name) ?? 0) + slice.amount));
    }
    balances.set(source, 0);
    steps.push({ step: index + 1, from: source, distributed: pool, slices });
  });

  return {
    steps,
    balances: Object.fromEntries(Array.from(balances.entries())),
  };
}

/** §32.1 per-ledger cost-category percentages, normalised to sum to 100%. */
export function ledgerCategoryShares(extras: {
  xCategoryShares?: { category: string; percent: number }[];
}) {
  const shares = extras.xCategoryShares ?? [];
  const total = shares.reduce((sum, entry) => sum + (Number(entry.percent) || 0), 0);
  return shares.map((entry) => ({
    category: entry.category,
    percent: total > 0 ? round2(((Number(entry.percent) || 0) / total) * 100) : 0,
  }));
}

/** §32.1 / UI-604 marginal view: Sales − Direct − Variable = Contribution, − Fixed = operating. */
export interface MarginalView {
  sales: number;
  /** The `Direct` cost-category pool. */
  direct: number;
  /** The `Variable` cost-category pool — §32.3 subtracts it after Direct. */
  variable: number;
  /** Direct + Variable: everything that disappears if the period does no volume. */
  marginalCost: number;
  contribution: number;
  /** Fixed + Overhead + Semi-variable pools. */
  fixed: number;
  operatingResult: number;
  byCategory: Partial<Record<CostCategory, number>>;
}

export function marginalView(dataset: ErpDataset, scope: PostingScope = {}): MarginalView {
  const byCategory: Partial<Record<CostCategory, number>> = {};
  for (const line of allocatedLines(dataset, scope)) {
    if (!line.category) continue;
    byCategory[line.category] = round2((byCategory[line.category] ?? 0) + line.amount);
  }
  const sales = round2(
    dataset.ledgers
      .filter((entry) => inScope(entry.date, scope))
      .filter((entry) => entry.group === 'sales' || entry.group === 'income')
      .reduce((sum, entry) => sum + entry.credit - entry.debit, 0),
  );
  const direct = byCategory.Direct ?? 0;
  const variable = byCategory.Variable ?? 0;
  const fixed =
    (byCategory.Fixed ?? 0) + (byCategory.Overhead ?? 0) + (byCategory['Semi-variable'] ?? 0);
  const marginalCost = round2(direct + variable);
  const contribution = round2(sales - direct - variable);
  return {
    sales,
    direct: round2(direct),
    variable: round2(variable),
    marginalCost,
    contribution,
    fixed: round2(fixed),
    operatingResult: round2(contribution - fixed),
    byCategory,
  };
}

export type BudgetAlert = 'ok' | 'watch' | 'warn' | 'over';

export interface BudgetRow {
  budget: Budget;
  name: string;
  scope: string;
  scopeKind: 'ledger' | 'group' | 'cost-centre';
  limit: number;
  actual: number;
  variance: number;
  variancePercent: number | null;
  consumedPercent: number | null;
  alert: BudgetAlert;
  overAlert: boolean;
  overBudget: boolean;
  entries: number;
}

function groupMatches(entryGroup: string, groupName: string): boolean {
  const resolved = resolveGroupLedger(groupName);
  if (resolved && resolved === entryGroup) return true;
  const label = LEDGER_GROUP_LABEL[entryGroup as keyof typeof LEDGER_GROUP_LABEL];
  return Boolean(label && label.toLowerCase() === groupName.trim().toLowerCase());
}

/** Budget period overlap test — multiple periods per ledger are allowed (P-035). */
function periodOverlaps(budget: Budget, from: ISODate, to: ISODate): boolean {
  return budget.from <= to && budget.to >= from;
}

/**
 * Budget versus actual with variance and alert thresholds (P-099, P-035).
 * Zero and negative budget limits never divide (TC-319): the percentage comes
 * back null and the alert is driven by actual spend alone.
 */
export function budgetVsActual(dataset: ErpDataset, from: ISODate, to: ISODate): BudgetRow[] {
  const centreLines = allocatedLines(dataset, { from, to });
  const rows = dataset.budgets
    .filter((budget) => periodOverlaps(budget, from, to))
    .map((budget) => {
      const limit = round2(Number(budget.limit) || 0);
      const alertPercent = Number(budget.alertPercent) || 80;
      let actual = 0;
      let entries = 0;
      let scope = '';
      let scopeKind: BudgetRow['scopeKind'] = 'ledger';

      if (budget.costCentreId) {
        scopeKind = 'cost-centre';
        const centre = dataset.costCentres.find((entry) => entry.id === budget.costCentreId);
        scope = centre?.name ?? budget.costCentreId;
        // A budget on a parent centre covers its whole subtree, which is exactly
        // the `total` the utilisation report rolls up, so the two agree.
        const subtree = centre ? centreSubtree(dataset.costCentres.map((entry) => entry.name), centre.name) : [];
        const subtreeIds = new Set(
          subtree.map((name) =>
            dataset.costCentres.find((entry) => entry.name === name)?.id ?? name,
          ),
        );
        subtreeIds.add(budget.costCentreId);
        const scoped = centreLines.filter((line) => subtreeIds.has(line.centreId));
        actual = scoped
          .filter((line) => (budget.ledgerName ? line.ledgerName === budget.ledgerName : true))
          .reduce((sum, line) => sum + line.amount, 0);
        entries = scoped.filter((line) => !budget.ledgerName || line.ledgerName === budget.ledgerName)
          .length;
      } else if (budget.ledgerName) {
        scopeKind = 'ledger';
        scope = budget.ledgerName;
        const matching = dataset.ledgers.filter(
          (entry) => entry.ledgerName === budget.ledgerName && inScope(entry.date, { from, to }),
        );
        entries = matching.length;
        actual = matching.reduce((sum, entry) => sum + entry.debit - entry.credit, 0);
      } else if (budget.groupName) {
        scopeKind = 'group';
        scope = budget.groupName;
        const matching = dataset.ledgers.filter(
          (entry) =>
            groupMatches(entry.group, budget.groupName ?? '') && inScope(entry.date, { from, to }),
        );
        entries = matching.length;
        actual = matching.reduce((sum, entry) => sum + entry.debit - entry.credit, 0);
      }

      actual = round2(actual);
      const variance = round2(limit - actual);
      const consumedPercent = limit > 0 ? round2((actual / limit) * 100) : null;
      const variancePercent = limit !== 0 ? round2((variance / Math.abs(limit)) * 100) : null;
      const overBudget = limit > 0 ? actual > limit : actual > 0;
      const overAlert = consumedPercent !== null ? consumedPercent >= alertPercent : actual > 0;
      const alert: BudgetAlert = overBudget
        ? 'over'
        : consumedPercent !== null && consumedPercent >= alertPercent
          ? 'warn'
          : consumedPercent !== null && consumedPercent >= Math.min(60, alertPercent)
            ? 'watch'
            : 'ok';

      return {
        budget,
        name: budget.name,
        scope,
        scopeKind,
        limit,
        actual,
        variance,
        variancePercent,
        consumedPercent,
        alert,
        overAlert,
        overBudget,
        entries,
      };
    });

  return rows.sort(
    (left, right) => (right.consumedPercent ?? -1) - (left.consumedPercent ?? -1),
  );
}

/** Period buckets that actually hold budgets, for the period selector (P-035). */
export function budgetPeriods(dataset: ErpDataset): { from: ISODate; to: ISODate; label: string }[] {
  const seen = new Map<string, { from: ISODate; to: ISODate; label: string }>();
  for (const budget of dataset.budgets) {
    const key = `${budget.from}|${budget.to}`;
    if (!seen.has(key)) {
      seen.set(key, {
        from: budget.from,
        to: budget.to,
        label:
          budget.from === budget.to
            ? budget.from
            : `${budget.from.slice(0, 7)} → ${budget.to.slice(0, 7)}`,
      });
    }
  }
  return Array.from(seen.values()).sort((left, right) => right.from.localeCompare(left.from));
}

/** Does this ledger feed a budgeted or centre-tracked posting (P-162)? */
export function ledgerCostCentreFlags(dataset: ErpDataset): {
  ledgerName: string;
  tracked: boolean;
  defaultCentreId: string;
  budgeted: boolean;
}[] {
  const centreNames = new Set(
    allocatedLines(dataset).map((line) => line.ledgerName.trim().toLowerCase()),
  );
  return dataset.accounts.map((account) => {
    const extension = ledgerExtension(account);
    return {
      ledgerName: account.name,
      tracked:
        extension.xCostCentreTracked === true ||
        centreNames.has(account.name.trim().toLowerCase()),
      defaultCentreId: extension.xDefaultCostCentreId ?? '',
      budgeted: dataset.budgets.some(
        (budget) =>
          budget.ledgerName?.trim().toLowerCase() === account.name.trim().toLowerCase() ||
          groupMatches(account.group, budget.groupName ?? ''),
      ),
    };
  });
}
