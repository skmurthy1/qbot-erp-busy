import type { InputHTMLAttributes, Ref } from 'react';
import { cn } from '@/lib/cn';

export function inputClasses(className?: string): string {
  return cn(
    'h-10 w-full rounded-sm border border-border bg-card px-3 text-sm text-foreground transition-colors placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:outline-none disabled:opacity-60',
    className,
  );
}

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  ref?: Ref<HTMLInputElement>;
}

export function Input({ className, ...props }: InputProps) {
  return <input className={inputClasses(className)} {...props} />;
}
