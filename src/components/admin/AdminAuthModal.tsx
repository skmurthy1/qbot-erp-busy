import { KeyRound, Lock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BrandLockup } from '@/components/brand/Logo';
import { PaperBackground } from '@/components/layout/PaperBackground';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import { DEMO_PIN } from '@/lib/constants';
import { sealConsolePin, verifyCredential } from '@/lib/credentials';
import { isDemoMode } from '@/lib/demo';
import { navigate } from '@/lib/route';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';

// The digest a fresh installation carries. Demo mode is the only deployment that may
// open the console with that published PIN.
const DEMO_CONSOLE_DIGEST = sealConsolePin(DEMO_PIN).adminPinDigest;

interface AdminAuthModalProps {
  open: boolean;
  mode?: 'modal' | 'page';
  onClose: () => void;
  onSuccess?: () => void;
}

export function AdminAuthModal({
  open,
  mode = 'modal',
  onClose,
  onSuccess,
}: AdminAuthModalProps) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();

  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [attempts, setAttempts] = useState(0);
  const [cooldown, setCooldown] = useState(0);
  const [shake, setShake] = useState(false);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  useEffect(() => {
    if (!open) {
      setPin('');
      setError('');
      setAttempts(0);
      setCooldown(0);
    }
  }, [open]);

  const verify = () => {
    if (cooldown > 0) return;
    if (!/^\d{4}$/.test(pin)) {
      setError('Enter the 4-digit admin PIN.');
      return;
    }

    if (!isDemoMode() && (state.settings.adminPinDigest === DEMO_CONSOLE_DIGEST || pin === DEMO_PIN)) {
      setPin('');
      setError(
        'The shared demo console PIN is disabled on this deployment. Use the PIN issued to your account.',
      );
      return;
    }

    // J-3 — the console PIN is stored sealed, so what opens the gate is a digest match rather than
    // a string comparison against whatever is in the settings object.
    if (verifyCredential(pin, state.settings.adminPinDigest)) {
      dispatch({ type: 'admin/login', now: Date.now() });
      toast('Admin session unlocked', 'success');
      onSuccess?.();
      if (mode === 'modal') {
        onClose();
        navigate({ area: 'admin', adminTab: 'clients' });
      }
      return;
    }

    setPin('');
    setShake(true);
    window.setTimeout(() => setShake(false), 450);

    const nextAttempts = attempts + 1;
    if (nextAttempts >= 3) {
      setAttempts(0);
      setCooldown(30);
      setError('Too many attempts. Wait 30 seconds.');
    } else {
      setAttempts(nextAttempts);
      setError(
        `Incorrect PIN. ${3 - nextAttempts} attempt${3 - nextAttempts === 1 ? '' : 's'} left.`,
      );
    }
  };

  useEffect(() => {
    if (pin.length !== 4) return;
    const timer = window.setTimeout(verify, 120);
    return () => window.clearTimeout(timer);
    // verify is intentionally invoked only when a full PIN is entered
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin]);

  const form = (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        verify();
      }}
      className="space-y-4"
    >
      <div className={cn(shake && 'animate-shake')}>
        <label
          htmlFor="admin-pin"
          className="block font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground"
        >
          4-digit PIN
        </label>
        <Input
          id="admin-pin"
          data-autofocus
          type="password"
          inputMode="numeric"
          autoComplete="off"
          maxLength={4}
          value={pin}
          disabled={cooldown > 0}
          aria-invalid={Boolean(error)}
          onChange={(event) =>
            setPin(event.target.value.replace(/\D/g, '').slice(0, 4))
          }
          className="mt-1.5 h-12 text-center font-mono text-lg tracking-[0.6em]"
          placeholder="••••"
        />
      </div>

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {cooldown > 0 ? (
        <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
          Cooldown · {cooldown}s
        </p>
      ) : null}

      <Button type="submit" className="w-full" disabled={pin.length !== 4 || cooldown > 0}>
        <Lock className="size-3.5" />
        Unlock console
      </Button>

      <div className="flex items-center justify-between gap-3 pt-1">
        <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
          Console PIN · issued with the account, changeable inside
        </p>
        {mode === 'modal' ? (
          <button
            type="button"
            onClick={onClose}
            className="text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            Cancel
          </button>
        ) : (
          <a
            href="#/"
            className="text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            Public site
          </a>
        )}
      </div>

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        This PIN locks the console for the workspace you are viewing. On the hosted site
        the workspace itself is stored against your cloud account. Sessions lock after 15
        minutes of inactivity.
      </p>
    </form>
  );

  if (mode === 'page') {
    return (
      <PaperBackground>
        <div className="mx-auto flex min-h-screen w-full max-w-[1180px] flex-col px-5">
          <div className="flex items-center justify-between py-5">
            <a href="#/" aria-label="Nexora Books home" className="rounded-sm">
              <BrandLockup size={26} wordmarkClassName="text-lg" />
            </a>
            <a
              href="#/"
              className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground transition-colors hover:text-foreground"
            >
              Public site
            </a>
          </div>

          <div className="flex flex-1 items-center justify-center pb-16">
            <div className="w-full max-w-sm rounded-sm border border-border bg-card p-6 shadow-sm">
              <span className="inline-flex size-9 items-center justify-center rounded-sm bg-primary/10 text-primary">
                <KeyRound className="size-4" />
              </span>
              <h1 className="mt-4 font-serif text-2xl leading-tight">Super admin access</h1>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                Tenant databases, subscriptions, pricing and payment reminders.
              </p>
              <div className="mt-5">{form}</div>
            </div>
          </div>
        </div>
      </PaperBackground>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Super admin access"
      description="Restricted console for Nexora staff."
      size="sm"
    >
      {form}
    </Dialog>
  );
}
