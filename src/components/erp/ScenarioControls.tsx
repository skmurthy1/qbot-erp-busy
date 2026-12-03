import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import type { ScenarioView } from '@/types/erp';
import { formatINR } from '@/lib/money';
import { findScenario, scenarioDelta, scenarioBasis } from '@/lib/scenarios';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import { useOperator } from './OperatorContext';

/**
 * P-101 — the basis picker.
 *
 * Everything on this screen exists to answer one question an operator asks before they read a
 * figure: *which books is this?* The chips are the answer, the editor states the switches in
 * full sentences rather than checkboxes with names, and each saved basis shows the difference it
 * makes to turnover and cash so "Management reading" is never a mystery label.
 */

interface Draft {
  id?: string;
  name: string;
  note: string;
  includeOptional: boolean;
  includeDrafts: boolean;
  includeMemorandum: boolean;
  asOf: string;
  receivableLagDays: string;
  payableLagDays: string;
  badDebtPercent: string;
  minCashBalance: string;
  includeUnbilledOrders: boolean;
}

function draftOf(scenario: ScenarioView | null): Draft {
  return {
    id: scenario?.id,
    name: scenario?.name ?? '',
    note: scenario?.note ?? '',
    includeOptional: scenario?.includeOptional === true,
    includeDrafts: scenario?.includeDrafts === true,
    includeMemorandum: scenario?.includeMemorandum === true,
    asOf: scenario?.asOf ?? '',
    receivableLagDays: String(scenario?.cash?.receivableLagDays ?? 7),
    payableLagDays: String(scenario?.cash?.payableLagDays ?? 2),
    badDebtPercent: String(scenario?.cash?.badDebtPercent ?? 0),
    minCashBalance: String(scenario?.cash?.minCashBalance ?? 0),
    includeUnbilledOrders: scenario?.cash?.includeUnbilledOrders === true,
  };
}

const SWITCHES: { key: keyof Draft; label: string; description: string }[] = [
  {
    key: 'includeDrafts',
    label: 'Count the draft vouchers as if they were posted',
    description:
      'Sales and purchase drafts enter the statements and the bill-wise ledgers. Vouchers waiting in an approval queue never do, whatever this switch says.',
  },
  {
    key: 'includeOptional',
    label: 'Count the optional records as if they were in the books',
    description:
      'P-061 keeps an optional voucher out of every statement. This basis asks what the year looks like with it included, and leaves the day book alone.',
  },
  {
    key: 'includeMemorandum',
    label: 'Show the value of memorandum documents',
    description:
      'Quotations, orders, delivery challans and memos have no debit and credit. Their value is reported underneath the statements, never inside them.',
  },
  {
    key: 'includeUnbilledOrders',
    label: 'Project money against orders nobody has billed yet',
    description:
      'For the cash projection only. An order is a wish rather than a receivable, which is why this is off by default and says so on every row it produces.',
  },
];

