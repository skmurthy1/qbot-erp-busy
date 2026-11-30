import { Check, Copy, Eye, EyeOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useToast } from '@/components/ui/Toast';
import type { ISODateTime } from '@/types/admin';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/date';
import { copyToClipboard } from '@/services/adminService';

/**
 * J-3 — the state of a stored credential. It is what replaced the reveal-eye on every client and firm
 * row: once the plaintext is digested there is nothing left to reveal, but the person looking at the
 * row still needs to know whether the account opens with a password the owner chose or one somebody
 * issued and never replaced.
 */
export function CredentialStatus({
  record,
  label = 'Password',
  className,
}: {
  record: { passwordDigest: string; mustChangePassword?: boolean; passwordSetAt?: ISODateTime };
  label?: string;
  className?: string;
}) {
  const status = record.mustChangePassword
    ? 'Issued · must be changed at first sign-in'
    : record.passwordSetAt
      ? `Set ${formatDate(record.passwordSetAt.slice(0, 10))}`
      : 'Set by the user';
  return (
    <div className={cn('min-w-0', className)}>
      <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
        {label}
      </p>
      <p
        className={cn(
          'mt-0.5 text-[11px] leading-snug',
          record.mustChangePassword ? 'text-brand-amber' : 'text-muted-foreground',
        )}
      >
        {status}
      </p>
    </div>
  );
}

/**
 * Only ever for a secret that was just issued inside this dialog. Nothing stored can be revealed
 * any more, so an eye icon on a saved row would be a bug rather than a convenience.
 */
export function CredentialReveal({
  value,
  label,
  className,
}: {
  value: string;
  label: string;
  className?: string;
}) {
  const { toast } = useToast();
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, []);

  const reveal = () => {
    setRevealed(true);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setRevealed(false), 15_000);
  };

  const copy = async () => {
    const ok = await copyToClipboard(value);
    if (!ok) {
      toast('Clipboard is blocked in this browser.', 'error');
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className={cn('flex items-center justify-between gap-2', className)}>
      <div className="min-w-0">
        <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
          {label}
        </p>
        <p className="mt-0.5 truncate font-mono text-xs tabular-nums">
          {revealed ? value : '••••••••'}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={revealed ? () => setRevealed(false) : reveal}
          aria-label={revealed ? `Hide ${label}` : `Reveal ${label} for 15 seconds`}
          title={revealed ? 'Hide' : 'Reveal for 15s'}
          className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {revealed ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
        </button>
        <button
          type="button"
          onClick={copy}
          aria-label={`Copy ${label}`}
          title="Copy"
          className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {copied ? (
            <Check className="size-3.5 text-brand-green" />
          ) : (
            <Copy className="size-3.5" />
          )}
        </button>
      </div>
    </div>
  );
}
