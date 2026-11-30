import type { ErpDataset, ReportKind, ReportView } from '@/types/erp';
import type { ISODate } from '@/types/admin';
import { fyBounds, monthBounds, startOfMonth } from './date';
import { scenarioBasis, findScenario } from './scenarios';

/**
 * P-106 — saved report views.
 *
 * "Saved views" in a accounting product is one of those phrases that a screen can fake:
 * a dropdown of names that re-applies a date range looks identical to the real thing in a
 * screenshot and does nothing an operator could not do in four clicks. So this file is
 * written against the definition the register uses, which is a saved view that has to hold
 * four things:
 *
 *   which statement, on what range, by what method, **on which basis**.
 *
 * The fourth is what makes the feature worth having and the reason it is shipped in the same
 * pass as P-101. A management P&L that includes the draft invoices and a statutory P&L that
 * excludes them are both correct and both get filed, quoted and argued from; a saved view that
 * remembers the period but not the basis re-creates the exact confusion that alternate groups
 * were invented to end. `viewSummary` therefore prints the basis in the label, and
 * `savedViewProblem` refuses to let a view whose scenario has been deleted open as though
 * nothing changed.
 *
 * `resolveRange` is deliberately a copy of the four lines already in `ReportsView.tsx`, not an
 * abstraction of them: a saved view must reopen to the *same* dates the operator saw when they
 * pressed save, and the only way to guarantee that across a future edit of either side is to
 * have exactly one implementation and make the screen use it.
 */

export const REPORT_LABELS: Record<ReportKind, string> = {
  pnl: 'Profit and loss',
  balance: 'Balance sheet',
  trial: 'Trial balance',
  cash: 'Cash flow',
  projection: 'Cash projection',
  register: 'Document register',
  ratios: 'Ratio sheet',
  gst: 'GST summary',
};

export const REPORT_TABS: { id: ReportKind; label: string }[] = (
  Object.keys(REPORT_LABELS) as ReportKind[]
).map((id) => ({ id, label: REPORT_LABELS[id] }));

export const PERIOD_LABELS: Record<ReportView['preset'], string> = {
  month: 'This month',
  last: 'Last month',
  fy: 'This FY',
  custom: 'Custom range',
};

export interface ResolvedRange {
  from: ISODate;
  to: ISODate;
  label: string;
}

/**
 * The one implementation. Mirrors the controls in `ReportsView.tsx` exactly: this month runs to
 * today rather than the end of the month, this FY runs from the 1st of April to today, and a
 * reversed custom pair is read low-to-high instead of throwing away the view.
 */
export function resolveRange(
  view: Pick<ReportView, 'preset' | 'from' | 'to'>,
  today: ISODate,
): ResolvedRange {
  if (view.preset === 'month') {
    return { from: startOfMonth(today), to: today, label: 'This month, to date' };
  }
  if (view.preset === 'last') {
    const bounds = monthBounds(today, -1);
    return { from: bounds.from, to: bounds.to, label: 'Last month, complete' };
  }
  if (view.preset === 'fy') {
    const bounds = fyBounds(today);
    return { from: bounds.from, to: bounds.to, label: 'Financial year to date' };
  }
  const from = view.from ?? today;
  const to = view.to ?? today;
  return {
    from: from <= to ? from : to,
    to: from <= to ? to : from,
    label: 'Saved custom range',
  };
}

export interface DraftViewInput {
  name: string;
  report: ReportKind;
  preset: ReportView['preset'];
  from?: ISODate;
  to?: ISODate;
  cashMethod?: 'indirect' | 'direct';
  registerType?: 'sales' | 'purchase';
  projectionMonths?: number;
  scenarioId?: string;
}

/**
 * What the reducer accepts. A view with no name or an unknown statement is not saved, and the
 * screen is told why in words an operator can act on; a custom range without both dates is
 * rejected rather than silently widened, because a saved view that quietly changes its own
 * period is worse than no saved view.
 */
