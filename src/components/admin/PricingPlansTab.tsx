import { RotateCcw, Save } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input, inputClasses } from '@/components/ui/Input';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { useToast } from '@/components/ui/Toast';
import type { BillingCycle, PlanConfig, PlanTier } from '@/types/admin';
import { cn } from '@/lib/cn';
import { DEFAULT_PLANS } from '@/lib/constants';
import { formatINR } from '@/lib/money';
import { clampNumber, toInteger } from '@/lib/validation';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';

interface Draft {
  monthly: string;
  yearly: string;
  discount: string;
  cycle: BillingCycle;
  features: string;
}

function draftFromPlan(plan: PlanConfig): Draft {
  return {
    monthly: String(plan.monthlyPrice),
    yearly: String(plan.yearlyPrice),
    discount: String(plan.discountPercent),
    cycle: plan.defaultCycle,
    features: plan.features.join('\n'),
  };
}

function yearlyFor(monthly: number, discount: number): number {
  return Math.max(0, Math.round(monthly * 12 * (1 - discount / 100)));
}

function discountFor(monthly: number, yearly: number): number {
  if (monthly <= 0) return 0;
  return clampNumber(Math.round((1 - yearly / (monthly * 12)) * 100), 0, 90);
}

export function PricingPlansTab() {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();

  const [trialInput, setTrialInput] = useState(String(state.trialDays));
  const [drafts, setDrafts] = useState<Record<PlanTier, Draft>>(() => {
    const entries = state.plans.map((plan) => [plan.tier, draftFromPlan(plan)] as const);
    return Object.fromEntries(entries) as Record<PlanTier, Draft>;
  });
  const [previewCycle, setPreviewCycle] = useState<BillingCycle>('monthly');
  const [confirmReset, setConfirmReset] = useState(false);

  const trialDirty = toInteger(trialInput, 0) !== state.trialDays;

  const patchDraft = (tier: PlanTier, patch: Partial<Draft>) => {
    setDrafts((previous) => ({ ...previous, [tier]: { ...previous[tier], ...patch } }));
  };

  const validation = useMemo(() => {
    const errors: Partial<Record<PlanTier, string>> = {};
    for (const plan of state.plans) {
      const draft = drafts[plan.tier];
      const monthly = toInteger(draft.monthly, -1);
      const yearly = toInteger(draft.yearly, -1);
      const discount = toInteger(draft.discount, -1);
      if (monthly < 0 || yearly < 0) {
        errors[plan.tier] = 'Prices cannot be negative.';
      } else if (yearly < monthly) {
        errors[plan.tier] = 'Yearly price must be at least one month.';
      } else if (discount < 0 || discount > 90) {
        errors[plan.tier] = 'Discount must be between 0 and 90%.';
      } else if (draft.features.trim().length === 0) {
        errors[plan.tier] = 'Add at least one feature.';
      }
    }
    return errors;
  }, [drafts, state.plans]);

  const isDirty = (plan: PlanConfig) => {
    const draft = drafts[plan.tier];
    return (
      toInteger(draft.monthly, 0) !== plan.monthlyPrice ||
      toInteger(draft.yearly, 0) !== plan.yearlyPrice ||
      toInteger(draft.discount, 0) !== plan.discountPercent ||
      draft.cycle !== plan.defaultCycle ||
      draft.features.trim() !== plan.features.join('\n').trim()
    );
  };

  const savePlan = (plan: PlanConfig) => {
    const invalid = validation[plan.tier];
    if (invalid) {
      toast(invalid, 'error');
      return;
    }
    const draft = drafts[plan.tier];
    dispatch({
      type: 'plan/update',
      plan: {
        ...plan,
        monthlyPrice: toInteger(draft.monthly, 0),
        yearlyPrice: toInteger(draft.yearly, 0),
        discountPercent: toInteger(draft.discount, 0),
        defaultCycle: draft.cycle,
        features: draft.features
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
      },
    });
    toast(`${plan.name} pricing saved — landing updated`, 'success');
  };

  return (
    <div className="space-y-5">
      <section className="rounded-sm border border-border bg-muted/40 px-4 py-3.5">
        <div className="flex flex-wrap items-center gap-4">
          <div className="min-w-[13rem] flex-1">
            <h3 className="font-serif text-base">Trial length</h3>
            <p className="mt-0.5 max-w-[52ch] text-xs leading-relaxed text-muted-foreground">
              Applies to new signups and the landing CTA. Existing trials keep their original
              end date.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Input
              type="number"
              min={1}
              max={365}
              value={trialInput}
              aria-label="Trial days"
              onChange={(event) => setTrialInput(event.target.value)}
              className="w-24 font-mono tabular-nums"
            />
            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              days
            </span>
            <Button
              size="sm"
              disabled={!trialDirty}
              onClick={() => {
                const days = clampNumber(toInteger(trialInput, state.trialDays), 1, 365);
                dispatch({ type: 'trialDays/set', days });
                setTrialInput(String(days));
                toast(`Trial set to ${days} days`, 'success');
              }}
            >
              <Save className="size-3.5" />
              Save
            </Button>
            {trialDirty ? (
              <span
                aria-label="Unsaved changes"
                className="size-1.5 rounded-full bg-brand-amber"
              />
            ) : null}
          </div>
        </div>
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        {state.plans.map((plan) => {
          const draft = drafts[plan.tier];
          const dirty = isDirty(plan);
          return (
            <section key={plan.tier} className="rounded-sm border border-border bg-card">
              <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
                <div>
                  <h3 className="font-serif text-lg leading-tight">{plan.name}</h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">{plan.tagline}</p>
                </div>
                <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  {plan.tier.replaceAll('_', ' ')}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 px-4 pt-3.5 sm:grid-cols-3">
                <Field label="Monthly ₹" htmlFor={`${plan.tier}-monthly`}>
                  <Input
                    id={`${plan.tier}-monthly`}
                    type="number"
                    min={0}
                    value={draft.monthly}
                    onChange={(event) => {
                      const monthly = toInteger(event.target.value, 0);
                      const discount = toInteger(draft.discount, 0);
                      patchDraft(plan.tier, {
                        monthly: event.target.value,
                        yearly: String(yearlyFor(monthly, discount)),
                      });
                    }}
                    className="font-mono tabular-nums"
                  />
                </Field>
                <Field label="Yearly ₹" htmlFor={`${plan.tier}-yearly`}>
                  <Input
                    id={`${plan.tier}-yearly`}
                    type="number"
                    min={0}
                    value={draft.yearly}
                    onChange={(event) => {
                      const yearly = toInteger(event.target.value, 0);
                      const monthly = toInteger(draft.monthly, 0);
                      patchDraft(plan.tier, {
                        yearly: event.target.value,
                        discount: String(discountFor(monthly, yearly)),
                      });
                    }}
                    className="font-mono tabular-nums"
                  />
                </Field>
                <Field label="Discount %" htmlFor={`${plan.tier}-discount`}>
                  <Input
                    id={`${plan.tier}-discount`}
                    type="number"
                    min={0}
                    max={90}
                    value={draft.discount}
                    onChange={(event) => {
                      const discount = clampNumber(toInteger(event.target.value, 0), 0, 90);
                      patchDraft(plan.tier, {
                        discount: event.target.value,
                        yearly: String(yearlyFor(toInteger(draft.monthly, 0), discount)),
                      });
                    }}
                    className="font-mono tabular-nums"
                  />
                </Field>
                <Field label="Default cycle" htmlFor={`${plan.tier}-cycle`} className="col-span-2 sm:col-span-1">
                  <Select
                    id={`${plan.tier}-cycle`}
                    value={draft.cycle}
                    onChange={(event) =>
                      patchDraft(plan.tier, { cycle: event.target.value as BillingCycle })
                    }
                  >
                    <option value="monthly">Monthly</option>
                    <option value="yearly">Yearly</option>
                  </Select>
                </Field>
                <Field label="Features · one per line" htmlFor={`${plan.tier}-features`} className="col-span-2 sm:col-span-2">
                  <textarea
                    id={`${plan.tier}-features`}
                    rows={7}
                    value={draft.features}
                    onChange={(event) => patchDraft(plan.tier, { features: event.target.value })}
                    className={cn(inputClasses(), 'h-auto resize-y py-2 leading-relaxed')}
                  />
                </Field>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-3.5 pt-3">
                <span
                  className={cn(
                    'flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em]',
                    validation[plan.tier]
                      ? 'text-brand-red'
                      : dirty
                        ? 'text-brand-amber'
                        : 'text-muted-foreground',
                  )}
                >
                  <span
                    className={cn(
                      'size-1.5 rounded-full',
                      validation[plan.tier]
                        ? 'bg-brand-red'
                        : dirty
                          ? 'bg-brand-amber'
                          : 'bg-brand-green',
                    )}
                  />
                  {validation[plan.tier] ?? (dirty ? 'Unsaved changes' : 'Saved')}
                </span>
                <Button size="sm" disabled={!dirty} onClick={() => savePlan(plan)}>
                  <Save className="size-3.5" />
                  Save changes
                </Button>
              </div>
            </section>
          );
        })}
      </div>

      <section className="rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div>
            <h3 className="font-serif text-base">Landing preview</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Draft values, before saving. The public page reads the saved plans.
            </p>
          </div>
          <SegmentedControl
            ariaLabel="Preview billing cycle"
            value={previewCycle}
            onChange={(id) => setPreviewCycle(id as BillingCycle)}
            items={[
              { id: 'monthly', label: 'Monthly' },
              { id: 'yearly', label: 'Yearly' },
            ]}
          />
        </div>
        <div className="grid gap-px bg-border sm:grid-cols-2 xl:grid-cols-4">
          {state.plans.map((plan) => {
            const draft = drafts[plan.tier];
            const monthly = toInteger(draft.monthly, 0);
            const yearly = toInteger(draft.yearly, 0);
            const price = previewCycle === 'yearly' ? yearly : monthly;
            return (
              <div
                key={plan.tier}
                className={cn(
                  'bg-card px-4 py-4',
                  plan.highlighted && 'shadow-[inset_0_2px_0_var(--color-primary)]',
                )}
              >
                <p className="font-serif text-sm">{plan.name}</p>
                <p className="mt-2 font-serif text-2xl tabular-nums">{formatINR(price)}</p>
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  /{previewCycle === 'yearly' ? 'year' : 'month'}
                  {previewCycle === 'yearly' && monthly > 0
                    ? ` · save ${toInteger(draft.discount, 0)}%`
                    : ''}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
          Prices in ₹ · GST extra where applicable · demo environment
        </p>
        <Button variant="secondary" size="sm" onClick={() => setConfirmReset(true)}>
          <RotateCcw className="size-3.5" />
          Reset to defaults
        </Button>
      </div>

      <Dialog
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        title="Reset plans and trial length?"
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setConfirmReset(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={() => {
                dispatch({ type: 'plans/reset' });
                const entries = DEFAULT_PLANS.map(
                  (plan) => [plan.tier, draftFromPlan(plan)] as const,
                );
                setDrafts(Object.fromEntries(entries) as Record<PlanTier, Draft>);
                setTrialInput('14');
                setConfirmReset(false);
                toast('Plans restored to defaults', 'success');
              }}
            >
              Reset everything
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-muted-foreground">
          Every tier returns to its original prices, discount, default cycle and feature list.
          Trial length returns to 14 days. Client subscriptions are not changed.
        </p>
      </Dialog>
    </div>
  );
}
