import { PAYMENT_POLICIES } from '@/lib/legal';

const LINK =
  'text-foreground/80 underline decoration-border underline-offset-2 transition-colors hover:text-primary';

/**
 * The three policy documents a customer should be able to read before paying.
 * Opens in a new tab so a half-finished checkout is not thrown away.
 */
export function PaymentPolicyNote({ className = '' }: { className?: string }) {
  return (
    <p className={`text-[11px] leading-relaxed text-muted-foreground ${className}`}>
      By paying you agree to our{' '}
      {PAYMENT_POLICIES.map((policy, index) => (
        <span key={policy.path}>
          {index === 0 ? '' : index === PAYMENT_POLICIES.length - 1 ? ' and ' : ', '}
          <a href={policy.path} target="_blank" rel="noopener noreferrer" className={LINK}>
            {policy.label}
          </a>
        </span>
      ))}
      . Your first payment is refundable within 7 days.
    </p>
  );
}
