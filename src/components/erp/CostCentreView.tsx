import { ArrowRightLeft, Check, Download, Gauge, Layers, Plus, Send, Split, Trash2, TriangleAlert, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { Tabs } from '@/components/ui/Tabs';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import { toCsv } from '@/lib/csv';
import { addDays, fyBounds } from '@/lib/date';
import { formatINR, round2, toNumber } from '@/lib/money';
import { uid } from '@/lib/id';
import { downloadText } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import {
  ALLOCATION_BASES,
  BUDGET_CONTROL_MODES,
  CENTRE_SEPARATOR,
  COST_CATEGORIES,
  allocateByCostCentre,
  budgetPeriods,
  budgetVsActual,
  centreDepth,
  centrePath,
  costCentreUtilisation,
  ledgerCostCentreFlags,
  marginalView,
  stepDownAllocate,
  type BudgetAlert,
  type CostCentreUsage,
} from '@/lib/cost';
import {
  budgetControl,
  budgetRequestErrors,
  isBindingBudget,
  pendingBudgetRequests,
  type BudgetRequestRow,
} from '@/lib/budgets';
import type { ISODate, TenantClient } from '@/types/admin';
import type { Budget, BudgetControl, CostCentre } from '@/types/erp';
import { useOperator } from './OperatorContext';

/**
 * Cost centres, budgets, allocation rules and marginal costing (blueprint §32,
 * parity P-035 / P-099 / P-100 / P-162, UI-604). A centre is an attribute of a
 * posting rather than a ledger, so every figure on this screen is read off
 * voucher lines and reconciles back to the ledger: `allocated + unallocated`
 * equals the posted expense movement by construction (§32.4 / TC-320).
 */

type TabId = 'utilisation' | 'budgets' | 'allocation' | 'marginal' | 'ledgers';

const TABS: { id: TabId; label: string }[] = [
  { id: 'utilisation', label: 'Utilisation' },
  { id: 'budgets', label: 'Budgets' },
  { id: 'allocation', label: 'Allocation' },
  { id: 'marginal', label: 'Marginal view' },
  { id: 'ledgers', label: 'Tracked ledgers' },
];

const RANGES = [
  { id: 'fy', label: 'This FY' },
  { id: 'quarter', label: 'Last 90 days' },
  { id: 'all', label: 'All periods' },
] as const;

type RangeId = (typeof RANGES)[number]['id'];

const ALERT_TONE: Record<BudgetAlert, string> = {
  ok: 'text-brand-green',
  watch: 'text-muted-foreground',
  warn: 'text-amber-700',
  over: 'text-brand-red font-semibold',
};

/**
 * P-185 — the state a budget row is in, in the words the operator needs. A requested budget is
 * not a budget the books obey yet, and a released one with a revision waiting keeps binding at the
 * old number; the screen has to say which of the two a figure is, or a manager reads a ceiling that
 * nobody has agreed to.
 */
function budgetState(budget: Budget): { label: string; className: string; means: string } {
  if (budget.proposed) {
    return {
      label: 'revision waiting',
      className: 'bg-sky-100 text-sky-900',
      means: `${formatINR(budget.proposed.limit)} was asked for by ${budget.proposed.requestedBy}; the ${formatINR(budget.limit)} limit above still binds until it is released`,
    };
  }
  if (budget.status === 'proposed') {
    return {
      label: 'awaiting release',
      className: 'bg-amber-100 text-amber-900',
      means: 'requested, not released — this ceiling controls nothing yet',
    };
  }
  if (budget.status === 'rejected') {
    return {
      label: 'refused',
      className: 'bg-red-100 text-red-900',
      means: 'the request was refused, so no limit was ever set',
    };
  }
  return {
    label: 'released',
    className: 'bg-emerald-100 text-emerald-900',
    means: 'live — this is the number the voucher screen tests against',
  };
}

function controlLabel(mode: BudgetControl): string {
  return BUDGET_CONTROL_MODES.find((entry) => entry.id === mode)?.label ?? mode;
}

const BUDGETS = [
  { id: 'fy', label: 'Financial year' },
  { id: 'month', label: 'This month' },
  { id: 'quarter3', label: 'This quarter' },
] as const;

interface CentreDraft {
  name: string;
  category: string;
  notes: string;
}

interface BudgetDraft {
  name: string;
  scopeKind: 'ledger' | 'group' | 'cost-centre';
  ledgerName: string;
  groupName: string;
  costCentreId: string;
  from: ISODate;
  to: ISODate;
  limit: string;
  alertPercent: string;
  control: string;
}

function blankCentre(): CentreDraft {
  return { name: '', category: '', notes: '' };
}

function blankBudget(from: ISODate, to: ISODate): BudgetDraft {
  return {
    name: '',
    scopeKind: 'ledger',
    ledgerName: '',
    groupName: '',
    costCentreId: '',
    from,
    to,
    limit: '',
    alertPercent: '80',
    control: 'warn',
  };
}

function utilisationCsvRows(rows: CostCentreUsage[]): (string | number)[][] {
  return [
    ['Cost centre', 'Level', 'Category', 'Direct', 'Subtree total', 'Share %', 'Lines', 'Budget', 'Utilisation %'],
    ...rows.map((row) => [
      row.name,
      row.depth,
      row.category || '—',
      row.direct,
      row.total,
      row.share,
      row.lines,
      row.budget,
      row.utilisationPercent ?? '—',
    ]),
  ];
}

export function CostCentreView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);
  const { can, operator } = useOperator();
  const actor = () => operator?.name || client.ownerName || 'Owner';

  const [tab, setTab] = useState<TabId>('utilisation');
  const [range, setRange] = useState<RangeId>('fy');
  const [showUnused, setShowUnused] = useState(true);
  const [centreDraft, setCentreDraft] = useState<CentreDraft | null>(null);
  const [budgetDraft, setBudgetDraft] = useState<BudgetDraft | null>(null);
  const [budgetPeriod, setBudgetPeriod] = useState<string>('');
  const [pool, setPool] = useState('100000');
  const [basis, setBasis] = useState<(typeof ALLOCATION_BASES)[number]['id']>('headcount');
  const [weights, setWeights] = useState<Record<string, string>>({});
  const [stepOrder, setStepOrder] = useState<string[]>([]);
  // P-185 — the release sits in front of whoever holds budget.approve, and a revision is typed
  // before it is sent, because a limit that moves without a question on file is not a control.
  const [releaseAsk, setReleaseAsk] = useState<BudgetRequestRow | null>(null);
  const [decision, setDecision] = useState<'approved' | 'rejected'>('approved');
  const [decisionNote, setDecisionNote] = useState('');
  const [revision, setRevision] = useState<{
    budget: Budget;
    limit: string;
    control: BudgetControl;
    note: string;
  } | null>(null);

  const bounds = fyBounds(today);
  const from: ISODate | undefined =
    range === 'fy' ? bounds.from : range === 'quarter' ? (addDays(today, -90) as ISODate) : undefined;

  const report = useMemo(
    () => costCentreUtilisation(dataset, today, { from, showUnused }),
    [dataset, today, from, showUnused],
  );
  const budgets = useMemo(() => {
    const periods = budgetPeriods(dataset);
    const picked = periods.find((period) => period.label === budgetPeriod) ?? periods[0];
    const windowFrom = picked?.from ?? bounds.from;
    const windowTo = picked?.to ?? bounds.to;
    return {
      periods,
      window: { from: windowFrom, to: windowTo },
      rows: budgetVsActual(dataset, windowFrom, windowTo),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataset, budgetPeriod, today]);

  const marginal = useMemo(() => marginalView(dataset, { from, to: today }), [dataset, from, today]);
  const flags = useMemo(() => ledgerCostCentreFlags(dataset), [dataset]);
  const trackedLedgers = flags.filter((flag) => flag.tracked || flag.budgeted);

  const centresByName = new Map(dataset.costCentres.map((centre) => [centre.name, centre]));
  const leafNames = dataset.costCentres
    .map((centre) => centre.name)
    .filter((name) => !dataset.costCentres.some((other) => other.name.startsWith(name + CENTRE_SEPARATOR)));
  const poolTargets = leafNames.map((name) => ({
    centreId: centresByName.get(name)?.id ?? name,
    name,
    weight: toNumber(weights[name], 1),
  }));
  const slices = allocateByCostCentre(toNumber(pool), poolTargets);
  const slicesTotal = round2(slices.reduce((sum, slice) => sum + slice.amount, 0));

  const serviceCentres = stepOrder.length ? stepOrder : leafNames.slice(0, 3);
  const pools: Record<string, number> = Object.fromEntries(
    serviceCentres.map((name) => [name, report.rows.find((row) => row.name === name)?.total ?? 0]),
  );
  const stepDown = stepDownAllocate(
    pools,
    serviceCentres,
    Object.fromEntries(
      serviceCentres.map((source) => [
        source,
        leafNames
          .filter((name) => name !== source)
          .map((name) => ({ name, weight: toNumber(weights[name], 1) })),
      ]),
    ),
  );

  function saveCentre() {
    if (!centreDraft) return;
    const name = centreDraft.name.trim().replace(/\s*\/\s*/g, CENTRE_SEPARATOR).trim();
    if (!name) {
      toast('Name the cost centre. Use " / " for a hierarchy.', 'error');
      return;
    }
    if (dataset.costCentres.some((centre) => centre.name.toLowerCase() === name.toLowerCase())) {
      toast(`${name} already exists.`, 'error');
      return;
    }
    const centre: CostCentre = {
      id: uid('cc'),
      name,
      category: centreDraft.category || undefined,
      notes: centreDraft.notes.trim() || undefined,
    };
    dispatch({ type: 'costcentre/create', clientId: client.id, centre });
    setCentreDraft(null);
    toast(`${name} added${centreDepth(name) ? ` under ${centrePath(name).slice(0, -1).join(CENTRE_SEPARATOR)}` : ''}.`, 'success');
  }

  function saveBudget(release: boolean) {
    if (!budgetDraft) return;
    const limit = round2(toNumber(budgetDraft.limit));
    const budget: Budget = {
      id: uid('bd'),
      name: budgetDraft.name.trim() || `${budgetDraft.ledgerName || budgetDraft.groupName || 'Centre'} ${budgetDraft.from.slice(0, 7)}`,
      from: budgetDraft.from,
      to: budgetDraft.to,
      ledgerName: budgetDraft.scopeKind === 'ledger' ? budgetDraft.ledgerName || undefined : undefined,
      groupName: budgetDraft.scopeKind === 'group' ? budgetDraft.groupName || undefined : undefined,
      costCentreId: budgetDraft.scopeKind === 'cost-centre' ? budgetDraft.costCentreId || undefined : undefined,
      limit,
      alertPercent: Math.min(100, Math.max(1, toNumber(budgetDraft.alertPercent, 80))),
      control: (budgetDraft.control as BudgetControl) ?? 'warn',
    };
    // One validator for both paths, so the row a manager releases is the row the store accepts.
    const problems = budgetRequestErrors(budget, { requireScope: true });
    if (problems.length) {
      toast(problems[0], 'error');
      return;
    }
    if (release) {
      dispatch({ type: 'budget/create', clientId: client.id, budget, actor: actor() });
      toast(
        `${budget.name} set at ${formatINR(limit)} for ${budget.from} → ${budget.to}, and it binds from the next entry.`,
        'success',
      );
    } else {
      dispatch({
        type: 'budget/request',
        clientId: client.id,
        budget,
        limit,
        control: budget.control,
        alertPercent: budget.alertPercent,
        actor: actor(),
      });
      toast(
        `${budget.name} for ${formatINR(limit)} is with whoever releases budgets. Until then the entry screen sees no limit on it.`,
        'success',
      );
    }
    setBudgetDraft(null);
  }

  const requests = useMemo(() => pendingBudgetRequests(dataset, today), [dataset, today]);

  function askRevision(budget: Budget) {
    if (!can('masters.manage')) {
      toast(`${operator?.name ?? 'This role'} cannot change company settings, so a limit cannot be re-opened.`, 'error');
      return;
    }
    if (budget.proposed) {
      toast(`${budget.name} already has ${formatINR(budget.proposed.limit)} waiting from ${budget.proposed.requestedBy}. One revision at a time, or the approver releases the wrong number.`, 'error');
      return;
    }
    setRevision({ budget, limit: String(budget.limit), control: budgetControl(budget), note: '' });
  }

  function sendRevision() {
    if (!revision) return;
    const limit = round2(toNumber(revision.limit));
    const problems = budgetRequestErrors(
      { ...revision.budget, limit, control: revision.control },
      { requireScope: false },
    );
    if (problems.length) {
      toast(problems[0], 'error');
      return;
    }
    dispatch({
      type: 'budget/request',
      clientId: client.id,
      budgetId: revision.budget.id,
      limit,
      control: revision.control,
      alertPercent: revision.budget.alertPercent,
      ...(revision.note.trim() ? { note: revision.note.trim() } : {}),
      actor: actor(),
    });
    toast(
      limit === revision.budget.limit
        ? `${revision.budget.name}: the control mode moves to ${controlLabel(revision.control)} once released. The ${formatINR(revision.budget.limit)} limit keeps binding until then.`
        : `${revision.budget.name} asked to move ${formatINR(revision.budget.limit)} → ${formatINR(limit)}. The old ceiling stays in force until someone releases it.`,
      'success',
    );
    setRevision(null);
  }

  function decideRequest() {
    if (!releaseAsk) return;
    dispatch({
      type: 'budget/decide',
      clientId: client.id,
      budgetId: releaseAsk.budget.id,
      decision,
      ...(decisionNote.trim() ? { note: decisionNote.trim() } : {}),
      actor: actor(),
    });
    toast(
      decision === 'approved'
        ? `${releaseAsk.budget.name} released at ${formatINR(releaseAsk.askLimit)}${
            releaseAsk.kind === 'revision' ? ` (was ${formatINR(releaseAsk.currentLimit)})` : ''
          }. The entry screen tests against it now.`
        : `${releaseAsk.budget.name} held${
            releaseAsk.kind === 'revision' ? ` at ${formatINR(releaseAsk.currentLimit)}` : ' at no limit'
          }. ${releaseAsk.requestedBy || 'The requester'} can see the note.`,
      'default',
    );
    setReleaseAsk(null);
    setDecisionNote('');
  }

  const expenseLedgers = dataset.accounts.filter(
    (account) => account.group === 'expense' || account.group === 'purchase',
  );

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            §32 Cost centres &amp; budgets · {client.businessName}
          </p>
          <h2 className="font-serif text-2xl leading-tight">Centre utilisation &amp; budget control</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            ariaLabel="Report period"
            value={range}
            onChange={(id) => setRange(id as RangeId)}
            items={RANGES.map((item) => ({ id: item.id, label: item.label }))}
          />
          <Button
            variant="ghost"
            onClick={() =>
              downloadText(`cost-centres-${today}.csv`, toCsv(utilisationCsvRows(report.rows)), 'text/csv')
            }
          >
            <Download className="mr-1 size-4" aria-hidden />
            Utilisation CSV
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              dispatch({
                type: 'features/set',
                clientId: client.id,
                patch: { costCentres: true, budgets: true },
              });
              toast('Cost centres and budgets switched on for this company.', 'success');
            }}
          >
            <Gauge className="mr-1 size-4" aria-hidden />
            F11 switches
          </Button>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Tagged spend" value={formatINR(report.allocated)} note={`${report.rows.length} centres shown`} />
        <KpiCard label="Unallocated spend" value={formatINR(report.unallocated)} note="Named bucket, §32.4" />
        <KpiCard label="Allocation coverage" value={`${report.coverage}%`} note="of posted expense movement" />
        <KpiCard
          label="Budgets over limit"
          value={String(budgets.rows.filter((row) => row.overBudget).length)}
          note={`${budgets.rows.length} budget lines in the window`}
        />
      </div>

      {!(dataset.features.costCentres && dataset.features.budgets) ? (
        <p className="flex flex-wrap items-center gap-2 rounded-sm border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <Layers className="size-4 shrink-0" aria-hidden />
          <span className="flex-1">
            {dataset.features.costCentres ? 'Budget controls' : 'Cost centres'} are off in F11, so
            entry will not warn or stop on a limit. The reports still read the postings that exist.
          </span>
          <Button
            variant="ghost"
            onClick={() => {
              dispatch({
                type: 'features/set',
                clientId: client.id,
                patch: { costCentres: true, budgets: true },
              });
              toast('Cost centres and budgets enabled.', 'success');
            }}
          >
            Enable both
          </Button>
        </p>
      ) : null}

      <Tabs items={TABS} value={tab} onChange={(id) => setTab(id as TabId)} ariaLabel="Cost centre views" />

      {tab === 'utilisation' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl
              ariaLabel="Show empty centres"
              value={showUnused ? 'all' : 'used'}
              onChange={(id) => setShowUnused(id === 'all')}
              items={[
                { id: 'used', label: 'With postings only', count: costCentreUtilisation(dataset, today, { from }).rows.length },
                { id: 'all', label: 'Include unused', count: dataset.costCentres.length },
              ]}
            />
            <Button
              onClick={() => {
                setCentreDraft(blankCentre());
              }}
            >
              <Plus className="mr-1 size-4" aria-hidden />
              Add centre
            </Button>
          </div>
          <Table minWidth={980}>
            <THead>
              <Tr>
                <Th>Cost centre</Th>
                <Th>Category</Th>
                <Th align="right">Direct</Th>
                <Th align="right">Subtree total</Th>
                <Th align="right">Share</Th>
                <Th align="right">Lines</Th>
                <Th align="right">Budget</Th>
                <Th align="right">Utilisation</Th>
                <Th align="right">Action</Th>
              </Tr>
            </THead>
            {report.rows.length === 0 ? (
              <Tr>
                <Td colSpan={9} className="text-muted-foreground">
                  No cost centres yet — create the first one. Voucher lines can then be tagged.
                </Td>
              </Tr>
            ) : null}
            {report.rows.map((row) => (
              <Tr key={row.id}>
                <Td>
                  <span style={{ paddingLeft: `${row.depth * 14}px` }} className="inline-block">
                    {row.depth > 0 ? <span className="mr-1 text-muted-foreground">└</span> : null}
                    {centrePath(row.name).slice(-1)[0] ?? row.name}
                  </span>
                  <p className="pl-[14px] text-[11px] text-muted-foreground">{row.name}</p>
                </Td>
                <Td className="text-xs">{row.category ?? '—'}</Td>
                <Td align="right" mono>
                  {formatINR(row.direct)}
                </Td>
                <Td align="right" mono className="font-semibold">
                  {formatINR(row.total)}
                </Td>
                <Td align="right" mono>
                  {row.share ? `${row.share}%` : '—'}
                </Td>
                <Td align="right" mono>
                  {row.lines}
                </Td>
                <Td align="right" mono>
                  {row.budget ? formatINR(row.budget) : '—'}
                </Td>
                <Td align="right" mono className={cn(row.utilisationPercent !== null && row.utilisationPercent > 100 && 'text-brand-red font-semibold')}>
                  {row.utilisationPercent === null ? '—' : `${row.utilisationPercent}%`}
                </Td>
                <Td align="right">
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Delete ${row.name}`}
                    onClick={() => {
                      const used = dataset.vouchers.filter(
                        (voucher) =>
                          !voucher.deleted &&
                          voucher.lines.some((line) => line.costCentreId === row.id),
                      ).length;
                      if (used > 0) {
                        toast(
                          `${row.name} carries ${used} voucher${used === 1 ? '' : 's'}; untag them before deleting the centre.`,
                          'error',
                        );
                        return;
                      }
                      if (!window.confirm(`Delete cost centre ${row.name}?`)) return;
                      dispatch({ type: 'costcentre/delete', clientId: client.id, costCentreId: row.id });
                      toast(`${row.name} removed.`, 'default');
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </Td>
              </Tr>
            ))}
          </Table>
          <p className="text-xs text-muted-foreground">
            {report.coverage}% of the {formatINR(report.postedSpend)} posted expense movement in the
            window carries a centre. The remaining {formatINR(report.unallocated)} sits in the
            unallocated bucket, so the two add back to the ledger.
          </p>
        </div>
      ) : null}

      {tab === 'budgets' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Select
              aria-label="Budget period"
              value={budgetPeriod || budgets.periods[0]?.label || ''}
              onChange={(event) => setBudgetPeriod(event.target.value)}
              className="h-10 w-64"
            >
              {budgets.periods.length === 0 ? <option value="">No budget periods yet</option> : null}
              {budgets.periods.map((period) => (
                <option key={period.label} value={period.label}>
                  {period.label}
                </option>
              ))}
            </Select>
            <div className="flex items-center gap-2">
              {BUDGETS.map((option) => (
                <Button
                  key={option.id}
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    const start =
                      option.id === 'fy'
                        ? bounds.from
                        : option.id === 'month'
                          ? (`${today.slice(0, 7)}-01` as ISODate)
                          : (addDays(today, -((Number(today.slice(5, 7)) - 1) % 3 * 30)) as ISODate);
                    setBudgetDraft(blankBudget(start, today));
                  }}
                >
                  <Plus className="mr-1 size-4" aria-hidden />
                  Budget · {option.label}
                </Button>
              ))}
            </div>
          </div>
          {requests.length ? (
            <div className="space-y-2 rounded-sm border border-sky-300 bg-sky-50/60 p-3">
              <p className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.16em] text-sky-900">
                <Send className="size-3.5" aria-hidden />
                {requests.length} budget request{requests.length === 1 ? '' : 's'} awaiting release
              </p>
              <Table minWidth={820}>
                <THead>
                  <Tr>
                    <Th>Budget</Th>
                    <Th>Asking</Th>
                    <Th align="right">Now</Th>
                    <Th align="right">Requested</Th>
                    <Th>Control asked for</Th>
                    <Th align="right">Waiting</Th>
                    <Th>Note</Th>
                    <Th align="right">Release</Th>
                  </Tr>
                </THead>
                {requests.map((ask) => (
                  <Tr key={ask.budget.id}>
                    <Td>
                      {ask.budget.name}
                      <span className="ml-1 font-mono text-[10px] uppercase text-muted-foreground">
                        {ask.kind}
                      </span>
                    </Td>
                    <Td className="text-xs">
                      {ask.requestedBy || 'unknown'}
                      {ask.requestedAt ? ` · ${ask.requestedAt.slice(0, 10)}` : ''}
                    </Td>
                    <Td align="right" mono>
                      {ask.kind === 'revision' ? formatINR(ask.currentLimit) : '—'}
                    </Td>
                    <Td align="right" mono className="font-medium">
                      {formatINR(ask.askLimit)}
                      {ask.delta ? (
                        <span
                          className={cn(
                            'ml-1 text-[10px]',
                            ask.delta > 0 ? 'text-brand-red' : 'text-brand-green',
                          )}
                        >
                          {ask.delta > 0 ? '+' : '−'}
                          {formatINR(Math.abs(ask.delta))}
                        </span>
                      ) : null}
                    </Td>
                    <Td className="text-xs">{controlLabel(ask.askControl)}</Td>
                    <Td align="right" mono className={cn(ask.requestedDays > 7 && 'text-amber-700')}>
                      {ask.requestedDays} d
                    </Td>
                    <Td className="text-xs text-muted-foreground">{ask.note || '—'}</Td>
                    <Td align="right">
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="link"
                          size="sm"
                          onClick={() => {
                            if (!can('budget.approve')) {
                              toast(
                                `${operator?.name ?? 'This role'} cannot release budgets, so ${ask.budget.name} keeps waiting.`,
                                'error',
                              );
                              return;
                            }
                            setReleaseAsk(ask);
                            setDecision('approved');
                            setDecisionNote('');
                          }}
                        >
                          <Check className="mr-1 size-3.5" aria-hidden />
                          Release
                        </Button>
                        <Button
                          variant="link"
                          size="sm"
                          onClick={() => {
                            if (!can('budget.approve')) {
                              toast(
                                `${operator?.name ?? 'This role'} cannot release budgets, so nobody can refuse on their behalf either.`,
                                'error',
                              );
                              return;
                            }
                            setReleaseAsk(ask);
                            setDecision('rejected');
                            setDecisionNote('');
                          }}
                        >
                          <X className="mr-1 size-3.5" aria-hidden />
                          Hold
                        </Button>
                      </div>
                    </Td>
                  </Tr>
                ))}
              </Table>
              <p className="text-[11px] text-sky-900">
                A requested budget binds nothing, and a revision does not move the live ceiling
                either — releasing it is what turns the control on for the next voucher.
              </p>
            </div>
          ) : null}
          <Table minWidth={1040}>
            <THead>
              <Tr>
                <Th>Budget</Th>
                <Th>State</Th>
                <Th>Scope</Th>
                <Th>Period</Th>
                <Th align="right">Limit</Th>
                <Th align="right">Actual</Th>
                <Th align="right">Variance</Th>
                <Th align="right">Consumed</Th>
                <Th>Alert · control</Th>
                <Th align="right">Action</Th>
              </Tr>
            </THead>
            {budgets.rows.length === 0 ? (
              <Tr>
                <Td colSpan={10} className="text-muted-foreground">
                  No budgets overlap this period. Budgets can sit on a ledger, a group, or a centre
                  and its subtree, and more than one period per ledger is allowed (§32.5 / P-035).
                </Td>
              </Tr>
            ) : null}
            {budgets.rows.map((row) => {
              const badge = budgetState(row.budget);
              return (
                <Tr key={row.budget.id}>
                  <Td>
                    {row.name}
                    {row.budget.previousLimit !== undefined ? (
                      <p className="font-mono text-[10px] text-muted-foreground">
                        was {formatINR(row.budget.previousLimit)}
                        {row.budget.decidedBy ? ` · released by ${row.budget.decidedBy}` : ''}
                      </p>
                    ) : null}
                  </Td>
                  <Td>
                    <span
                      className={cn(
                        'rounded-sm px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em]',
                        badge.className,
                      )}
                      title={badge.means}
                    >
                      {badge.label}
                    </span>
                    {!isBindingBudget(row.budget) ? (
                      <p className="mt-1 text-[10px] text-muted-foreground">not controlling spend</p>
                    ) : null}
                  </Td>
                  <Td className="text-xs">
                    {row.scope || '—'}
                    <span className="ml-1 text-[10px] uppercase text-muted-foreground">{row.scopeKind}</span>
                  </Td>
                  <Td mono className="text-xs">
                    {row.budget.from} → {row.budget.to}
                  </Td>
                  <Td align="right" mono>
                    {formatINR(row.limit)}
                  </Td>
                  <Td align="right" mono>
                    {formatINR(row.actual)}
                  </Td>
                  <Td align="right" mono>
                    {formatINR(row.variance)}
                  </Td>
                  <Td align="right" mono>
                    {row.consumedPercent === null ? '—' : `${row.consumedPercent}%`}
                  </Td>
                  <Td className={cn('text-xs capitalize', ALERT_TONE[row.alert])}>
                    {row.alert}
                    {row.budget.alertPercent ? ` · at ${row.budget.alertPercent}%` : ''}
                    <p className="text-[10px] normal-case text-muted-foreground">
                      {controlLabel(budgetControl(row.budget))}
                      {row.budget.proposed
                        ? ` · ${controlLabel(row.budget.proposed.control ?? budgetControl(row.budget))} asked for`
                        : ''}
                    </p>
                  </Td>
                  <Td align="right">
                    <div className="flex justify-end gap-1">
                      <Button
                        variant="link"
                        size="sm"
                        aria-label={`Ask to change ${row.name}`}
                        onClick={() => askRevision(row.budget)}
                      >
                        Revise
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Delete ${row.name}`}
                        onClick={() => {
                          if (!window.confirm(`Delete budget ${row.name}? The spend itself stays in the books.`)) return;
                          dispatch({
                            type: 'budget/delete',
                            clientId: client.id,
                            budgetId: row.budget.id,
                            actor: actor(),
                          });
                          toast(`${row.name} deleted.`, 'default');
                        }}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    </div>
                  </Td>
                </Tr>
              );
            })}
          </Table>
          <p className="text-xs text-muted-foreground">
            Control modes (§32.1), read by the voucher screen on save:{' '}
            {BUDGET_CONTROL_MODES.map((mode) => `${mode.label} — ${
              mode.id === 'none'
                ? 'the budget is a target only'
                : mode.id === 'warn'
                  ? 'the entry saves and the overrun stays on the change log'
                  : mode.id === 'approve'
                    ? 'the entry stops in the maker-checker queue until someone else releases it'
                    : 'the entry is refused outright'
            }`).join(' · ')}. A mode only bites once the budget is released (P-185).
          </p>
        </div>
      ) : null}

      {tab === 'allocation' ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-3">
            <h3 className="font-serif text-lg">Split a pool across centres</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Pool (₹)">
                <Input inputMode="decimal" value={pool} onChange={(event) => setPool(event.target.value)} />
              </Field>
              <Field label="Basis">
                <Select value={basis} onChange={(event) => setBasis(event.target.value as typeof basis)}>
                  {ALLOCATION_BASES.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <p className="text-xs text-muted-foreground">
              {ALLOCATION_BASES.find((option) => option.id === basis)?.note}. Weights are normalised,
              so the slices always add back to the pool to the paisa (SPEC-161).
            </p>
            <Table minWidth={420}>
              <THead>
                <Tr>
                  <Th>Target centre</Th>
                  <Th align="right">{basis === 'revenue' ? 'Revenue weight' : 'Weight'}</Th>
                  <Th align="right">Share</Th>
                  <Th align="right">Amount</Th>
                </Tr>
              </THead>
              {poolTargets.length === 0 ? (
                <Tr>
                  <Td colSpan={4} className="text-muted-foreground">
                    Add leaf cost centres first — allocation runs to the deepest level.
                  </Td>
                </Tr>
              ) : null}
              {poolTargets.map((target) => {
                const slice = slices.find((item) => item.centreId === target.centreId);
                return (
                  <Tr key={target.centreId}>
                    <Td>{target.name}</Td>
                    <Td align="right">
                      <Input
                        inputMode="decimal"
                        value={weights[target.name] ?? '1'}
                        onChange={(event) =>
                          setWeights((current) => ({ ...current, [target.name]: event.target.value }))
                        }
                        className="h-8 w-20 text-right"
                        aria-label={`Weight for ${target.name}`}
                      />
                    </Td>
                    <Td align="right" mono>
                      {slice ? `${slice.percent}%` : '—'}
                    </Td>
                    <Td align="right" mono className="font-semibold">
                      {slice ? formatINR(slice.amount) : '—'}
                    </Td>
                  </Tr>
                );
              })}
              <Tr className="bg-muted/40">
                <Td className="font-semibold">Total</Td>
                <Td />
                <Td />
                <Td align="right" mono className="font-semibold">
                  {formatINR(slicesTotal)}
                </Td>
              </Tr>
            </Table>
          </div>
          <div className="space-y-3">
            <h3 className="font-serif text-lg">Step-down of service centres</h3>
            <p className="text-xs text-muted-foreground">
              §32.2: service centres drain in order and each step removes the pool it distributed, so
              a centre never receives an allocation after it has been stepped out (TC-368).
            </p>
            <div className="flex flex-wrap gap-1">
              {leafNames.map((name) => {
                const position = serviceCentres.indexOf(name);
                return (
                  <button
                    key={name}
                    type="button"
                    onClick={() =>
                      setStepOrder(
                        position >= 0
                          ? serviceCentres.filter((entry) => entry !== name)
                          : [...serviceCentres, name],
                      )
                    }
                    className={cn(
                      'rounded-sm border px-2 py-1 text-[11px] transition-colors',
                      position >= 0
                        ? 'border-brand-green/60 bg-brand-green/10 text-foreground'
                        : 'border-border text-muted-foreground hover:bg-muted',
                    )}
                  >
                    {position >= 0 ? `${position + 1} · ` : ''}
                    {centrePath(name).slice(-1)[0] ?? name}
                  </button>
                );
              })}
              {stepOrder.length ? (
                <button
                  type="button"
                  onClick={() => setStepOrder([])}
                  className="rounded-sm border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted"
                >
                  reset
                </button>
              ) : null}
            </div>
            <Table minWidth={420}>
              <THead>
                <Tr>
                  <Th>Step</Th>
                  <Th>From</Th>
                  <Th align="right">Distributed</Th>
                  <Th>Sinks</Th>
                </Tr>
              </THead>
              {stepDown.steps.length === 0 ? (
                <Tr>
                  <Td colSpan={4} className="text-muted-foreground">
                    Nothing to step down — the first three centres hold no spend in this window.
                  </Td>
                </Tr>
              ) : null}
              {stepDown.steps.map((step) => (
                <Tr key={step.step}>
                  <Td mono>{step.step}</Td>
                  <Td>{step.from}</Td>
                  <Td align="right" mono>
                    {formatINR(step.distributed)}
                  </Td>
                  <Td className="text-xs">
                    {step.slices.map((slice) => `${slice.name} ${formatINR(slice.amount)}`).join(' · ')}
                  </Td>
                </Tr>
              ))}
            </Table>
            <p className="text-xs text-muted-foreground">
              Closing balances: {Object.entries(stepDown.balances).map(([name, value]) => `${name} ${formatINR(value)}`).join(' · ')}
            </p>
          </div>
        </div>
      ) : null}

      {tab === 'marginal' ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Table minWidth={420}>
            <THead>
              <Tr>
                <Th>Marginal costing (UI-604)</Th>
                <Th align="right">Amount</Th>
              </Tr>
            </THead>
            <Tr>
              <Td>Sales &amp; other income</Td>
              <Td align="right" mono>
                {formatINR(marginal.sales)}
              </Td>
            </Tr>
            <Tr>
              <Td>Less: Direct</Td>
              <Td align="right" mono>
                {formatINR(-marginal.direct)}
              </Td>
            </Tr>
            <Tr>
              <Td>Less: Variable</Td>
              <Td align="right" mono>
                {formatINR(-marginal.variable)}
              </Td>
            </Tr>
            <Tr className="bg-muted/40">
              <Td className="font-semibold">Contribution</Td>
              <Td align="right" mono className="font-semibold">
                {formatINR(marginal.contribution)}
              </Td>
            </Tr>
            <Tr>
              <Td>Less: Fixed, overhead &amp; semi-variable</Td>
              <Td align="right" mono>
                {formatINR(-marginal.fixed)}
              </Td>
            </Tr>
            <Tr className="bg-muted/40">
              <Td className="font-semibold">Operating result</Td>
              <Td align="right" mono className="font-semibold">
                {formatINR(marginal.operatingResult)}
              </Td>
            </Tr>
          </Table>
          <Table minWidth={380}>
            <THead>
              <Tr>
                <Th>Cost category pool</Th>
                <Th align="right">Amount</Th>
              </Tr>
            </THead>
            {COST_CATEGORIES.map((category) => (
              <Tr key={category}>
                <Td>{category}</Td>
                <Td align="right" mono>
                  {formatINR(marginal.byCategory[category] ?? 0)}
                </Td>
              </Tr>
            ))}
          </Table>
        </div>
      ) : null}

      {tab === 'ledgers' ? (
        <Table minWidth={720}>
          <THead>
            <Tr>
              <Th>Ledger</Th>
              <Th>Group</Th>
              <Th>Centre on postings</Th>
              <Th>Default centre</Th>
              <Th>Budgeted</Th>
            </Tr>
          </THead>
          {trackedLedgers.length === 0 ? (
            <Tr>
              <Td colSpan={5} className="text-muted-foreground">
                No ledger carries a cost centre yet, and no ledger is budgeted. Tag a line in the
                voucher screen or set a default centre on the ledger master (P-162).
              </Td>
            </Tr>
          ) : null}
          {trackedLedgers.map((flag) => (
            <Tr key={flag.ledgerName}>
              <Td>{flag.ledgerName}</Td>
              <Td className="text-xs text-muted-foreground">
                {dataset.accounts.find((account) => account.name === flag.ledgerName)?.group ?? '—'}
              </Td>
              <Td>{flag.tracked ? 'yes' : 'no'}</Td>
              <Td mono className="text-xs">
                {flag.defaultCentreId
                  ? dataset.costCentres.find((centre) => centre.id === flag.defaultCentreId)?.name ?? flag.defaultCentreId
                  : '—'}
              </Td>
              <Td>{flag.budgeted ? 'yes' : 'no'}</Td>
            </Tr>
          ))}
        </Table>
      ) : null}

      <Dialog
        open={Boolean(centreDraft)}
        onClose={() => setCentreDraft(null)}
        title="Add a cost centre"
        description={`Centres nest by name — "West / Mumbai / Andheri" sits two levels below West.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCentreDraft(null)}>
              Cancel
            </Button>
            <Button onClick={saveCentre}>Save centre</Button>
          </>
        }
      >
        {centreDraft ? (
          <div className="space-y-3">
            <Field label="Name" hint={centreDepth(centreDraft.name) ? `Depth ${centreDepth(centreDraft.name)} under ${centrePath(centreDraft.name).slice(0, -1).join(CENTRE_SEPARATOR)}` : 'Top level unless the name contains " / ".'}>
              <Input
                value={centreDraft.name}
                onChange={(event) => setCentreDraft({ ...centreDraft, name: event.target.value })}
                placeholder="West / Mumbai / Andheri"
                data-autofocus
              />
            </Field>
            <Field label="Category" hint="Drives the §32.3 marginal split; leave blank for unclassified.">
              <Select
                value={centreDraft.category}
                onChange={(event) => setCentreDraft({ ...centreDraft, category: event.target.value })}
              >
                <option value="">Unclassified</option>
                {COST_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Notes">
              <Input
                value={centreDraft.notes}
                onChange={(event) => setCentreDraft({ ...centreDraft, notes: event.target.value })}
                placeholder="Occupancy pool for the Mumbai office"
              />
            </Field>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(budgetDraft)}
        onClose={() => setBudgetDraft(null)}
        title="Set a budget"
        description="One ledger, a whole group, or a centre and its subtree. Several periods per ledger are allowed. A budget only controls spend once it is released (P-185): save it as released if you hold budget.approve, otherwise send the request and the limit binds nothing until someone releases it."
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setBudgetDraft(null)}>
              Cancel
            </Button>
            {can('budget.approve') ? (
              <Button variant="secondary" onClick={() => saveBudget(false)}>
                <Send className="mr-1 size-4" aria-hidden />
                Ask for release
              </Button>
            ) : null}
            <Button onClick={() => saveBudget(can('budget.approve'))}>
              {can('budget.approve') ? 'Save released budget' : 'Send the request'}
            </Button>
          </>
        }
      >
        {budgetDraft ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Budget name" className="sm:col-span-2">
              <Input
                value={budgetDraft.name}
                onChange={(event) => setBudgetDraft({ ...budgetDraft, name: event.target.value })}
                placeholder="Marketing spend — Q2"
                data-autofocus
              />
            </Field>
            <Field label="Scope">
              <Select
                value={budgetDraft.scopeKind}
                onChange={(event) =>
                  setBudgetDraft({ ...budgetDraft, scopeKind: event.target.value as BudgetDraft['scopeKind'] })
                }
              >
                <option value="ledger">Single ledger</option>
                <option value="group">Ledger group</option>
                <option value="cost-centre">Cost centre &amp; subtree</option>
              </Select>
            </Field>
            <Field label="Limit (₹)">
              <Input
                inputMode="decimal"
                value={budgetDraft.limit}
                onChange={(event) => setBudgetDraft({ ...budgetDraft, limit: event.target.value })}
                placeholder="250000"
              />
            </Field>
            {budgetDraft.scopeKind === 'ledger' ? (
              <Field label="Ledger" className="sm:col-span-2">
                <Select
                  value={budgetDraft.ledgerName}
                  onChange={(event) => setBudgetDraft({ ...budgetDraft, ledgerName: event.target.value })}
                >
                  <option value="">Choose a ledger</option>
                  {expenseLedgers.map((account) => (
                    <option key={account.id} value={account.name}>
                      {account.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
            {budgetDraft.scopeKind === 'group' ? (
              <Field label="Group" className="sm:col-span-2">
                <Select
                  value={budgetDraft.groupName}
                  onChange={(event) => setBudgetDraft({ ...budgetDraft, groupName: event.target.value })}
                >
                  <option value="">Choose a group</option>
                  {(['Indirect Expenses', 'Direct Expenses', 'Manufacturing Expenses', 'Power & Fuel', 'Boring Expenses'] as const).map(
                    (group) => (
                      <option key={group} value={group}>
                        {group}
                      </option>
                    ),
                  )}
                </Select>
              </Field>
            ) : null}
            {budgetDraft.scopeKind === 'cost-centre' ? (
              <Field label="Centre" className="sm:col-span-2">
                <Select
                  value={budgetDraft.costCentreId}
                  onChange={(event) => setBudgetDraft({ ...budgetDraft, costCentreId: event.target.value })}
                >
                  <option value="">Choose a centre</option>
                  {dataset.costCentres.map((centre) => (
                    <option key={centre.id} value={centre.id}>
                      {centre.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
            <Field label="Period from">
              <Input
                type="date"
                value={budgetDraft.from}
                onChange={(event) => setBudgetDraft({ ...budgetDraft, from: event.target.value as ISODate })}
              />
            </Field>
            <Field label="Period to">
              <Input
                type="date"
                value={budgetDraft.to}
                onChange={(event) => setBudgetDraft({ ...budgetDraft, to: event.target.value as ISODate })}
              />
            </Field>
            <Field label="Alert at (%)">
              <Input
                inputMode="numeric"
                value={budgetDraft.alertPercent}
                onChange={(event) => setBudgetDraft({ ...budgetDraft, alertPercent: event.target.value })}
              />
            </Field>
            <Field label="Control mode" hint="What the voucher screen does when an entry crosses this limit — stored on the budget, and it only bites once the budget is released.">
              <Select value={budgetDraft.control} onChange={(event) => setBudgetDraft({ ...budgetDraft, control: event.target.value })}>
                {BUDGET_CONTROL_MODES.map((mode) => (
                  <option key={mode.id} value={mode.id}>
                    {mode.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(releaseAsk)}
        onClose={() => setReleaseAsk(null)}
        title={releaseAsk ? `${decision === 'approved' ? 'Release' : 'Hold'} ${releaseAsk.budget.name}` : 'Budget request'}
        description={
          releaseAsk?.kind === 'revision'
            ? 'Releasing moves the live ceiling and keeps the number it replaced on the row, so a review of the quarter can see when it changed. Holding leaves the old limit binding.'
            : 'Releasing is what turns a budget into a control: until then the voucher screen sees no limit on this scope. Holding leaves the request refused on record and nothing binding.'
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setReleaseAsk(null)}>
              Go back
            </Button>
            <Button variant={decision === 'approved' ? 'primary' : 'destructive'} onClick={decideRequest}>
              {decision === 'approved' ? 'Release the budget' : 'Refuse the request'}
            </Button>
          </>
        }
      >
        {releaseAsk ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 font-mono text-sm tabular-nums">
              <span className="text-muted-foreground">
                {releaseAsk.kind === 'revision' ? formatINR(releaseAsk.currentLimit) : 'no limit'}
              </span>
              <ArrowRightLeft className="size-4 text-muted-foreground" aria-hidden />
              <span className="font-semibold">{formatINR(releaseAsk.askLimit)}</span>
              {releaseAsk.delta ? (
                <span className={releaseAsk.delta > 0 ? 'text-brand-red' : 'text-brand-green'}>
                  {releaseAsk.delta > 0 ? '+' : '−'}
                  {formatINR(Math.abs(releaseAsk.delta))}
                </span>
              ) : null}
            </div>
            <p className="text-sm text-muted-foreground">
              Asked by {releaseAsk.requestedBy || 'unknown'}{' '}
              {releaseAsk.requestedAt ? `on ${releaseAsk.requestedAt.slice(0, 10)} ` : ''}
              ({releaseAsk.requestedDays} day{releaseAsk.requestedDays === 1 ? '' : 's'} ago) at{' '}
              {controlLabel(releaseAsk.askControl)} · scope{' '}
              {releaseAsk.budget.ledgerName ?? releaseAsk.budget.groupName ?? releaseAsk.budget.costCentreId ?? 'unset'} ·{' '}
              {releaseAsk.budget.from} → {releaseAsk.budget.to}
            </p>
            {releaseAsk.requestedBy.trim().toLowerCase() === actor().trim().toLowerCase() ? (
              <p className="flex items-start gap-2 rounded-sm border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span>
                  You are releasing a budget you asked for yourself. That is allowed here because
                  whoever holds budget.approve decides, and in a one-person company that is the same
                  name twice — but the separation the control exists for is not being exercised, so
                  record why in the note.
                </span>
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                variant={decision === 'approved' ? 'primary' : 'ghost'}
                size="sm"
                onClick={() => setDecision('approved')}
              >
                Release
              </Button>
              <Button
                variant={decision === 'rejected' ? 'destructive' : 'ghost'}
                size="sm"
                onClick={() => setDecision('rejected')}
              >
                Refuse
              </Button>
            </div>
            <Field
              label="Note on the decision"
              hint="stored on the budget row and shown to whoever asked"
              className="w-full"
            >
              <Input
                value={decisionNote}
                onChange={(event) => setDecisionNote(event.target.value)}
                placeholder={decision === 'approved' ? 'Raised for the festive stock-up' : 'Hold until the Q2 numbers are in'}
              />
            </Field>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(revision)}
        onClose={() => setRevision(null)}
        title={revision ? `Ask to change ${revision.budget.name}` : 'Revise a budget'}
        description="The request goes to whoever releases budgets. Until it is released the number above keeps binding, which is the whole point of asking rather than editing."
        footer={
          <>
            <Button variant="ghost" onClick={() => setRevision(null)}>
              Cancel
            </Button>
            <Button onClick={sendRevision}>
              <Send className="mr-1 size-4" aria-hidden />
              Send the request
            </Button>
          </>
        }
      >
        {revision ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Current limit" className="w-full">
              <Input value={formatINR(revision.budget.limit)} readOnly className="font-mono text-xs" />
            </Field>
            <Field label="Limit being asked for (₹)" className="w-full">
              <Input
                inputMode="decimal"
                value={revision.limit}
                onChange={(event) => setRevision({ ...revision, limit: event.target.value })}
                className="font-mono text-xs"
                data-autofocus
              />
            </Field>
            <Field label="Control mode" hint="what the voucher screen should do on an overrun" className="w-full">
              <Select
                value={revision.control}
                onChange={(event) => setRevision({ ...revision, control: event.target.value as BudgetControl })}
              >
                {BUDGET_CONTROL_MODES.map((mode) => (
                  <option key={mode.id} value={mode.id}>
                    {mode.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Reason for the change" hint="the approver reads this line first" className="w-full">
              <Input
                value={revision.note}
                onChange={(event) => setRevision({ ...revision, note: event.target.value })}
                placeholder="Freight rates moved after the June revision"
              />
            </Field>
            {round2(toNumber(revision.limit)) === revision.budget.limit ? (
              <p className="text-xs text-muted-foreground sm:col-span-2">
                The number is unchanged, so this request only moves the control mode. Say so in the
                reason, or the approver will read it as a typo.
              </p>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <p className="flex items-center gap-2 text-[11px] text-muted-foreground">
        <Split className="size-3" aria-hidden />
        Allocation and step-down are calculators over the posted window; posting an allocation writes
        a journal from the voucher screen with the centre tagged on each line.
      </p>
    </section>
  );
}