export function ScenarioControls({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  // A basis changes what a number means, so it is a master-data act, not a viewing act. The
  // reducer accepts what it is told; the gate has to live here.
  const { can, operator } = useOperator();
  const mayEdit = can('masters.manage');
  const live = datasetFor(state, client.id);
  const scenarios = live.scenarios ?? [];
  const active = findScenario(live, live.activeScenarioId);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<string[]>([]);

  // A chip has to be able to say what its basis is worth, and the only honest way is to run the
  // reading and diff it. `datasetFor` normalises on every call, so a memo here would be theatre —
  // the same trade-off the statements above it already make. A firm with more than a handful of
  // bases is a firm that has stopped reading them, so the work is capped instead.
  const deltas = new Map<string, { turnover: number; cash: number; documents: number }>();
  for (const row of scenarios.slice(0, 8)) {
    deltas.set(row.id, scenarioDelta(live, row));
  }

  const select = (id: string) => {
    dispatch({ type: 'scenario/select', clientId: client.id, scenarioId: id, actor: operator?.name });
  };

  const openEditor = (scenario: ScenarioView | null) => {
    setDraft(draftOf(scenario));
    setErrors([]);
  };

  const save = () => {
    if (!draft) return;
    const problems: string[] = [];
    if (draft.name.trim() === '') problems.push('A basis needs a name — a report header has to say which books it read.');
    const lagIn = Number(draft.receivableLagDays);
    const lagOut = Number(draft.payableLagDays);
    const bad = Number(draft.badDebtPercent);
    if (!Number.isFinite(lagIn) || lagIn < 0 || lagIn > 365) problems.push('The collection lag has to be between 0 and 365 days.');
    if (!Number.isFinite(lagOut) || lagOut < 0 || lagOut > 365) problems.push('The payment lag has to be between 0 and 365 days.');
    if (!Number.isFinite(bad) || bad < 0 || bad > 100) problems.push('Bad-debt cover is a percentage between 0 and 100.');
    if (draft.asOf && !/^\d{4}-\d{2}-\d{2}$/.test(draft.asOf)) problems.push('The cut-off date has to be a calendar date.');
    if (draft.asOf && draft.asOf > today) problems.push('A basis cannot cut off in the future — that is what the projection is for.');
    const untouched =
      !draft.includeDrafts && !draft.includeOptional && !draft.includeMemorandum && !draft.asOf;
    if (problems.length === 0 && untouched && !draft.id) {
      problems.push('Nothing is switched on, so this basis would read exactly the same books. Pick a switch, or use Books as posted.');
    }
    if (problems.length) {
      setErrors(problems);
      return;
    }
    // The id is minted here rather than in the store so the new basis can be switched on the
    // moment it is saved: an operator who has just described a reading wants to see it, not to
    // hunt for its chip.
    const id = draft.id ?? `sc-${Date.now().toString(36)}`;
    dispatch({
      type: 'scenario/save',
      clientId: client.id,
      actor: operator?.name,
      scenario: {
        id,
        name: draft.name,
        note: draft.note.trim() || undefined,
        includeOptional: draft.includeOptional,
        includeDrafts: draft.includeDrafts,
        includeMemorandum: draft.includeMemorandum,
        asOf: (draft.asOf || undefined) as ISODate | undefined,
        cash: {
          receivableLagDays: lagIn,
          payableLagDays: lagOut,
          badDebtPercent: bad,
          minCashBalance: Number(draft.minCashBalance) || 0,
          includeUnbilledOrders: draft.includeUnbilledOrders,
        },
      },
    });
    select(id);
    toast(`Basis "${draft.name.trim()}" saved and now driving the statements`, 'success');
    setDraft(null);
  };

  const remove = (scenario: ScenarioView) => {
    if (
      !window.confirm(
        `Delete the “${scenario.name}” basis? Saved views that use it fall back to the books as posted.`,
      )
    ) {
      return;
    }
    dispatch({ type: 'scenario/delete', clientId: client.id, scenarioId: scenario.id, actor: operator?.name });
    const orphans = (live.reportViews ?? []).filter((row) => row.scenarioId === scenario.id).length;
    toast(
      orphans
        ? `Basis deleted · ${orphans} saved view${orphans === 1 ? '' : 's'} now read the books as posted`
        : 'Basis deleted',
      'default',
    );
    if (draft?.id === scenario.id) setDraft(null);
  };

  return (
    <div className="space-y-3 rounded-sm border border-border bg-card px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-1 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
          Basis
        </p>
        <Button
          variant={active ? 'ghost' : 'primary'}
          size="sm"
          onClick={() => select('base')}
          title="Posted vouchers only — the reading a return is filed from"
        >
          Books as posted
        </Button>
        {scenarios.map((row) => {
          const delta = deltas.get(row.id);
          return (
            <span key={row.id} className="flex items-center gap-1">
              <Button
                variant={active?.id === row.id ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => select(row.id)}
                title={`${scenarioBasis(row)}${delta ? ` · turnover ${delta.turnover >= 0 ? '+' : ''}${formatINR(delta.turnover)} · cash ${delta.cash >= 0 ? '+' : ''}${formatINR(delta.cash)} · ${delta.documents} document${delta.documents === 1 ? '' : 's'} considered` : ''}`}
              >
                {row.name}
              </Button>
              {mayEdit ? (
                <>
                  <button
                    type="button"
                    onClick={() => openEditor(row)}
                    className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  >
                    edit
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete basis ${row.name}`}
                    onClick={() => remove(row)}
                    className="text-muted-foreground transition-colors hover:text-destructive"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </>
              ) : null}
            </span>
          );
        })}
        {mayEdit ? (
          <Button variant="secondary" size="sm" onClick={() => openEditor(null)}>
            New basis
          </Button>
        ) : null}
      </div>

      <p className="text-xs leading-relaxed text-muted-foreground">
        {active
          ? scenarioBasis(active) + (active.note ? ` — ${active.note}` : '')
          : 'Posted vouchers only. Every figure below is the statutory reading, the one a return is filed from.'}
      </p>

      {draft ? (
        <div className="space-y-3 rounded-sm border border-border bg-muted/20 p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name this basis" htmlFor="scenario-name">
              <Input
                id="scenario-name"
                value={draft.name}
                placeholder="Management reading"
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </Field>
            <Field label="What is it for (optional)" htmlFor="scenario-note">
              <Input
                id="scenario-note"
                value={draft.note}
                placeholder="Board pack — includes November drafts"
                onChange={(event) => setDraft({ ...draft, note: event.target.value })}
              />
            </Field>
          </div>

          <div className="space-y-2">
            {SWITCHES.map((item) => (
              <Switch
                key={item.key}
                checked={Boolean(draft[item.key])}
                label={item.label}
                description={item.description}
                onCheckedChange={(checked) => setDraft({ ...draft, [item.key]: checked })}
              />
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Field label="Collection lag (days)" htmlFor="scenario-lag-in">
              <Input
                id="scenario-lag-in"
                type="number"
                min={0}
                max={365}
                value={draft.receivableLagDays}
                onChange={(event) => setDraft({ ...draft, receivableLagDays: event.target.value })}
              />
            </Field>
            <Field label="Payment lag (days)" htmlFor="scenario-lag-out">
              <Input
                id="scenario-lag-out"
                type="number"
                min={0}
                max={365}
                value={draft.payableLagDays}
                onChange={(event) => setDraft({ ...draft, payableLagDays: event.target.value })}
              />
            </Field>
            <Field label="Bad-debt cover (%)" htmlFor="scenario-bad-debt">
              <Input
                id="scenario-bad-debt"
                type="number"
                min={0}
                max={100}
                value={draft.badDebtPercent}
                onChange={(event) => setDraft({ ...draft, badDebtPercent: event.target.value })}
              />
            </Field>
            <Field label="Minimum cash to keep" htmlFor="scenario-min-cash">
              <Input
                id="scenario-min-cash"
                type="number"
                min={0}
                value={draft.minCashBalance}
                onChange={(event) => setDraft({ ...draft, minCashBalance: event.target.value })}
              />
            </Field>
            <Field label="Cut off at (optional)" htmlFor="scenario-as-of">
              <Input
                id="scenario-as-of"
                type="date"
                max={today}
                value={draft.asOf}
                onChange={(event) => setDraft({ ...draft, asOf: event.target.value })}
              />
            </Field>
          </div>

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            The four lag and cover figures are only used by the cash projection, and only where the
            firm has no measured behaviour of its own to fall back on. A party that has paid three
            settled bills on time is projected on its own record, not on the number typed here.
          </p>

          {errors.length ? (
            <ul className="space-y-1 rounded-sm border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
              {errors.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={save}>
              {draft.id ? 'Save the basis' : 'Create the basis'}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
