import { ArrowRight, Check, Eye, EyeOff, Dices, LoaderCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { BrandLockup } from '@/components/brand/Logo';
import { PaperBackground } from '@/components/layout/PaperBackground';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { useToast } from '@/components/ui/Toast';
import type { BillingCycle, PlanTier } from '@/types/admin';
import type { PersistedState } from '@/types/state';
import { emptyDataset } from '@/lib/dataset';
import { cloudActive, cloudMessage } from '@/lib/cloud';
import { formatINR } from '@/lib/money';
import { navigate } from '@/lib/route';
import { INDIAN_STATES } from '@/lib/states';
import { isValidEmail, isValidGstin, toTenDigitMobile } from '@/lib/validation';
import { credentialProblems, newCredentialSecret } from '@/lib/credentials';
import { createTenantClient } from '@/services/adminService';
import { cloudLogin, cloudPush, cloudRegister, cloudWorkspace } from '@/services/cloud';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { useToday } from '@/state/useToday';

interface Errors {
  businessName?: string;
  ownerName?: string;
  mobile?: string;
  email?: string;
  gstin?: string;
  portalPassword?: string;
}

export function SignupForm() {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const today = useToday();

  const [businessName, setBusinessName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [gstin, setGstin] = useState('');
  const [stateCode, setStateCode] = useState('27');
  // J-3 — the workspace used to mint a portal password the signer-upper never saw, so the password
  // branch of the login screen could not be used by anyone. It is typed here, shown while typed,
  // digested by createTenantClient, and never written to storage.
  const [portalPassword, setPortalPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [tier, setTier] = useState<PlanTier>(
    state.plans[0].tier,
  );
  const [cycle, setCycle] = useState<BillingCycle>(
    state.plans[0].defaultCycle,
  );
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  const cloud = useMemo(
    () =>
      typeof window !== 'undefined' &&
      cloudActive(
        window.location.hostname,
        new URLSearchParams(window.location.search).get('cloud'),
      ),
    [],
  );

  const plan = useMemo(
    () => state.plans.find((entry) => entry.tier === tier) ?? state.plans[0],
    [state.plans, tier],
  );

  const price = cycle === 'yearly' ? plan.yearlyPrice : plan.monthlyPrice;

  const submit = async () => {
    const next: Errors = {};
    if (!businessName.trim()) next.businessName = 'Business name is required.';
    if (!ownerName.trim()) next.ownerName = 'Owner name is required.';

    const ten = toTenDigitMobile(mobile);
    if (!ten) {
      next.mobile = 'Enter a valid 10-digit Indian mobile number.';
    } else if (!cloud && state.clients.some((client) => client.mobile === ten)) {
      next.mobile = 'This mobile already has a workspace. Sign in instead.';
    }

    if (!isValidEmail(email)) next.email = 'Enter a valid email address.';
    if (gstin.trim() && !isValidGstin(gstin)) {
      next.gstin = 'GSTIN must look like 27AABCS1429B1Z1.';
    }
    const passwordProblems = credentialProblems(portalPassword);
    if (cloud && portalPassword.length < 12) {
      passwordProblems.unshift('At least 12 characters for the cloud account.');
    }
    if (passwordProblems.length > 0) {
      next.portalPassword = `Password needs ${passwordProblems.join(' ')}`;
    }

    setErrors(next);
    setFormError('');
    if (Object.keys(next).length > 0 || !ten) return;

    if (!cloud) {
      const client = createTenantClient({
        businessName,
        ownerName,
        mobile: ten,
        email,
        gstin,
        stateCode,
        plan,
        billingCycle: cycle,
        trialDays: state.trialDays,
        existingClientCount: state.clients.length,
        today,
        portalPassword,
      });

      dispatch({ type: 'client/create', client, dataset: emptyDataset(today) });
      dispatch({ type: 'erp/login', clientId: client.id, impersonatedByAdmin: false });
      toast(`${client.businessName} created · trial started`, 'success');
      navigate({ area: 'erp', erpScreen: 'dashboard' });
      return;
    }

    // One form, one account: the email and password typed here become the cloud
    // account and the portal credential, so the user never receives a second ID.
    const account = email.trim().toLowerCase();
    setBusy(true);
    const registered = await cloudRegister(account, portalPassword, account);
    if (!registered.ok) {
      setBusy(false);
      setFormError(cloudMessage(registered.error ?? 'unknown'));
      return;
    }

    const login = await cloudLogin(account, portalPassword);
    if (!login.ok) {
      setBusy(false);
      setFormError(
        login.error === 'invalid_credentials'
          ? 'An account already exists for this email with a different password. Sign in instead.'
          : cloudMessage(login.error ?? 'unknown'),
      );
      return;
    }

    const remote = await cloudWorkspace();
    if (!remote.ok && remote.error !== 'no_workspace') {
      setBusy(false);
      setFormError(cloudMessage(remote.error ?? 'unknown'));
      return;
    }

    const existing = remote.ok && remote.data ? remote.data : null;
    const alreadyThere = existing?.clients.find(
      (entry) => (entry.email ?? '').trim().toLowerCase() === account,
    );
    if (alreadyThere && existing) {
      dispatch({ type: 'state/replace', state: existing });
      dispatch({ type: 'erp/login', clientId: alreadyThere.id, impersonatedByAdmin: false });
      window.dispatchEvent(
        new CustomEvent('nexora:cloud-session', {
          detail: {
            account,
            version: remote.version,
            savedAt: new Date().toISOString(),
          },
        }),
      );
      setBusy(false);
      toast(`Signed in to ${alreadyThere.businessName}`, 'success');
      navigate({ area: 'erp', erpScreen: 'dashboard' });
      return;
    }

    // A brand-new account starts with just the company it registered, not the demo
    // tenants that ship in the local build.
    const base: PersistedState = existing ?? {
      ...state,
      clients: [],
      caFirms: [],
      companyGroups: [],
      erpData: {},
      erpSession: null,
      adminSession: null,
      caFirmSession: null,
      impersonation: null,
      invoices: [],
      paymentMethods: [],
      billingEvents: [],
      tickets: [],
      reminderLogs: [],
    };

    const client = createTenantClient({
      businessName,
      ownerName,
      mobile: ten,
      email: account,
      gstin,
      stateCode,
      plan,
      billingCycle: cycle,
      trialDays: state.trialDays,
      existingClientCount: base.clients.length,
      today,
      portalPassword,
    });
    const nextState: PersistedState = {
      ...base,
      clients: [...base.clients, client],
      erpData: { ...base.erpData, [client.id]: emptyDataset(today) },
      erpSession: { clientId: client.id, impersonatedByAdmin: false },
    };

    const pushed = await cloudPush(existing ? remote.version : 0, nextState);
    if (!pushed.ok || !pushed.data) {
      setBusy(false);
      setFormError(cloudMessage(pushed.error ?? 'unknown'));
      return;
    }

    dispatch({ type: 'state/replace', state: nextState });
    window.dispatchEvent(
      new CustomEvent('nexora:cloud-session', {
        detail: {
          account,
          version: pushed.data.version,
          savedAt: pushed.data.updatedAt,
          welcome: true,
        },
      }),
    );
    setBusy(false);
    toast(`${client.businessName} created · trial started`, 'success');
    navigate({ area: 'erp', erpScreen: 'dashboard' });
  };

  return (
    <PaperBackground>
      <div className="mx-auto flex min-h-screen w-full max-w-[1180px] flex-col px-5">
        <div className="flex items-center justify-between py-5">
          <a href="#/" aria-label="Nexora Books home" className="rounded-sm">
            <BrandLockup size={26} wordmarkClassName="text-lg" />
          </a>
          <a
            href="#/erp"
            className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground transition-colors hover:text-foreground"
          >
            Client sign in
          </a>
        </div>

        <div className="grid flex-1 items-start gap-8 pb-16 pt-4 lg:grid-cols-[1fr_20rem]">
          <div className="rounded-sm border border-border bg-card">
            <div className="border-b border-border px-5 py-4">
              <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
                Free trial
              </p>
              <h1 className="mt-2 font-serif text-2xl leading-tight">
                Start {state.trialDays} days on Nexora Books.
              </h1>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {cloud
                  ? 'No card. The email and password below become your sign-in — one account, on every device.'
                  : 'No card. A demo workspace is created immediately with local data.'}
              </p>
            </div>

            <form
              className="space-y-4 px-5 py-4"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Business name" htmlFor="signup-business" error={errors.businessName}>
                  <Input
                    id="signup-business"
                    autoFocus
                    value={businessName}
                    onChange={(event) => setBusinessName(event.target.value)}
                    placeholder="Sunrise Traders"
                  />
                </Field>
                <Field label="Owner name" htmlFor="signup-owner" error={errors.ownerName}>
                  <Input
                    id="signup-owner"
                    value={ownerName}
                    onChange={(event) => setOwnerName(event.target.value)}
                    placeholder="Rakesh Murthy"
                  />
                </Field>
                <Field label="Mobile" htmlFor="signup-mobile" error={errors.mobile}>
                  <div className="flex items-center">
                    <span className="flex h-10 items-center rounded-l-sm border border-r-0 border-border bg-muted/60 px-3 font-mono text-xs text-muted-foreground">
                      +91
                    </span>
                    <input
                      id="signup-mobile"
                      inputMode="numeric"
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
                <Field label="Email" htmlFor="signup-email" error={errors.email}>
                  <Input
                    id="signup-email"
                    type="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="accounts@business.in"
                  />
                </Field>
                <Field
                  label="Password"
                  htmlFor="signup-password"
                  error={errors.portalPassword}
                  hint={
                    cloud
                      ? '12+ characters, upper and lower case and a digit. This is your sign-in password.'
                      : '8+ characters, upper and lower case and a digit. You can sign in with this or with an OTP.'
                  }
                  className="sm:col-span-2"
                >
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <Input
                        id="signup-password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={portalPassword}
                        onChange={(event) => setPortalPassword(event.target.value)}
                        placeholder="Choose a password"
                        className="pr-10 font-mono text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((previous) => !previous)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
                      >
                        {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                      </button>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setPortalPassword(newCredentialSecret());
                        setShowPassword(true);
                      }}
                    >
                      <Dices className="size-3.5" />
                      Suggest
                    </Button>
                  </div>
                </Field>
                <Field
                  label="GSTIN (optional)"
                  htmlFor="signup-gstin"
                  error={errors.gstin}
                  hint="Unregistered businesses can leave this blank."
                >
                  <Input
                    id="signup-gstin"
                    value={gstin}
                    onChange={(event) => {
                      const value = event.target.value.toUpperCase().slice(0, 15);
                      setGstin(value);
                      if (isValidGstin(value)) setStateCode(value.slice(0, 2));
                    }}
                    placeholder="27AABCS1429B1Z1"
                    className="font-mono text-xs uppercase"
                  />
                </Field>
                <Field label="Place of supply · state" htmlFor="signup-state">
                  <Select
                    id="signup-state"
                    value={stateCode}
                    onChange={(event) => setStateCode(event.target.value)}
                  >
                    {INDIAN_STATES.map((entry) => (
                      <option key={entry.code} value={entry.code}>
                        {entry.code} — {entry.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Plan" htmlFor="signup-plan">
                  <Select
                    id="signup-plan"
                    value={tier}
                    onChange={(event) => {
                      const nextTier = event.target.value as PlanTier;
                      setTier(nextTier);
                      const nextPlan = state.plans.find((entry) => entry.tier === nextTier);
                      if (nextPlan) setCycle(nextPlan.defaultCycle);
                    }}
                  >
                    {state.plans.map((entry) => (
                      <option key={entry.tier} value={entry.tier}>
                        {entry.name} · {formatINR(entry.monthlyPrice)}/mo
                      </option>
                    ))}
                  </Select>
                </Field>
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                    Billing cycle
                  </p>
                  <SegmentedControl
                    ariaLabel="Billing cycle"
                    className="mt-1.5"
                    value={cycle}
                    onChange={(id) => setCycle(id as BillingCycle)}
                    items={[
                      { id: 'monthly', label: 'Monthly' },
                      { id: 'yearly', label: 'Yearly' },
                    ]}
                  />
                </div>
              </div>

              {formError ? (
                <div
                  role="alert"
                  className="rounded-sm border border-brand-red/30 bg-brand-red/[0.05] px-3 py-2"
                >
                  <p className="text-xs text-brand-red">{formError}</p>
                  <a
                    href="#/erp/login"
                    className="mt-1 inline-block text-xs text-primary hover:underline"
                  >
                    Sign in to an existing account →
                  </a>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                <p className="text-xs text-muted-foreground">
                  {state.trialDays}-day trial, then{' '}
                  <span className="font-mono text-foreground">{formatINR(price)}</span> /{' '}
                  {cycle === 'yearly' ? 'year' : 'month'} on {plan.name}.
                </p>
                <Button type="submit" disabled={busy}>
                  {busy ? <LoaderCircle className="size-4 animate-spin" /> : null}
                  {busy ? 'Creating workspace…' : 'Create workspace'}
                  {!busy ? <ArrowRight className="size-4" /> : null}
                </Button>
              </div>
            </form>
          </div>

          <aside className="space-y-4">
            <div className="rounded-sm border border-border bg-card p-5">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-primary">
                What opens
              </p>
              <ul className="mt-3 space-y-2 text-xs leading-relaxed text-muted-foreground">
                {[
                  'Day book with GST vouchers',
                  'Ledger balances with drill-down',
                  'Trial banner and payment reminder',
                  'Admin-visible tenant workspace',
                ].map((item) => (
                  <li key={item} className="flex gap-2">
                    <Check className="mt-0.5 size-3 shrink-0 text-primary" />
                    {item}
                  </li>
                ))}
              </ul>
              <div className="mt-4 border-t border-border pt-3">
                <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
                  {cloud ? 'Account' : 'Demo'}
                </p>
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  {cloud
                    ? 'The email and password are your account. The workspace is saved to it as soon as you continue.'
                    : 'Credentials and data stay in this browser. Nothing is sent to a server.'}
                </p>
              </div>
            </div>
            <a
              href="#/erp"
              className="block rounded-sm border border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              Already onboarded? Sign in →
            </a>
          </aside>
        </div>
      </div>
    </PaperBackground>
  );
}
