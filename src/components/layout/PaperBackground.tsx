import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function PaperBackground({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={cn('paper-ruled min-h-screen', className)}>{children}</div>;
}
