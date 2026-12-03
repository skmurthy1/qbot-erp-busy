import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import type { CashPlan, ErpDataset } from '@/types/erp';
import { toCsv } from '@/lib/csv';
import { formatINR, formatINRDecimal } from '@/lib/money';
import {
  cashProjectCsv,
  projectCashFlow,
  projectionHeadline,
  SOURCE_RULES,
  type PlanSource,
} from '@/lib/cashProject';
import { mergeCashAssumptions } from '@/lib/scenarios';
import { downloadText, downloadWorkbook } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import { useOperator } from './OperatorContext';

/**
 * P-096 — the projection screen.
 *
 * The design rule for this whole application is that a computed figure shows its working, and a
 * forecast needs it more than anything else on the ledger: the owner is going to argue with the
 * number, so the screen has to make the argument cheap. Three things therefore sit on the page
 * rather than behind a tooltip — the source of every rupee with the policy behind it, the split
 * between what the books decided and what an assumption filled in, and the list of things the
 * projection deliberately refused to count.
 *
 * The plan book underneath is the part a firm builds up over a year: an EMI, the rent, a quarterly
 * tax instalment. Nothing is seeded into it, because a made-up liability in a cash forecast is the
 * fastest way to teach somebody not to read it.
 */

const HORIZONS: { id: string; label: string }[] = [
  { id: '3', label: '3 months' },
  { id: '6', label: '6 months' },
  { id: '12', label: '12 months' },
  { id: '18', label: '18 months' },
];

interface PlanDraft {
  id?: string;
  name: string;
  direction: 'in' | 'out';
  amount: string;
  cadence: CashPlan['cadence'];
  anchor: string;
  note: string;
}

const blankPlan = (today: ISODate): PlanDraft => ({
  name: '',
  direction: 'out',
  amount: '',
  cadence: 'monthly',
  anchor: today,
  note: '',
});

