import { cn } from '@/lib/cn';

interface LogoProps {
  size?: number;
  className?: string;
}

export function Logo({ size = 28, className }: LogoProps) {
  return (
    <img
      src="/brand/nexora-logo.png"
      alt=""
      width={size}
      height={size}
      style={{ width: size, height: size }}
      draggable={false}
      className={cn('shrink-0 select-none', className)}
    />
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-baseline gap-1.5 leading-none', className)}>
      <span className="font-serif tracking-tight text-primary">Nexora</span>{' '}
      <span className="font-mono text-[0.5em] uppercase tracking-[0.22em] text-muted-foreground">
        Books
      </span>
    </span>
  );
}

export function BrandLockup({
  size = 28,
  className,
  wordmarkClassName = 'text-xl',
}: {
  size?: number;
  className?: string;
  wordmarkClassName?: string;
}) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <Logo size={size} />
      <Wordmark className={wordmarkClassName} />
    </span>
  );
}
