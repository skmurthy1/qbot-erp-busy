import { useState } from 'react';
import { ArrowRight, Check } from 'lucide-react';
import { buttonClasses } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import { DEFAULT_PLANS, DEFAULT_TRIAL_DAYS } from '@/lib/constants';
import { formatINR } from '@/lib/money';
import type { BillingCycle } from '@/types/admin';
import { PageLink } from './PageLink';

const LINK =
  'text-foreground/80 underline decoration-border underline-offset-2 transition-colors hover:text-primary';

const CYCLES: { id: BillingCycle; label: string }[] = [
  { id: 'monthly', label: 'Monthly' },
  { id: 'yearly', label: 'Yearly' },
];

export function PricingSection({ showHeading = true }: { showHeading?: boolean }) {
  // The public catalogue is always the two plans the product sells, whatever an
  // older workspace document or browser cache holds.
  const plans = DEFAULT_PLANS;
  const trialDays = DEFAULT_TRIAL_DAYS;
  const [cycle, setCycle] = useState<BillingCycle>('monthly');

  return (
    <section id="pricing" className="border-t border-border bg-muted/25">
      <div className="mx-auto max-w-[1180px] px-5 py-16 lg:py-20">
        {showHeading ? (
          <div className="max-w-2xl">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
              Pricing
            </p>
            <h2 className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl">
              Plans that fit the firm.
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
              Switch billing cycles without a sales call. Every plan starts with a{' '}
              {trialDays}-day trial.
            </p>
          </div>
        ) : null}

        <div
          role="group"
          aria-label="Billing cycle"
          className={cn('flex items-center justify-center gap-2.5', showHeading && 'mt-8')}
        >
          {CYCLES.map((option) => {
            const active = cycle === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                onClick={() => setCycle(option.id)}
                className={cn(
                  'inline-flex h-10 items-center justify-center rounded-sm border border-primary px-[26px] text-sm font-bold transition-colors',
                  active
                    ? 'bg-primary text-primary-foreground shadow-sm hover:bg-primary/90'
                    : 'bg-card text-primary hover:bg-primary/10',
                )}
              >
                {option.label}
              </button>
            );
          })}
        </div>

        <div className="mt-7 grid gap-4 md:grid-cols-2">
          {plans.map((plan) => {
            const price = cycle === 'yearly' ? plan.yearlyPrice : plan.monthlyPrice;
            const savings = Math.round(
              (1 - plan.yearlyPrice / (plan.monthlyPrice * 12)) * 100,
            );
            return (
              <article
                key={plan.tier}
                className={cn(
                  'relative flex flex-col overflow-hidden rounded-sm border p-5',
                  plan.highlighted
                    ? 'border-primary bg-card shadow-sm'
                    : 'border-border bg-card',
                )}
              >
                {plan.highlighted ? (
                  <span aria-hidden className="absolute inset-x-0 top-0 h-1 bg-primary" />
                ) : null}

                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-serif text-lg">{plan.name}</h3>
                    <p className="mt-1 min-h-[2.75rem] text-xs leading-relaxed text-muted-foreground">
                      {plan.tagline}
                    </p>
                  </div>
                  {plan.highlighted ? (
                    <span className="shrink-0 font-mono text-[9px] uppercase tracking-[0.16em] text-primary">
                      Most chosen
                    </span>
                  ) : null}
                </div>

                <div className="mt-4 flex items-baseline gap-1">
                  <span className="font-serif text-3xl tracking-tight">
                    {formatINR(price)}
                  </span>
                  <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                    /{cycle === 'yearly' ? 'year' : 'month'}
                  </span>
                </div>
                <p className="mt-1 h-4 font-mono text-[10px] text-brand-green">
                  {cycle === 'yearly'
                    ? `save ${savings}% vs monthly`
                    : 'billed monthly'}
                </p>

                <ul className="mt-4 flex-1 space-y-2 border-t border-border pt-4 text-xs leading-relaxed">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex gap-2">
                      <Check className="mt-0.5 size-3 shrink-0 text-primary" aria-hidden />
                      <span className="text-muted-foreground">{feature}</span>
                    </li>
                  ))}
                </ul>

                <a
                  href="/#/erp/signup"
                  className={buttonClasses({
                    variant: plan.highlighted ? 'primary' : 'secondary',
                    size: 'sm',
                    className: 'group mt-5 w-full',
                  })}
                >
                  Start {trialDays}-day trial
                  <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
                </a>
              </article>
            );
          })}
        </div>

        <p className="mt-6 max-w-[78ch] text-xs leading-relaxed text-muted-foreground">
          By subscribing you agree to our{' '}
          <PageLink href="/terms" className={LINK}>
            Terms of service
          </PageLink>
          ,{' '}
          <PageLink href="/refund" className={LINK}>
            Refund &amp; cancellation policy
          </PageLink>{' '}
          and{' '}
          <PageLink href="/privacy" className={LINK}>
            Privacy policy
          </PageLink>
          . Renewals are manual — no card is charged automatically — and your first payment is
          refundable within 7 days.
        </p>

        <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
          Prices in INR · GST extra where applicable · {trialDays}-day free trial on every plan
        </p>
      </div>
    </section>
  );
}
