import { AlertTriangle, CheckCircle2, ShieldAlert } from 'lucide-react';
import type { MarketingPost } from '@/types/marketing';
import { lintPost } from '@/lib/marketing/claims';
import { cn } from '@/lib/cn';

export type ClaimsInput = Pick<MarketingPost, 'hook' | 'caption' | 'cta' | 'hashtags'>;

export function ClaimsPanel({
  value,
  compact = false,
  className,
}: {
  value: ClaimsInput;
  compact?: boolean;
  className?: string;
}) {
  const violations = lintPost(value);
  const hard = violations.filter((violation) => violation.severity === 'hard');
  const soft = violations.filter((violation) => violation.severity === 'soft');

  return (
    <section
      className={cn(
        'rounded-sm border border-border bg-card',
        compact ? 'px-3 py-2.5' : 'px-4 py-3',
        className,
      )}
      aria-label="Claims and compliance check"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {hard.length > 0 ? (
            <ShieldAlert className="size-4 text-destructive" />
          ) : soft.length > 0 ? (
            <AlertTriangle className="size-4 text-brand-amber" />
          ) : (
            <CheckCircle2 className="size-4 text-brand-green" />
          )}
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
            Claims guardrail
          </p>
        </div>
        <p
          className={cn(
            'text-xs',
            hard.length > 0
              ? 'text-destructive'
              : soft.length > 0
                ? 'text-brand-amber'
                : 'text-brand-green',
          )}
        >
          {hard.length > 0
            ? `${hard.length} blocking issue${hard.length === 1 ? '' : 's'}`
            : soft.length > 0
              ? `${soft.length} review note${soft.length === 1 ? '' : 's'}`
              : 'No rule matched'}
        </p>
      </div>

      {violations.length === 0 ? (
        <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          Nothing in the copy matches the X-01…X-17 register. This is a lint, not a legal review.
        </p>
      ) : (
        <ul className={cn('mt-2 space-y-2', compact && 'space-y-1.5')}>
          {violations.map((violation) => (
            <li
              key={`${violation.ruleId}-${violation.field}-${violation.match}`}
              className={cn(
                'border-l-2 pl-2.5',
                violation.severity === 'hard' ? 'border-destructive' : 'border-brand-amber',
              )}
            >
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                  {violation.ruleId}
                </span>
                <span className="text-xs font-medium">{violation.message}</span>
                <span className="font-mono text-[10px] text-muted-foreground">
                  {violation.field}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                Matched “{violation.match}”. {violation.suggestion}
              </p>
            </li>
          ))}
        </ul>
      )}
      {hard.length > 0 ? (
        <p className="mt-2 text-[11px] text-destructive">
          Blocking rules prevent approval, scheduling and publishing. Drafts can still be saved.
        </p>
      ) : null}
    </section>
  );
}
