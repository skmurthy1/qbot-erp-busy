import { cn } from '@/lib/cn';

interface LogoProps {
  /** Rendered height of the mark in px; the artwork is wider than it is tall. */
  size?: number;
  className?: string;
}

/** The tight crop of the cloud-and-receipt mark is 755x528. */
const MARK_RATIO = 755 / 528;

export function Logo({ size = 34, className }: LogoProps) {
  const width = Math.round(size * MARK_RATIO);
  return (
    <img
      src="/brand/cloudbills-mark.png"
      alt=""
      width={width}
      height={size}
      style={{ width, height: size }}
      draggable={false}
      className={cn('shrink-0 select-none object-contain', className)}
    />
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn('font-sans font-semibold leading-none tracking-tight', className)}>
      <span className="text-brand-ink">Cloud</span>
      <span className="text-primary">Bills</span>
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
