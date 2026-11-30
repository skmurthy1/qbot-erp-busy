import type { ReactNode, TdHTMLAttributes, ThHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

export function Table({
  children,
  minWidth = 720,
  className,
}: {
  children: ReactNode;
  minWidth?: number;
  className?: string;
}) {
  return (
    <div className="w-full overflow-x-auto rounded-sm border border-border bg-card">
      <table
        className={cn('w-full border-collapse text-sm', className)}
        style={{ minWidth }}
      >
        {children}
      </table>
    </div>
  );
}

export function THead({ children }: { children: ReactNode }) {
  return <thead className="bg-muted/50 text-left">{children}</thead>;
}

interface ThProps extends ThHTMLAttributes<HTMLTableCellElement> {
  align?: 'left' | 'right';
  children: ReactNode;
}

export function Th({ align = 'left', className, children, ...props }: ThProps) {
  return (
    <th
      scope="col"
      className={cn(
        'whitespace-nowrap border-b border-border px-3 py-2 font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground',
        align === 'right' && 'text-right',
        className,
      )}
      {...props}
    >
      {children}
    </th>
  );
}

interface TdProps extends TdHTMLAttributes<HTMLTableCellElement> {
  align?: 'left' | 'right';
  mono?: boolean;
  className?: string;
}

export function Td({ children, align = 'left', mono = false, className, ...props }: TdProps) {
  return (
    <td
      className={cn(
        'border-b border-border/70 px-3 py-2.5 align-middle last:border-b-0',
        align === 'right' && 'text-right',
        mono && 'font-mono text-xs tabular-nums',
        className,
      )}
      {...props}
    >
      {children}
    </td>
  );
}

export function Tr({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <tr className={cn('transition-colors hover:bg-muted/40', className)}>
      {children}
    </tr>
  );
}
