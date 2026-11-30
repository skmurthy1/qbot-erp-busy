import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

interface KpiCardProps {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  className?: string;
}

export function KpiCard({ label, value, note, className }: KpiCardProps) {
  return (
    <div className={cn('bg-card px-4 py-3.5', className)}>
      <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
        {label}
      </p>
      <p className="mt-1.5 font-mono text-xl font-medium leading-none tabular-nums">
        {value}
      </p>
      {note ? (
        <p className="mt-1.5 text-[11px] text-muted-foreground">{note}</p>
      ) : null}
    </div>
  );
}
