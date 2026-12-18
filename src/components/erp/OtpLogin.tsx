import { ArrowRight, KeyRound, RefreshCw, ShieldCheck, Smartphone } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { BrandLockup } from '@/components/brand/Logo';
import { PaperBackground } from '@/components/layout/PaperBackground';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import { DEMO_OTP } from '@/lib/constants';
import { cloudActive } from '@/lib/cloud';
import { credentialOpens, consoleFirmForEmail, findLoginAccount, type LoginAccount } from '@/lib/cafirm';
import { credentialProblems, isSeededCredential } from '@/lib/credentials';
import { isDemoMode } from '@/lib/demo';
import { navigate } from '@/lib/route';
import { toTenDigitMobile } from '@/lib/validation';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { findClientByMobile } from '@/state/selectors';
import { CloudLogin } from './CloudLogin';

export function OtpLogin() {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();

  const [method, setMethod] = useState<'otp' | 'password'>(() =>
    isDemoMode() ? 'otp' : 'password',
  );
  const [mobile, setMobile] = useState('');
  const [stage, setStage] = useState<'mobile' | 'otp' | 'change'>('mobile');
  // J-3 — the account that just proved the issued password, held here so the change form can write
  // the new digest without the typed secret ever reaching the store.
  const [pending, setPending] = useState<LoginAccount | null>(null);
  // The same change-password stage serves a firm whose console password was issued rather than chosen.
  const [pendingFirm, setPendingFirm] = useState<string | null>(null);
  const [nextPassword, setNextPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [targetId, setTargetId] = useState<string | null>(null);
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [resendIn, setResendIn] = useState(0);
  const boxes = useRef<(HTMLInputElement | null)[]>([]);

  const target = targetId ? state.clients.find((client) => client.id === targetId) : undefined;
  const cloud = cloudActive(window.location.hostname, new URLSearchParams(window.location.search).get('cloud'));
  const demo = isDemoMode();

  useEffect(() => {
    if (stage !== 'otp' || resendIn <= 0) return;
    const timer = window.setTimeout(() => setResendIn((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [stage, resendIn]);

  useEffect(() => {
    if (stage === 'otp') {
      window.setTimeout(() => boxes.current[0]?.focus(), 80);
    }
  }, [stage]);

  const reset = () => {
    setStage('mobile');
    setTargetId(null);
    setDigits(['', '', '', '', '', '']);
    setPending(null);
    setPendingFirm(null);
    setNextPassword('');
    setConfirmPassword('');
    setError('');
  };

  const openWorkspace = (account: LoginAccount, changed: boolean) => {
    dispatch({
      type: 'erp/login',
      clientId: account.client.id,
      impersonatedByAdmin: false,
    });
    navigate({ area: 'erp', erpScreen: 'dashboard' });
    toast(
      `Signed in to ${account.client.businessName}${
        account.user ? ` as ${account.user.name}` : ''
      }${changed ? ' · password updated' : ''}`,
      'success',
    );
  };

  const openConsole = (firmId: string, firmName: string, changed: boolean) => {
    // The console is this account's destination, so a day book left open from an earlier visit is
    // closed on the way in. Otherwise the next reload of the sign-in door bounces the practice back
    // into a client it was never asking for.
    dispatch({ type: 'erp/logout' });
    dispatch({ type: 'cafirm/login', caFirmId: firmId, now: Date.now() });
    navigate({ area: 'firm', firmTab: 'overview' });
    toast(
      `Signed in to ${firmName}${changed ? ' · password updated' : ''}`,
      'success',
    );
  };

  const submitNewPassword = () => {
    setError('');
    if (pendingFirm) {
      const firm = state.caFirms.find((candidate) => candidate.id === pendingFirm);
      if (!firm) return;
      const problems = credentialProblems(nextPassword, firm.loginId);
      if (problems.length > 0) {
        setError(`New password: ${problems.join(' ')}`);
        return;
      }
      if (nextPassword !== confirmPassword) {
        setError('The two passwords do not match.');
        return;
      }
      dispatch({ type: 'cafirm/credentialChange', id: firm.id, password: nextPassword });
      setNextPassword('');
      setConfirmPassword('');
      setPendingFirm(null);
      openConsole(firm.id, firm.name, true);
      return;
    }
    if (!pending) return;
    const loginIdForRule = pending.user?.loginId ?? pending.client.credentials.portalId;
    const problems = credentialProblems(nextPassword, loginIdForRule);
    if (problems.length > 0) {
      setError(`New password: ${problems.join(' ')}`);
      return;
    }
    if (nextPassword !== confirmPassword) {
      setError('The two passwords do not match.');
      return;
    }
    dispatch({
      type: 'credential/change',
      clientId: pending.client.id,
      ...(pending.user ? { userId: pending.user.id } : {}),
      password: nextPassword,
      actor: 'Owner',
    });
    setNextPassword('');
    setConfirmPassword('');
    openWorkspace(pending, true);
  };

  const signInWithCredentials = () => {
    setError('');
    if (!loginId.trim()) {
      setError('Enter your email or user ID.');
      return;
    }
    if (!password) {
      setError('Enter the password for this account.');
      return;
    }
    // A practice is identified by the email on its firm record. On a cloud host this screen is
    // replaced by CloudLogin, which opens the console with the account password; here the digest on
    // the firm record is the only secret behind it, so this form still checks that.
    const firm = consoleFirmForEmail(state.caFirms, loginId);
    if (firm) {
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
        setPendingFirm(firm.id);
        setPassword('');
        setStage('change');
        return;
      }
      openConsole(firm.id, firm.name, false);
      return;
    }

    const account = findLoginAccount(state.clients, loginId);
    if (!account) {
      setError('No account found for that email or user ID.');
      return;
    }
    if (!account.client.isActive) {
      setError('This workspace is paused by CloudBills. Ask your CA firm to reactivate it.');
      return;
    }
    // J-3 — the stored value is a digest, so the typed password is compared by verifyCredential
    // inside credentialOpens. There is no longer a string to be equal to.
    const record = account.user ? account.user : account.client.credentials;
    const accountLoginId = account.user?.loginId ?? account.client.credentials.portalId;
    if (!isDemoMode() && isSeededCredential(record, accountLoginId)) {
      setError(
        'This is a seeded demo login and is disabled on this deployment. Ask your CA firm to issue a real password.',
      );
      return;
    }
    if (!credentialOpens(record, password)) {
      setError('Incorrect password for this user ID.');
      setPassword('');
      return;
    }
    if (record.mustChangePassword) {
      setPending(account);
      setStage('change');
      setPassword('');
      return;
    }
    openWorkspace(account, false);
  };

  const continueWithMobile = () => {
    setError('');
    const ten = toTenDigitMobile(mobile);
    if (!ten) {
      setError('Enter a valid 10-digit Indian mobile number.');
      return;
    }
    const client = findClientByMobile(state, ten);
    if (!client) {
      setError('No workspace found for this number. Create one with the free trial.');
      return;
    }
    if (!client.isActive) {
      setError('This workspace is paused by CloudBills. Reactivate it from the admin console.');
      return;
    }
    setMobile(ten);
    setTargetId(client.id);
    setStage('otp');
    setDigits(['', '', '', '', '', '']);
    setResendIn(30);
  };

  const verify = (code: string) => {
    if (isDemoMode() && code === DEMO_OTP) {
      if (!target) return;
      dispatch({ type: 'erp/login', clientId: target.id, impersonatedByAdmin: false });
      navigate({ area: 'erp', erpScreen: 'dashboard' });
      toast(`Signed in to ${target.businessName}`, 'success');
      return;
    }
    setError(
      isDemoMode()
        ? 'That OTP is not valid. Request a fresh code.'
        : 'One-time passcodes are not configured on this deployment. Sign in with the user ID and password issued by your CA firm.',
    );
    setDigits(['', '', '', '', '', '']);
    boxes.current[0]?.focus();
  };

  useEffect(() => {
    const code = digits.join('');
    if (stage !== 'otp' || code.length !== 6) return;
    const timer = window.setTimeout(() => verify(code), 150);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [digits, stage]);

  const setDigit = (index: number, raw: string) => {
    const value = raw.replace(/\D/g, '');
    if (!value) {
      setDigits((previous) => previous.map((digit, position) => (position === index ? '' : digit)));
      return;
    }
    setError('');
    setDigits((previous) =>
      previous.map((digit, position) =>
        position === index ? value.slice(-1) : digit,
      ),
    );
    if (index < 5) boxes.current[index + 1]?.focus();
  };

  const handlePaste = (text: string) => {
    const clean = text.replace(/\D/g, '').slice(0, 6);
    if (!clean) return;
    const next = Array.from({ length: 6 }, (_, index) => clean[index] ?? '');
    setDigits(next);
    boxes.current[Math.min(clean.length, 6) - 1]?.focus();
  };

  // On the deployed site the account itself is the only identity: one email, one
  // password, one workspace. The local portal-ID form stays for the offline demo.
  if (cloud) return <CloudLogin />;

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
              Client ERP{demo ? ' · demo workspace' : ''}
            </p>
            <p className="mt-4 max-w-[14ch] font-serif text-5xl leading-[1.03] tracking-[-0.025em]">
              Open the day book.
            </p>
            <p className="mt-5 max-w-[42ch] text-base leading-relaxed text-muted-foreground">
              Sign in with your email or the registered mobile number. Vouchers post to the
              day book and ledgers immediately, with CGST/SGST split on intra-state supply.
            </p>
            <dl className="mt-8 grid max-w-md grid-cols-3 divide-x divide-border border-y border-border">
              {[
                ['Vouchers', String(state.erpData['cl-sunrise']?.vouchers.length ?? 12)],
                ['Day book', 'Live'],
                ['Data', cloud ? 'Cloud' : 'Local'],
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
              sign in with the email you signed up with
              <br />
              or the mobile number on the account
            </p>
          </div>

          <div className="mx-auto w-full max-w-md">
            <div className="rounded-sm border border-border bg-card p-6 shadow-sm">
              <span className="inline-flex size-9 items-center justify-center rounded-sm bg-primary/10 text-primary">
                {stage === 'mobile' ? (
                  <Smartphone className="size-4" />
                ) : (
                  <ShieldCheck className="size-4" />
                )}
              </span>
              <h1 className="mt-4 font-serif text-2xl leading-tight">
                {stage === 'otp'
                  ? 'Enter the OTP'
                  : stage === 'change'
                    ? 'Choose your own password'
                    : 'Client sign in'}
              </h1>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {stage === 'otp'
                  ? `Sent to +91 ${target?.mobile ?? mobile} · ${target?.businessName ?? ''}`
                  : stage === 'change'
                    ? 'The issued password opens the door once. After this it belongs to you.'
                    : demo
                      ? 'Use the mobile OTP, or the email or user ID and password for this workspace.'
                      : 'Use the email you signed up with, or the user ID issued by your firm.'}
              </p>

              {stage === 'mobile' && demo ? (
                <SegmentedControl
                  ariaLabel="Sign-in method"
                  className="mt-4"
                  value={method}
                  onChange={(id) => {
                    setMethod(id as 'otp' | 'password');
                    setError('');
                  }}
                  items={[
                    { id: 'otp', label: 'Mobile OTP' },
                    { id: 'password', label: 'User ID' },
                  ]}
                />
              ) : null}

              {stage === 'mobile' ? (
                demo && method === 'otp' ? (
                <form
                  className="mt-4 space-y-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    continueWithMobile();
                  }}
                >
                  <Field label="Registered mobile" htmlFor="login-mobile">
                    <div className="flex items-center">
                      <span className="flex h-10 items-center rounded-l-sm border border-r-0 border-border bg-muted/60 px-3 font-mono text-xs text-muted-foreground">
                        +91
                      </span>
                      <input
                        id="login-mobile"
                        autoFocus
                        inputMode="numeric"
                        autoComplete="tel"
                        maxLength={10}
                        value={mobile}
                        onChange={(event) =>
                          setMobile(event.target.value.replace(/\D/g, '').slice(0, 10))
                        }
                        placeholder="98765 43210"
                        className="h-10 w-full rounded-r-sm border border-border bg-card px-3 font-mono text-sm tabular-nums text-foreground placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:outline-none"
                      />
                    </div>
                  </Field>

                  {error ? (
                    <div role="alert" className="rounded-sm border border-brand-red/30 bg-brand-red/[0.05] px-3 py-2">
                      <p className="text-xs text-brand-red">{error}</p>
                      {error.startsWith('No workspace') ? (
                        <a href="#/erp/signup" className="mt-1 inline-block text-xs text-primary hover:underline">
                          Create a workspace with the trial →
                        </a>
                      ) : null}
                    </div>
                  ) : null}

                  <Button type="submit" className="w-full">
                    Continue
                    <ArrowRight className="size-4" />
                  </Button>

                  <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
                    <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                      OTP sent to your mobile
                    </p>
                    <a
                      href="#/erp/signup"
                      className="text-xs text-muted-foreground transition-colors hover:text-foreground"
                    >
                      Start a trial
                    </a>
                  </div>
                </form>
                ) : (
                <form
                  className="mt-4 space-y-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    signInWithCredentials();
                  }}
                >
                  <Field label="Email or user ID" htmlFor="login-user-id">
                    <Input
                      id="login-user-id"
                      autoFocus
                      autoComplete="username"
                      value={loginId}
                      onChange={(event) => setLoginId(event.target.value)}
                      placeholder="you@business.in"
                      className="font-mono"
                    />
                  </Field>
                  <Field label="Password" htmlFor="login-password">
                    <Input
                      id="login-password"
                      type="password"
                      autoComplete="current-password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      placeholder="Your password"
                    />
                  </Field>

                  {error ? (
                    <p role="alert" className="text-xs text-brand-red">
                      {error}
                    </p>
                  ) : null}

                  <Button type="submit" className="w-full">
                    <KeyRound className="size-4" />
                    Sign in
                  </Button>

                  <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
                    <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                      Signed up here? Use your email
                    </p>
                    <p className="text-xs text-muted-foreground">
                      CA firm? Use the email on your firm record
                    </p>
                  </div>
                </form>
                )
              ) : stage === 'change' ? (
                <form
                  className="mt-4 space-y-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    submitNewPassword();
                  }}
                >
                  <div className="rounded-sm border border-brand-amber/40 bg-brand-amber/[0.07] px-3 py-2">
                    <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-brand-amber">
                      Issued password in use
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {pendingFirm
                        ? 'This console password was issued to the practice. Set the one your partners will remember before the console opens.'
                        : pending?.user
                          ? `The password for ${pending.user.loginId} was issued by your CA firm, not chosen by you. Set your own before the books open.`
                          : `The portal password for ${pending?.client.credentials.portalId} was issued to you. Set your own before the books open.`}
                    </p>
                  </div>
                  <Field label="New password" htmlFor="login-new-password">
                    <Input
                      id="login-new-password"
                      type="password"
                      autoFocus
                      autoComplete="new-password"
                      value={nextPassword}
                      onChange={(event) => setNextPassword(event.target.value)}
                      placeholder="8+ characters, mixed case and a digit"
                    />
                  </Field>
                  <Field label="Repeat it" htmlFor="login-confirm-password">
                    <Input
                      id="login-confirm-password"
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
                    Save password and sign in
                  </Button>

                  <button
                    type="button"
                    onClick={reset}
                    className="text-xs text-muted-foreground transition-colors hover:text-foreground"
                  >
                    Back to sign in
                  </button>
                </form>
              ) : (
                <div className="mt-5 space-y-4">
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                      6-digit code
                    </p>
                    <div className="mt-1.5 flex gap-1.5" onPaste={(event) => {
                      event.preventDefault();
                      handlePaste(event.clipboardData.getData('text'));
                    }}>
                      {digits.map((digit, index) => (
                        <input
                          key={index}
                          ref={(element) => {
                            boxes.current[index] = element;
                          }}
                          value={digit}
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={1}
                          aria-label={`OTP digit ${index + 1}`}
                          onChange={(event) => setDigit(index, event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Backspace' && !digits[index] && index > 0) {
                              event.preventDefault();
                              setDigits((previous) =>
                                previous.map((value, position) =>
                                  position === index - 1 ? '' : value,
                                ),
                              );
                              boxes.current[index - 1]?.focus();
                            }
                            if (event.key === 'ArrowLeft' && index > 0) {
                              boxes.current[index - 1]?.focus();
                            }
                            if (event.key === 'ArrowRight' && index < 5) {
                              boxes.current[index + 1]?.focus();
                            }
                          }}
                          className="h-12 w-full rounded-sm border border-border bg-card text-center font-mono text-lg tabular-nums focus-visible:border-primary focus-visible:outline-none"
                        />
                      ))}
                    </div>
                  </div>

                  <div className="rounded-sm border border-border bg-muted/50 px-3 py-2">
                    <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                      {demo ? 'Enter the 6-digit code' : 'One-time passcodes are not configured here'}
                    </p>
                    {demo ? (
                      <button
                        type="button"
                        onClick={() => {
                          setDigits(DEMO_OTP.split(''));
                          setError('');
                        }}
                        className="mt-1 text-xs text-primary hover:underline"
                      >
                        Autofill code
                      </button>
                    ) : null}
                  </div>

                  {error ? (
                    <p role="alert" className="text-xs text-brand-red">
                      {error}
                    </p>
                  ) : null}

                  <Button
                    className="w-full"
                    disabled={digits.join('').length !== 6}
                    onClick={() => verify(digits.join(''))}
                  >
                    Verify and open day book
                    <ArrowRight className="size-4" />
                  </Button>

                  <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
                    <button
                      type="button"
                      onClick={reset}
                      className="text-xs text-muted-foreground transition-colors hover:text-foreground"
                    >
                      Change number
                    </button>
                    <button
                      type="button"
                      disabled={resendIn > 0}
                      onClick={() => {
                        if (!demo) {
                          setError(
                            'One-time passcodes are not configured on this deployment. Sign in with the user ID and password issued by your CA firm.',
                          );
                          return;
                        }
                        setDigits(['', '', '', '', '', '']);
                        setError('');
                        setResendIn(30);
                        toast('Demo OTP re-sent');
                        boxes.current[0]?.focus();
                      }}
                      className={cn(
                        'inline-flex items-center gap-1.5 text-xs transition-colors',
                        resendIn > 0
                          ? 'text-muted-foreground'
                          : 'text-primary hover:underline',
                      )}
                    >
                      <RefreshCw className={cn('size-3', resendIn > 0 && 'opacity-50')} />
                      {resendIn > 0 ? `Resend in ${resendIn}s` : 'Resend OTP'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <p className="mt-4 text-center text-[11px] leading-relaxed text-muted-foreground">
              {demo
                ? 'Demo authentication only. The OTP is fixed and data lives in this browser.'
                : 'Use the email and password you signed up with. Contact support if you cannot sign in.'}
            </p>
            <div className="mt-2 flex justify-center gap-4 text-[11px]">
              <a
                href="#/erp/signup"
                className="text-muted-foreground transition-colors hover:text-foreground"
              >
                Start a free trial
              </a>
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