export function buildView(
  input: DraftViewInput,
  operator: string,
  now: string,
  existing: ReportView[],
  /** Set when the operator is overwriting a view; the name clash is then allowed against itself. */
  replaceId?: string,
): { view?: ReportView; problem?: string } {
  const name = input.name.trim();
  if (name === '') return { problem: 'Give the view a name — that is the whole point of saving it.' };
  if (!REPORT_LABELS[input.report]) {
    return { problem: `${String(input.report)} is not a statement this application can run.` };
  }
  if (existing.some((row) => row.id !== replaceId && row.name.toLowerCase() === name.toLowerCase())) {
    return { problem: `A view called "${name}" already exists. Rename it or replace that one.` };
  }
  if (input.preset === 'custom' && (!input.from || !input.to)) {
    return { problem: 'A custom range needs both a from and a to date.' };
  }
  if (input.preset === 'custom' && input.from && input.to && input.from > input.to) {
    return { problem: 'The from date is after the to date.' };
  }
  const view: ReportView = {
    id: replaceId ?? `rv-${now.replace(/[:.]/g, '')}-${existing.length + 1}`,
    name,
    report: input.report,
    preset: input.preset,
    createdBy: replaceId ? existing.find((row) => row.id === replaceId)?.createdBy ?? operator : operator,
    createdAt: replaceId ? existing.find((row) => row.id === replaceId)?.createdAt ?? now : now,
  };
  if (input.preset === 'custom' && input.from && input.to) {
    view.from = input.from;
    view.to = input.to;
  }
  if (input.report === 'cash') view.cashMethod = input.cashMethod ?? 'indirect';
  if (input.report === 'register') view.registerType = input.registerType ?? 'sales';
  if (input.report === 'projection') view.projectionMonths = clampMonths(input.projectionMonths);
  if (input.scenarioId && input.scenarioId !== 'base') view.scenarioId = input.scenarioId;
  return { view };
}

export function clampMonths(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 6;
  return Math.min(Math.max(Math.round(value), 1), 24);
}

/**
 * The reason `normalizeDataset` keeps a view whose scenario is gone instead of dropping the
 * row: the view is somebody's work, and the honest response to a dangling reference is to
 * show the operator that the basis is missing, not to quietly redefine their saved reading.
 */
export function savedViewProblem(dataset: ErpDataset, view: ReportView): string | null {
  if (!view.scenarioId) return null;
  const scenario = findScenario(dataset, view.scenarioId);
  if (!scenario) {
    return `"${view.name}" was saved on the scenario "${view.scenarioId}", which has been deleted. It is open on the books as posted.`;
  }
  return null;
}

/** One line, used in the view list and in the header of the statement it drives. */
export function viewSummary(dataset: ErpDataset, view: ReportView, today: ISODate): string {
  const range = resolveRange(view, today);
  const parts = [REPORT_LABELS[view.report], `${PERIOD_LABELS[view.preset]} (${range.from} to ${range.to})`];
  if (view.report === 'cash') parts.push(view.cashMethod === 'direct' ? 'direct method' : 'indirect method');
  if (view.report === 'register') parts.push(view.registerType === 'purchase' ? 'purchases' : 'sales');
  if (view.report === 'projection') parts.push(`${view.projectionMonths ?? 6} months ahead`);
  const scenario = view.scenarioId ? findScenario(dataset, view.scenarioId) : null;
  parts.push(scenario ? scenarioBasis(scenario) : 'Books as posted');
  return parts.join(' · ');
}

/**
 * Which fields the screen has to set to *become* this view. Returned as a record rather than
 * applied inside the component so the reducer, the screen and the tests all agree about what a
 * saved view actually contains.
 */
export function viewControls(view: ReportView): {
  preset: ReportView['preset'];
  from?: ISODate;
  to?: ISODate;
  cashMethod?: 'indirect' | 'direct';
  registerType?: 'sales' | 'purchase';
  projectionMonths?: number;
  scenarioId?: string;
} {
  const controls: ReturnType<typeof viewControls> = { preset: view.preset };
  if (view.from && view.to) {
    controls.from = view.from;
    controls.to = view.to;
  }
  if (view.cashMethod) controls.cashMethod = view.cashMethod;
  if (view.registerType) controls.registerType = view.registerType;
  if (view.projectionMonths) controls.projectionMonths = view.projectionMonths;
  if (view.scenarioId) controls.scenarioId = view.scenarioId;
  return controls;
}