export function CashProjectionView({
  client,
  today,
  dataset,
  basis,
  months,
  onMonthsChange,
}: {
  client: TenantClient;
  today: ISODate;
  dataset: ErpDataset;
  basis: string;
  months: number;
  onMonthsChange: (months: number) => void;
}) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const { can, operator } = useOperator();
  const mayEdit = can('masters.manage');
  const live = datasetFor(state, client.id);
  const plans = live.cashPlans ?? [];

  const [showAll, setShowAll] = useState(false);
  const [draft, setDraft] = useState<PlanDraft | null>(null);
  const [errors, setErrors] = useState<string[]>([]);

  // The scenario's assumptions travel with the reading it was opened on, so a basis that says
  // "collect in 20 days" actually projects that rather than the default.
  const assumptions = mergeCashAssumptions(live.activeScenarioId ? findActive(live) : null);
  const projection = projectCashFlow(dataset, {
    today,
    months,
    assumptions,
    basis,
  });
  const rows = cashProjectCsv(projection);

  const totalValue = projection.coverage.measured + projection.coverage.assumed;
  const measuredShare = totalValue > 0 ? Math.round((projection.coverage.measured / totalValue) * 100) : 0;

  const downloadCsv = () => {
    downloadText(`nexora-cash-projection-${today}.csv`, toCsv(rows), 'text/csv');
    toast('Cash projection CSV downloaded', 'success');
  };

  const downloadExcel = () => {
    downloadWorkbook(
      `nexora-cash-projection-${today}.xlsx`,
      [{ name: 'Projection', headerRow: 5, rows, note: `${basis} · ${projectionHeadline(projection)}` }],
      { title: `${client.businessName} · cash projection`, subject: `${projection.from} to ${projection.to}`, creator: 'Nexora Books' },
    );
    toast('Cash projection workbook downloaded', 'success');
  };

  const savePlan = () => {
    if (!draft) return;
    const problems: string[] = [];
    if (draft.name.trim() === '') problems.push('Say what the money is for — a plan row has no voucher behind it.');
    const amount = Number(draft.amount);
    if (!Number.isFinite(amount) || amount <= 0) problems.push('The amount has to be a positive number.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.anchor)) problems.push('Pick the date the first payment falls on.');
    if (problems.length) {
      setErrors(problems);
      return;
    }
    dispatch({
      type: 'cashPlan/save',
      clientId: client.id,
      actor: operator?.name,
      plan: {
        id: draft.id,
        name: draft.name,
        direction: draft.direction,
        amount,
        cadence: draft.cadence,
        anchor: draft.anchor as ISODate,
        note: draft.note.trim() || undefined,
        active: true,
        source: 'typed by the operator',
      },
    });
    toast(`${draft.name.trim()} added to the projection`, 'success');
    setDraft(null);
    setErrors([]);
  };

  const pausePlan = (plan: CashPlan) => {
    dispatch({
      type: 'cashPlan/save',
      clientId: client.id,
      actor: operator?.name,
      plan: { ...plan, active: plan.active === false },
    });
    toast(`${plan.name} ${plan.active === false ? 'counted again' : 'paused'}`, 'default');
  };

  const deletePlan = (plan: CashPlan) => {
    if (
      !window.confirm(
        `Remove “${plan.name}” from the projection? Its saved assumptions are deleted; the books do not change.`,
      )
    ) {
      return;
    }
    dispatch({ type: 'cashPlan/delete', clientId: client.id, planId: plan.id, actor: operator?.name });
    toast(`${plan.name} removed from the projection`, 'default');
  };

  const movements = showAll ? projection.items : projection.items.slice(0, 25);
  const excluded = projection.excluded;
  const excludedRows: { label: string; count: number; value: number; why: string }[] = [
    { label: 'Written off', count: excluded.writtenOff.count, value: excluded.writtenOff.value, why: 'The firm has decided not to chase this money.' },
    { label: 'Frozen bills', count: excluded.frozen.count, value: excluded.frozen.value, why: 'Under a dispute; until it closes the date is not knowable.' },
    { label: 'Blocked instruments', count: excluded.blockedInstruments.count, value: excluded.blockedInstruments.value, why: 'Stopped, bounced or cancelled — the bank will not move this.' },
    { label: 'Advances and on-account money', count: excluded.advances.count, value: excluded.advances.value, why: 'Cash already received; it sits in the opening balance, not ahead of it.' },
    { label: 'Plan rows already past', count: excluded.stalePlanRows, value: 0, why: 'A schedule anchored before today has either paid or it has not.' },
    { label: 'Paused plans', count: excluded.pausedPlans, value: 0, why: 'Switched off by the operator.' },
    { label: 'Documents held for approval', count: excluded.heldForApproval, value: 0, why: 'No basis counts these, whatever its switches say.' },
  ].filter((row) => row.count > 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            Forward cash · {basis}
          </p>
          <p className="mt-0.5 font-serif text-lg">{projectionHeadline(projection)}</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <SegmentedControl
            ariaLabel="Projection horizon"
            value={String(months)}
            onChange={(value) => onMonthsChange(Number(value))}
            items={HORIZONS}
          />
          <Button variant="secondary" size="sm" onClick={downloadCsv}>
            CSV
          </Button>
          <Button variant="secondary" size="sm" onClick={downloadExcel}>
            Excel
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
        <KpiCard
          label="Cash & bank today"
          value={formatINR(projection.opening)}
          note={
            projection.unbankedAdjustment
              ? `${today} · the ledger says ${formatINR(projection.booksOpening)}; ${formatINR(
                  projection.unbankedAdjustment,
                )} of that is cheque money not yet banked`
              : `${today} · the same figure the balance sheet closes on`
          }
        />
        <KpiCard
          label="Expected in"
          value={formatINR(projection.totals.in)}
          note={`${projection.months} months · bills, cheques in hand, plans`}
        />
        <KpiCard
          label="Expected out"
          value={formatINR(projection.totals.out)}
          note="Salaries, GST, payments due, the plan book"
        />
        <KpiCard
          label="Tightest month"
          value={formatINR(projection.worst.closing)}
          note={projection.worst.label}
        />
      </div>

      <div className="rounded-sm border border-border bg-card px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            Where the numbers come from
          </span>
          <span className="text-sm">
            {measuredShare}% of the projected rupees are decided by the books,{' '}
            {100 - measuredShare}% rest on an assumption
          </span>
        </div>
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div className="h-full bg-primary" style={{ width: `${measuredShare}%` }} />
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          {projection.lag.receivable
            ? `Collection is measured: ${projection.lag.receivable.samples} settled bills give a median of ${projection.lag.receivable.median} days past the due date. `
            : `No settled bill history yet, so collection uses the basis assumption of ${assumptions.receivableLagDays} days past the due date. `}
          {projection.lag.payable
            ? `Payment is measured at ${projection.lag.payable.median} days on ${projection.lag.payable.samples} settled bills. `
            : `Payment uses the assumption of ${assumptions.payableLagDays} days past the due date. `}
          {assumptions.badDebtPercent > 0
            ? `Bad-debt cover of ${assumptions.badDebtPercent}% is taken off every inflow.`
            : 'No bad-debt cover is applied, so every open receivable is assumed to arrive in full.'}
        </p>
      </div>

      {projection.breach ? (
        <div className="rounded-sm border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          <p className="font-medium">
            Cash falls below the {formatINR(projection.minCashBalance)} minimum on {projection.breach.date} —
            {' '}{projection.breach.days} days away, short by {formatINR(projection.breach.shortfall)}.
          </p>
          <p className="mt-1 text-xs leading-relaxed">
            The rows from {projection.breach.date} onwards are the levers: a bill collected earlier, a
            payment moved, or a plan row that has not actually been committed to yet.
          </p>
        </div>
      ) : null}

      <section>
        <h3 className="mb-2 font-serif text-base">Month by month</h3>
        <Table minWidth={720}>
          <THead>
            <tr>
              <Th>Month</Th>
              <Th align="right">Opening</Th>
              <Th align="right">In</Th>
              <Th align="right">Out</Th>
              <Th align="right">Net</Th>
              <Th align="right">Closing</Th>
              <Th>Mostly</Th>
            </tr>
          </THead>
          <tbody>
            {projection.buckets.map((bucket) => (
              <Tr key={bucket.period}>
                <Td>{bucket.label}</Td>
                <Td align="right" mono>{formatINRDecimal(bucket.opening)}</Td>
                <Td align="right" mono className="text-emerald-700">{formatINRDecimal(bucket.in)}</Td>
                <Td align="right" mono className="text-destructive">{formatINRDecimal(bucket.out)}</Td>
                <Td align="right" mono>{formatINRDecimal(bucket.net)}</Td>
                <Td align="right" mono className={bucket.closing < assumptions.minCashBalance ? 'font-medium text-destructive' : ''}>
                  {formatINRDecimal(bucket.closing)}
                </Td>
                <Td>
                  <span className="text-[11px] text-muted-foreground">
                    {bucket.sources.slice(0, 2).map((cell) => cell.label).join(' · ') || 'nothing scheduled'}
                  </span>
                </Td>
              </Tr>
            ))}
            <Tr className="bg-muted/40 font-medium">
              <Td>Total</Td>
              <Td align="right" mono>{formatINRDecimal(projection.opening)}</Td>
              <Td align="right" mono>{formatINRDecimal(projection.totals.in)}</Td>
              <Td align="right" mono>{formatINRDecimal(projection.totals.out)}</Td>
              <Td align="right" mono>{formatINRDecimal(projection.totals.net)}</Td>
              <Td align="right" mono>{formatINRDecimal(projection.totals.closing)}</Td>
              <Td>{projection.items.length} movements</Td>
            </Tr>
          </tbody>
        </Table>
        <p className="mt-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
          Opening {formatINR(projection.opening)} + in {formatINR(projection.totals.in)} − out{' '}
          {formatINR(projection.totals.out)} = {formatINR(projection.totals.closing)}
        </p>
      </section>

      <section>
        <h3 className="mb-2 font-serif text-base">Sources and the rule behind each</h3>
        <Table minWidth={720}>
          <THead>
            <tr>
              <Th>Source</Th>
              <Th>The rule this application applied</Th>
              <Th align="right">In</Th>
              <Th align="right">Out</Th>
            </tr>
          </THead>
          <tbody>
            {(Object.keys(SOURCE_RULES) as PlanSource[]).map((source) => {
              const cell = projection.items
                .filter((item) => item.source === source)
                .reduce(
                  (sum, item) => ({
                    in: sum.in + (item.direction === 'in' ? item.amount : 0),
                    out: sum.out + (item.direction === 'out' ? item.amount : 0),
                  }),
                  { in: 0, out: 0 },
                );
              return (
                <Tr key={source} className={cell.in === 0 && cell.out === 0 ? 'text-muted-foreground' : ''}>
                  <Td>{SOURCE_RULES[source].label}</Td>
                  <Td>
                    <span className="text-[11px] leading-relaxed">{SOURCE_RULES[source].rule}</span>
                  </Td>
                  <Td align="right" mono>{cell.in ? formatINRDecimal(cell.in) : '—'}</Td>
                  <Td align="right" mono>{cell.out ? formatINRDecimal(cell.out) : '—'}</Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      </section>

      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-serif text-base">Every rupee, on a date</h3>
          {projection.items.length > 25 ? (
            <Button variant="ghost" size="sm" onClick={() => setShowAll((value) => !value)}>
              {showAll ? 'Show the first 25' : `Show all ${projection.items.length}`}
            </Button>
          ) : null}
        </div>
        {projection.items.length === 0 ? (
          <div className="rounded-sm border border-dashed border-border bg-card px-5 py-8 text-center">
            <p className="font-serif text-base">Nothing scheduled to move</p>
            <p className="mt-1 text-xs text-muted-foreground">
              No open bill falls due in the horizon, no cheque is post-dated, no plan row repeats.
              Add a plan below, or widen the horizon.
            </p>
          </div>
        ) : (
          <Table minWidth={860}>
            <THead>
              <tr>
                <Th>Date</Th>
                <Th>Party</Th>
                <Th>Particulars</Th>
                <Th>Source</Th>
                <Th align="right">In</Th>
                <Th align="right">Out</Th>
              </tr>
            </THead>
            <tbody>
              {movements.map((item) => (
                <Tr key={item.id}>
                  <Td mono>{item.date}</Td>
                  <Td>{item.party ?? '—'}</Td>
                  <Td>
                    <span className="block text-xs">{item.detail}</span>
                    <span className="text-[10px] leading-relaxed text-muted-foreground">{item.basis}</span>
                  </Td>
                  <Td>
                    <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                      {SOURCE_RULES[item.source].label}
                    </span>
                    <span className="ml-1 text-[10px] text-muted-foreground">
                      {item.confidence === 'measured' ? '· in the books' : '· assumed'}
                    </span>
                  </Td>
                  <Td align="right" mono className="text-emerald-700">
                    {item.direction === 'in' ? formatINRDecimal(item.amount) : ''}
                  </Td>
                  <Td align="right" mono className="text-destructive">
                    {item.direction === 'out' ? formatINRDecimal(item.amount) : ''}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>

      {excludedRows.length ? (
        <section className="rounded-sm border border-border bg-card px-4 py-3">
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            Not counted, and why
          </p>
          <ul className="mt-2 space-y-1 text-xs leading-relaxed">
            {excludedRows.map((row) => (
              <li key={row.label}>
                <span className="font-medium">{row.label}</span> — {row.count}
                {row.value ? ` worth ${formatINR(row.value)}` : ''}. {row.why}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-serif text-base">Plan book</h3>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Money the firm expects and the books have no voucher for: a loan EMI, rent, a tax
              instalment, a dividend. Nothing is invented here — an empty plan book is an honest
              answer, and the projection says so.
            </p>
          </div>
          {mayEdit && !draft ? (
            <Button variant="secondary" size="sm" onClick={() => { setDraft(blankPlan(today)); setErrors([]); }}>
              Add a movement
            </Button>
          ) : null}
        </div>

        {plans.length === 0 && !draft ? (
          <div className="rounded-sm border border-dashed border-border bg-card px-5 py-6 text-center">
            <p className="text-xs text-muted-foreground">
              No plan rows. Loan EMIs and rent are therefore missing from the projection above — if
              the firm has either, add it here or the forecast will be wrong in the dangerous direction.
            </p>
          </div>
        ) : null}

        {plans.length ? (
          <Table minWidth={760}>
            <THead>
              <tr>
                <Th>What</Th>
                <Th>Timing</Th>
                <Th>First date</Th>
                <Th align="right">Amount</Th>
                <Th>In horizon</Th>
                <Th>Status</Th>
                <Th align="right"> </Th>
              </tr>
            </THead>
            <tbody>
              {plans.map((plan) => {
                const hits = projection.items.filter((item) => item.source === 'plan' && item.id.startsWith(`cp-${plan.id}-`));
                return (
                  <Tr key={plan.id} className={plan.active === false ? 'text-muted-foreground' : ''}>
                    <Td>
                      <span className="block text-xs">{plan.name}</span>
                      {plan.note ? (
                        <span className="text-[10px] text-muted-foreground">{plan.note}</span>
                      ) : null}
                    </Td>
                    <Td mono>{plan.cadence}</Td>
                    <Td mono>{plan.anchor}</Td>
                    <Td align="right" mono>
                      {formatINRDecimal(plan.amount)}
                    </Td>
                    <Td align="right" mono>
                      {hits.length
                        ? `${hits.length} × ${plan.direction === 'in' ? 'in' : 'out'}`
                        : '—'}
                    </Td>
                    <Td>{plan.active === false ? 'Paused' : 'Active'}</Td>
                    <Td align="right">
                      {mayEdit ? (
                        <span className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => pausePlan(plan)}
                            className="font-mono text-[10px] uppercase tracking-[0.12em] underline-offset-2 hover:underline"
                          >
                            {plan.active === false ? 'count' : 'pause'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setDraft({
                              id: plan.id,
                              name: plan.name,
                              direction: plan.direction,
                              amount: String(plan.amount),
                              cadence: plan.cadence,
                              anchor: plan.anchor,
                              note: plan.note ?? '',
                            })}
                            className="font-mono text-[10px] uppercase tracking-[0.12em] underline-offset-2 hover:underline"
                          >
                            edit
                          </button>
                          <button
                            type="button"
                            onClick={() => deletePlan(plan)}
                            className="font-mono text-[10px] uppercase tracking-[0.12em] text-destructive underline-offset-2 hover:underline"
                          >
                            delete
                          </button>
                        </span>
                      ) : null}
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        ) : null}

        {draft ? (
          <div className="mt-3 space-y-3 rounded-sm border border-border bg-muted/20 p-3">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="What is it" htmlFor="plan-name">
                <Input
                  id="plan-name"
                  value={draft.name}
                  placeholder="Loan EMI — HDFC"
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </Field>
              <Field label="Direction" htmlFor="plan-direction">
                <Select
                  id="plan-direction"
                  value={draft.direction}
                  onChange={(event) => setDraft({ ...draft, direction: event.target.value as 'in' | 'out' })}
                >
                  <option value="out">Payment out</option>
                  <option value="in">Receipt in</option>
                </Select>
              </Field>
              <Field label="Amount" htmlFor="plan-amount">
                <Input
                  id="plan-amount"
                  type="number"
                  min={0}
                  value={draft.amount}
                  placeholder="41250"
                  onChange={(event) => setDraft({ ...draft, amount: event.target.value })}
                />
              </Field>
              <Field label="How often" htmlFor="plan-cadence">
                <Select
                  id="plan-cadence"
                  value={draft.cadence}
                  onChange={(event) => setDraft({ ...draft, cadence: event.target.value as CashPlan['cadence'] })}
                >
                  <option value="monthly">Every month</option>
                  <option value="quarterly">Every quarter</option>
                  <option value="once">Once only</option>
                </Select>
              </Field>
              <Field label="First date" htmlFor="plan-anchor">
                <Input
                  id="plan-anchor"
                  type="date"
                  value={draft.anchor}
                  onChange={(event) => setDraft({ ...draft, anchor: event.target.value })}
                />
              </Field>
              <Field label="Note (optional)" htmlFor="plan-note">
                <Input
                  id="plan-note"
                  value={draft.note}
                  placeholder="Debited on the 5th, step-up in April"
                  onChange={(event) => setDraft({ ...draft, note: event.target.value })}
                />
              </Field>
            </div>
            {errors.length ? (
              <ul className="space-y-1 rounded-sm border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
                {errors.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={savePlan}>
                {draft.id ? 'Save the plan row' : 'Add to the projection'}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => { setDraft(null); setErrors([]); }}>
                Cancel
              </Button>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}

/** The scenario the shell is open on, resolved against the stored dataset. */
function findActive(live: ErpDataset) {
  return (live.scenarios ?? []).find((row) => row.id === live.activeScenarioId) ?? null;
}
