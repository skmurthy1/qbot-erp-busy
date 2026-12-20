import { ArrowRight, KeyRound, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { BrandLockup } from '@/components/brand/Logo';
import { PaperBackground } from '@/components/layout/PaperBackground';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import { restoreForAccount } from '@/lib/cafirm';
import { cloudMessage, decideBootSync, pickSignInClient, sameAccount, sameDocument } from '@/lib/cloud';
import { navigate } from '@/lib/route';
import { cloudLogin, cloudWorkspace } from '@/services/cloud';
import { loadPendingLocal } from '@/services/storage';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';

/**
 * The one sign-in form for both products. The email typed at registration opens the cloud books and
 * the company inside them, and the same form opens a CA console for the address written on a firm
 * record — so a practice carries one password, not two. There is no portal ID to hunt for and no
 * console PIN floating over the form.
 */
export function CloudLogin() {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError('');
    const account = email.trim().toLowerCase();
    if (!account) {
      setError('Enter the email you registered with.');
      return;
    }
    if (!password) {
      setError('Enter your password.');
      return;
    }

    setBusy(true);
    const login = await cloudLogin(account, password);
    if (!login.ok) {
      setBusy(false);
      if (login.error === 'invalid_credentials') {
        setError('That email and password do not match an account.');
      } else {
        setError(cloudMessage(login.error ?? 'unknown'));
      }
      return;
    }

    const remote = await cloudWorkspace();
    if (remote.status === 404 && remote.error === 'no_workspace') {
      setBusy(false);
      setError('This account has no workspace yet. Start a free trial to create one.');
      return;
    }
    if (!remote.ok || !remote.data) {
      setBusy(false);
      setError(cloudMessage(remote.error ?? 'unknown'));
      return;
    }

    // One form, two destinations. The address on a firm record is the practice's identity, so a CA
    // never carries a second password; everyone else gets the books. A console account also keeps no
    // day-book session, so a later reload of this door cannot bounce it into a client.
    const { firm, doc } = restoreForAccount(remote.data, account);
    // A local copy with edits the cloud never confirmed is kept: resumed when the cloud row is
    // still the version it was built on, otherwise parked as a conflict for the operator.
    const pending = loadPendingLocal();
    const decision =
      pending && sameAccount(pending.account, account)
        ? decideBootSync(pending, account, remote.version, sameDocument(state, doc))
        : 'use-remote';
    const working = decision === 'use-remote' ? doc : state;
    const adopt = () => {
      if (decision === 'use-remote') dispatch({ type: 'state/replace', state: doc });
      window.dispatchEvent(
        new CustomEvent('nexora:cloud-session', {
          detail: {
            account,
            version: remote.version,
            savedAt: new Date().toISOString(),
            resume: decision === 'resume-local',
            conflict: decision === 'conflict',
          },
        }),
      );
      setBusy(false);
    };

    if (firm) {
      adopt();
      dispatch({ type: 'cafirm/login', caFirmId: firm.id, now: Date.now() });
      navigate({ area: 'firm', firmTab: 'overview' });
      toast(`Signed in to ${firm.name}`, 'success');
      return;
    }

    // The company last opened in this account wins, so a reload — or a fresh sign-in
    // after switching companies — opens the same books.
    const client = pickSignInClient(working.clients, account, working.erpSession?.clientId);
    if (!client) {
      setBusy(false);
      setError('This account has no company yet. Start a free trial to create one.');
      return;
    }

    adopt();
    dispatch({ type: 'erp/login', clientId: client.id, impersonatedByAdmin: false });
    navigate({ area: 'erp', erpScreen: 'dashboard' });
    toast(`Signed in to ${client.businessName}`, 'success');
  };

  const forgot = () => {
    window.dispatchEvent(
      new CustomEvent('nexora:cloud-open', { detail: { mode: 'forgot', account: email } }),
    );
  };

  return (
    <PaperBackground>
      <div className="mx-auto flex min-h-screen w-full max-w-[1180px] flex-col px-5">
        <header className="flex items-center justify-between py-5">
          <a href="#/" aria-label="CloudBills home" className="rounded-sm">
            <BrandLockup size={38} wordmarkClassName="text-2xl" />
          </a>
          <a
            href="#/"
            className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground transition-colors hover:text-foreground"
          >
            Public site
          </a>
        </header>

        <main className="grid flex-1 items-center gap-10 pb-16 lg:grid-cols-[1.05fr_0.95fr]">
          <div className="ledger-margin relative hidden pl-9 lg:block">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
              Client ERP
            </p>
            <p className="mt-4 max-w-[14ch] font-serif text-5xl leading-[1.03] tracking-[-0.025em]">
              Open the day book.
            </p>
            <p className="mt-5 max-w-[42ch] text-base leading-relaxed text-muted-foreground">
              One email, one password. Your company, vouchers and ledgers open on any
              device, exactly where you left them.
            </p>
            <dl className="mt-8 grid max-w-md grid-cols-3 divide-x divide-border border-y border-border">
              {[
                ['Books', 'Cloud'],
                ['Day book', 'Live'],
                ['Devices', 'Any'],
              ].map(([label, value]) => (
                <div key={label} className="px-4 py-3">
                  <dt className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
                    {label}
                  </dt>
                  <dd className="mt-1 font-mono text-sm tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-6 rounded-sm border border-border bg-card/70 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              sign in with the email and password you chose
              <br />
              no separate login id to remember
            </p>
          </div>

          <div className="mx-auto w-full max-w-md">
            <div className="rounded-sm border border-border bg-card p-6 shadow-sm">
              <span className="inline-flex size-9 items-center justify-center rounded-sm bg-primary/10 text-primary">
                <ShieldCheck className="size-4" />
              </span>
              <h1 className="mt-4 font-serif text-2xl leading-tight">Sign in</h1>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                Use the email and password you registered with. A CA practice uses the email on its
                firm record, and its console opens instead of the books.
              </p>

              <form
                className="mt-5 space-y-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit();
                }}
              >
                <Field label="Email" htmlFor="cloud-login-email">
                  <Input
                    id="cloud-login-email"
                    autoFocus
                    type="email"
                    autoComplete="username"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="you@business.in"
                  />
                </Field>
                <Field label="Password" htmlFor="cloud-login-password">
                  <Input
                    id="cloud-login-password"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="The password you chose"
                  />
                </Field>

                {error ? (
                  <div
                    role="alert"
                    className="rounded-sm border border-brand-red/30 bg-brand-red/[0.05] px-3 py-2"
                  >
                    <p className="text-xs text-brand-red">{error}</p>
                    <a
                      href="#/erp/signup"
                      className="mt-1 inline-block text-xs text-primary hover:underline"
                    >
                      Create a free workspace →
                    </a>
                  </div>
                ) : null}

                <Button type="submit" className="w-full" disabled={busy}>
                  <KeyRound className="size-4" />
                  {busy ? 'Signing in…' : 'Sign in'}
                </Button>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                  <a
                    href="#/erp/signup"
                    className="text-xs text-muted-foreground transition-colors hover:text-foreground"
                  >
                    New here? Start a free trial
                    <ArrowRight className="ml-1 inline size-3" />
                  </a>
                  <button
                    type="button"
                    onClick={forgot}
                    className="text-xs text-primary transition-colors hover:underline"
                  >
                    Forgot password?
                  </button>
                </div>
              </form>
            </div>

            <p className="mt-4 text-center text-[11px] leading-relaxed text-muted-foreground">
              Your books are stored against this email. Contact support if you cannot sign in.
            </p>
            <div className="mt-2 flex justify-center gap-4 text-[11px]">
              <a
                href="#/"
                className="text-muted-foreground transition-colors hover:text-foreground"
              >
                Public site
              </a>
            </div>
          </div>
        </main>
      </div>
    </PaperBackground>
  );
}
