import { cn } from '@/lib/cn';
import { STATUS_META } from '@/lib/constants';
import type { SubscriptionStatus } from '@/types/admin';

const dotStyles: Record<'success' | 'primary' | 'warning' | 'danger' | 'muted', string> = {
  success: 'bg-brand-green',
  primary: 'bg-primary',
  warning: 'bg-brand-amber',
  danger: 'bg-brand-red',
  muted: 'bg-muted-foreground/50',
};

const textStyles: Record<'success' | 'primary' | 'warning' | 'danger' | 'muted', string> = {
  success: 'text-brand-green',
  primary: 'text-primary',
  warning: 'text-brand-amber',
  danger: 'text-brand-red',
  muted: 'text-muted-foreground',
};

export function StatusDot({ status }: { status: SubscriptionStatus }) {
  const meta = STATUS_META[status];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs">
      <span className={cn('size-1.5 rounded-full', dotStyles[meta.tone])} />
      <span className={cn('font-medium', textStyles[meta.tone])}>{meta.label}</span>
    </span>
  );
}
