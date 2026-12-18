import { Building2, KeyRound, LogIn, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { BrandLockup } from '@/components/brand/Logo';
import { PaperBackground } from '@/components/layout/PaperBackground';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import { credentialOpens, normalizeLoginId } from '@/lib/cafirm';
import { cloudActive } from '@/lib/cloud';
import { credentialProblems, isSeededCredential } from '@/lib/credentials';
import { DEMO_FIRM_PASSWORD } from '@/lib/constants';
import { isDemoMode } from '@/lib/demo';
import { navigate } from '@/lib/route';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';

export function FirmLogin() {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const cloud = cloudActive(
    window.location.hostname,
    new URLSearchParams(window.location.search).get('cloud'),
  );

  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  // J-3 — a firm whose super login was issued rather than chosen has to replace it before the
  // console opens, and the practice then knows the console is not reachable with a printed sheet.
  const [changing, setChanging] = useState<string | null>(null);
  const [nextPassword, setNextPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const demo = isDemoMode();
  const demoFirm = state.caFirms[0];

  const openConsole = (firmId: string, firmName: string, changed: boolean) => {
    dispatch({ type: 'cafirm/login', caFirmId: firmId, now: Date.now() });
    toast(`Signed in to ${firmName}${changed ? ' · password updated' : ''}`, 'success');
    navigate({ area: 'firm', firmTab: 'overview' });
  };

  const submitChange = () => {
    setError('');
    if (!changing) return;
    const problems = credentialProblems(nextPassword, changing);
    if (problems.length > 0) {
      setError(`New password: ${problems.join(' ')}`);
      return;
    }
    if (nextPassword !== confirmPassword) {
      setError('The two passwords do not match.');
      return;
    }
    dispatch({ type: 'cafirm/credentialChange', id: changing, password: nextPassword });
    const name = state.caFirms.find((firm) => firm.id === changing)?.name ?? 'CA firm';
    setNextPassword('');
    setConfirmPassword('');
    openConsole(changing, name, true);
  };

  const submit = () => {
    setError('');
    const firm = state.caFirms.find(
      (candidate) => candidate.loginId.toLowerCase() === normalizeLoginId(loginId).toLowerCase(),
    );
    if (!firm) {
      setError('No CA firm found for this login ID.');
      return;
    }
    if (!firm.active) {
      setError('This CA firm account is paused by CloudBills. Contact support to reactivate it.');
      return;
    }
    if (!isDemoMode() && isSeededCredential(firm, firm.loginId)) {
      setError(
        'This is a seeded demo firm and is disabled on this deployment. Contact CloudBills to issue real firm credentials.',
      );
      return;
    }
    if (!credentialOpens(firm, password)) {
      setError('Incorrect password for this CA firm login.');
      setPassword('');
      return;
    }
    if (firm.mustChangePassword) {
      setChanging(firm.id);
      setPassword('');
      return;
    }
    openConsole(firm.id, firm.name, false);
  };

  return (
    <PaperBackground>
      <div className="mx-auto flex min-h-screen w-full max-w-[1180px] flex-col px-5">
        <div className="flex items-center justify-between py-5">
          <a href="#/" aria-label="CloudBills home" className="rounded-sm">
            <BrandLockup size={38} wordmarkClassName="text-2xl" />
          </a>
          <a
            href="#/erp/login"
            className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground transition-colors hover:text-foreground"
          >
            Client Login
          </a>
        </div>

        <div className="grid flex-1 items-center gap-10 pb-16 lg:grid-cols-[1.05fr_0.95fr]">
          <div className="ledger-margin relative hidden pl-9 lg:block">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
              Chartered accountant partners
            </p>
            <h1 className="mt-4 max-w-[16ch] font-serif text-5xl leading-[1.03] tracking-[-0.025em]">
              Every client book, one console.
            </h1>
            <p className="mt-5 max-w-[44ch] text-base leading-relaxed text-muted-foreground">
              Your practice gets one super login. Create up to 1,000 client firms, issue
              their user IDs and passwords, and open any client&apos;s books whenever you
              need to review, post or file.
            </p>
            <dl className="mt-8 grid max-w-md grid-cols-3 divide-x divide-border border-y border-border">
              {[
                ['Client firms', '1,000 cap'],
                ['Access', 'Full books'],
                ['Demo firms', String(state.caFirms.length)],
              ].map(([label, value]) => (
                <div key={label} className="px-4 py-3">
                  <dt className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
                    {label}
                  </dt>
                  <dd className="mt-1 font-mono text-sm tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            {demo && demoFirm ? (
              <p className="mt-6 rounded-sm border border-border bg-card/70 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                demo firm · {demoFirm.loginId} · {DEMO_FIRM_PASSWORD}
              </p>
            ) : null}
          </div>

          <div className="mx-auto w-full max-w-md">
            <div className="rounded-sm border border-border bg-card p-6 shadow-sm">
              <span className="inline-flex size-9 items-center justify-center rounded-sm bg-primary/10 text-primary">
                <Building2 className="size-4" />
              </span>
              <h2 className="mt-4 font-serif text-2xl leading-tight">CA firm access</h2>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                Sign in with the super login CloudBills issued to your practice.
                {cloud && !demo
                  ? ' A console belongs to a CloudBills account, so sign in to that account first if this form says no firm was found.'
                  : null}
              </p>

              {changing ? (
                <form
                  className="mt-5 space-y-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    submitChange();
                  }}
                >
                  <div className="rounded-sm border border-brand-amber/40 bg-brand-amber/[0.07] px-3 py-2">
                    <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-brand-amber">
                      Issued super login
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      This password was issued to the practice. Set the one your partners will
                      remember before the console opens.
                    </p>
                  </div>
                  <Field label="New password" htmlFor="firm-new-password">
                    <Input
                      id="firm-new-password"
                      type="password"
                      autoFocus
                      autoComplete="new-password"
                      value={nextPassword}
                      onChange={(event) => setNextPassword(event.target.value)}
                      placeholder="8+ characters, mixed case and a digit"
                    />
                  </Field>
                  <Field label="Repeat it" htmlFor="firm-confirm-password">
                    <Input
                      id="firm-confirm-password"
                      type="password"
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(event) => setConfirmPassword(event.target.value)}
                      placeholder="Type it once more"
                    />
                  </Field>

                  {error ? (
                    <p role="alert" className="text-xs text-brand-red">
                      {error}
                    </p>
                  ) : null}

                  <Button type="submit" className="w-full" disabled={!nextPassword || !confirmPassword}>
                    <ShieldCheck className="size-4" />
                    Save password and open console
                  </Button>

                  <button
                    type="button"
                    onClick={() => {
                      setChanging(null);
                      setError('');
                    }}
                    className="text-xs text-muted-foreground transition-colors hover:text-foreground"
                  >
                    Back to sign in
                  </button>
                </form>
              ) : (
              <form
                className="mt-5 space-y-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  submit();
                }}
              >
                <Field label="Firm login ID" htmlFor="firm-login-id">
                  <Input
                    id="firm-login-id"
                    autoFocus
                    autoComplete="username"
                    value={loginId}
                    onChange={(event) => setLoginId(event.target.value.toUpperCase())}
                    placeholder="e.g. VIDYA-CA"
                    className="font-mono uppercase tracking-[0.08em]"
                  />
                </Field>
                <Field label="Password" htmlFor="firm-password">
                  <Input
                    id="firm-password"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="Firm password"
                  />
                </Field>

                {error ? (
                  <p role="alert" className="text-xs text-brand-red">
                    {error}
                  </p>
                ) : null}

                <Button type="submit" className="w-full">
                  <LogIn className="size-4" />
                  Open CA console
                </Button>

                <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
                  <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                    <KeyRound className="size-3" />
                    Issued by CloudBills
                  </p>
                  <a
                    href="#/erp/login"
                    className="text-xs text-muted-foreground transition-colors hover:text-foreground"
                  >
                    Client Login
                  </a>
                </div>
              </form>
              )}
            </div>

            <p className="mt-4 text-center text-[11px] leading-relaxed text-muted-foreground">
              {demo
                ? 'Demo authentication only. Firm and client credentials live in this browser.'
                : 'Firm credentials are issued by CloudBills. Contact support if you cannot sign in.'}
            </p>
          </div>
        </div>
      </div>
    </PaperBackground>
  );
}
