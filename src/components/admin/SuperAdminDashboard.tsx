import {
  ArrowUpRight,
  Building2,
  ExternalLink,
  KeyRound,
  LifeBuoy,
  Lock,
  LogOut,
  Megaphone,
  ReceiptText,
  RotateCcw,
  Tags,
  Users,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BrandLockup, Logo } from '@/components/brand/Logo';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { useToast } from '@/components/ui/Toast';
import type { AdminTab } from '@/lib/route';
import { cn } from '@/lib/cn';
import { MARKETING_STUDIO_ENABLED } from '@/lib/features';
import { sealConsolePin, verifyCredential } from '@/lib/credentials';
import { formatCountdown, isAdminSessionLive } from '@/lib/session';
import { formatINR } from '@/lib/money';
import { isValidPin } from '@/lib/validation';
import { navigate } from '@/lib/route';
import { openAdminConsole } from '@/lib/adminWindow';
import { cloudActive } from '@/lib/cloud';
import { createSeedState } from '@/services/seed';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { useToday } from '@/state/useToday';
import { kpis } from '@/state/selectors';
import { AutomationSettingsTab } from './AutomationSettingsTab';
import { CaFirmsTab } from './CaFirmsTab';
import { ClientsDatabaseTab } from './ClientsDatabaseTab';
import { PricingPlansTab } from './PricingPlansTab';
import { SubscriptionsTab } from './SubscriptionsTab';
import { SupportTicketsTab } from './SupportTicketsTab';

const NAV: { tab: AdminTab; label: string; icon: typeof Users; description: string }[] = [
  { tab: 'clients', label: 'Clients & Databases', icon: Users, description: 'Tenant workspaces, credentials and database health.' },
  { tab: 'tickets', label: 'Support tickets', icon: LifeBuoy, description: 'Tickets raised by every account, with the screenshots they attached.' },
  { tab: 'cafirms', label: 'CA firms', icon: Building2, description: 'Chartered accountant practices, the email each one signs in with, and their client firms.' },
  { tab: 'subscriptions', label: 'Subscriptions', icon: ReceiptText, description: 'Billing cycles, due dates, reminders and dispatch history.' },
  { tab: 'pricing', label: 'Plans & Pricing', icon: Tags, description: 'Prices, discounts and trial length applied to the public page.' },
  { tab: 'automation', label: 'Automation', icon: Zap, description: 'Reminder rules, WhatsApp template and lifecycle toggles.' },
];

function SessionClock({
  expiresAt,
  onExpire,
}: {
  expiresAt: number;
  onExpire: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const fired = useRef(false);

  useEffect(() => {
    fired.current = false;
  }, [expiresAt]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (expiresAt <= now && !fired.current) {
      fired.current = true;
      onExpire();
    }
  }, [expiresAt, now, onExpire]);

  return (
    <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
      Session {formatCountdown(expiresAt, now)}
    </p>
  );
}

export function SuperAdminDashboard({ adminTab }: { adminTab: AdminTab }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const today = useToday();

  const [now, setNow] = useState(() => Date.now());
  const [pinOpen, setPinOpen] = useState(false);
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [pinError, setPinError] = useState('');
  const [resetOpen, setResetOpen] = useState(false);
  const lastTouch = useRef(0);
  const expireGuard = useRef(false);

  const session = state.adminSession;
  const live = isAdminSessionLive(session, now);
  const cloud = cloudActive(
    window.location.hostname,
    new URLSearchParams(window.location.search).get('cloud'),
  );

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    expireGuard.current = false;
  }, [session?.expiresAt]);

  const handleExpire = useCallback(() => {
    if (expireGuard.current) return;
    expireGuard.current = true;
    dispatch({ type: 'admin/logout' });
    toast('Console locked after 15 minutes of inactivity', 'error');
  }, [dispatch, toast]);

  useEffect(() => {
    if (!live) {
      dispatch({ type: 'admin/logout' });
    }
  }, [live, dispatch]);

  useEffect(() => {
    if (!live) return;
    const touch = () => {
      const stamp = Date.now();
      if (stamp - lastTouch.current < 30_000) return;
      lastTouch.current = stamp;
      dispatch({ type: 'admin/touch', now: stamp });
    };
    window.addEventListener('pointerdown', touch);
    window.addEventListener('keydown', touch);
    return () => {
      window.removeEventListener('pointerdown', touch);
      window.removeEventListener('keydown', touch);
    };
  }, [live, dispatch]);

  if (!session || !live) return null;

  const active = NAV.find((item) => item.tab === adminTab) ?? NAV[0];
  const metrics = kpis(state, today);

  const lock = () => {
    dispatch({ type: 'admin/logout' });
    toast('Console locked');
  };

  const submitPin = () => {
    setPinError('');
    // J-3 — the PIN is compared against its digest. A four-digit gate is not a secret worth a real
    // key derivation (ten thousand guesses open it) and it is not pretending to be one: what sealing
    // buys is that the number stops being readable in localStorage, in a backup file, or in anything
    // synced to the server, which is the exposure this row was about.
    if (!verifyCredential(currentPin, state.settings.adminPinDigest)) {
      setPinError('Current PIN is incorrect.');
      return;
    }
    if (!isValidPin(newPin)) {
      setPinError('New PIN must be exactly 4 digits.');
      return;
    }
    if (newPin !== confirmPin) {
      setPinError('New PIN and confirmation do not match.');
      return;
    }
    dispatch({ type: 'settings/update', patch: sealConsolePin(newPin) });
    setPinOpen(false);
    setCurrentPin('');
    setNewPin('');
    setConfirmPin('');
    toast('Admin PIN updated', 'success');
  };

  const navLink = (item: (typeof NAV)[number], compact = false) => {
    const Icon = item.icon;
    const isActive = adminTab === item.tab;
    return (
      <a
        key={item.tab}
        href={`#/admin/${item.tab}`}
        aria-current={isActive ? 'page' : undefined}
        className={cn(
          'flex items-center gap-2.5 rounded-sm border-l-2 py-2 text-sm transition-colors',
          compact ? 'whitespace-nowrap px-3 text-xs' : 'px-3.5',
          isActive
            ? 'border-primary bg-card font-medium text-foreground'
            : 'border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground',
        )}
      >
        <Icon className="size-4 shrink-0" />
        {compact ? item.label.split(' ')[0] : item.label}
      </a>
    );
  };

  return (
    <div className="min-h-screen bg-background">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[232px] flex-col border-r border-border bg-sidebar lg:flex">
        <div className="border-b border-border px-4 py-4">
          <a href="#/" aria-label="CloudBills public site" className="inline-block rounded-sm">
            <BrandLockup size={34} wordmarkClassName="text-xl" />
          </a>
          <p className="mt-2 font-mono text-[9px] uppercase tracking-[0.2em] text-muted-foreground">
            {cloud ? 'Super admin · cloud' : 'Super admin · demo'}
          </p>
        </div>

        <nav aria-label="Admin sections" className="flex-1 space-y-0.5 px-2 py-3">
          {NAV.map((item) => navLink(item))}
        </nav>

        <div className="space-y-2 border-t border-border px-3 py-3">
          <SessionClock expiresAt={session.expiresAt} onExpire={handleExpire} />
          <div className="grid grid-cols-2 gap-1.5">
            <Button variant="secondary" size="sm" className="px-2" onClick={lock}>
              <Lock className="size-3.5" />
              Lock
            </Button>
            <Button variant="secondary" size="sm" className="px-2" onClick={() => setPinOpen(true)}>
              <KeyRound className="size-3.5" />
              PIN
            </Button>
          </div>
          {!cloud ? (
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start px-2 text-muted-foreground"
              onClick={() => setResetOpen(true)}
            >
              <RotateCcw className="size-3.5" />
              Reset demo data
            </Button>
          ) : null}
          {MARKETING_STUDIO_ENABLED && (
            <a
              href="#/marketing/overview"
              className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Megaphone className="size-3.5" />
              Marketing studio
            </a>
          )}
          <a
            href="#/"
            className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ArrowUpRight className="size-3.5" />
            View public site
          </a>
          <div className="flex items-center gap-2 px-2 pt-1">
            <Logo size={26} />
            <span className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
              {cloud ? 'Cloud · saved to account' : 'Demo · local data'}
            </span>
          </div>
        </div>
      </aside>

      <div className="lg:pl-[232px]">
        <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur">
          <div className="flex items-center justify-between gap-3 px-4 py-3 lg:hidden">
            <a href="#/" aria-label="CloudBills public site">
              <BrandLockup size={30} wordmarkClassName="text-lg" />
            </a>
            <div className="flex items-center gap-2">
              <SessionClock expiresAt={session.expiresAt} onExpire={handleExpire} />
              <Button variant="secondary" size="sm" onClick={lock} aria-label="Lock console">
                <Lock className="size-3.5" />
              </Button>
            </div>
          </div>
          <nav
            aria-label="Admin sections"
            className="flex gap-1 overflow-x-auto [scrollbar-width:none] lg:hidden [&::-webkit-scrollbar]:hidden"
          >
            {NAV.map((item) => navLink(item, true))}
          </nav>

          <div className="hidden flex-wrap items-center justify-between gap-3 px-6 py-4 lg:flex">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                Super admin
              </p>
              <h1 className="mt-1 font-serif text-2xl leading-tight">{active.label}</h1>
            </div>
            <div className="flex items-center gap-3">
              <SessionClock expiresAt={session.expiresAt} onExpire={handleExpire} />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => openAdminConsole(adminTab)}
                title="Open this console in its own window"
              >
                <ExternalLink className="size-3.5" />
                Pop out
              </Button>
              <a
                href="#/"
                className="inline-flex items-center gap-1.5 rounded-sm border border-border bg-card px-2.5 py-1.5 text-xs transition-colors hover:bg-muted"
              >
                <ArrowUpRight className="size-3.5" />
                View public site
              </a>
              <Button variant="secondary" size="sm" onClick={lock}>
                <LogOut className="size-3.5" />
                Lock
              </Button>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1280px] px-4 py-5 sm:px-6">
          <div className="mb-4 lg:hidden">
            <h1 className="font-serif text-xl leading-tight">{active.label}</h1>
            <p className="mt-1 text-xs text-muted-foreground">{active.description}</p>
          </div>

          <div className="mb-5 grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
            <KpiCard
              label="Active clients"
              value={metrics.activeClients}
              note={`${state.clients.length} workspaces total`}
            />
            <KpiCard label="MRR" value={formatINR(metrics.mrr)} note="Recurring monthly value" />
            <KpiCard label="Due within 7 days" value={metrics.dueSoon} note="Live subscriptions" />
            <KpiCard
              label="Outstanding"
              value={formatINR(metrics.outstanding)}
              note="Pending and overdue"
            />
          </div>

          {adminTab === 'clients' ? <ClientsDatabaseTab today={today} /> : null}
          {adminTab === 'tickets' ? <SupportTicketsTab cloud={cloud} /> : null}
          {adminTab === 'cafirms' ? <CaFirmsTab today={today} /> : null}
          {adminTab === 'subscriptions' ? <SubscriptionsTab today={today} /> : null}
          {adminTab === 'pricing' ? <PricingPlansTab /> : null}
          {adminTab === 'automation' ? <AutomationSettingsTab today={today} /> : null}
        </main>
      </div>

      <Dialog
        open={pinOpen}
        onClose={() => {
          setPinOpen(false);
          setPinError('');
        }}
        title="Change admin PIN"
        description="Used to unlock this demo console."
        size="sm"
        footer={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setPinOpen(false);
                setPinError('');
              }}
            >
              Cancel
            </Button>
            <Button size="sm" onClick={submitPin}>
              Update PIN
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Current PIN" htmlFor="current-pin">
            <Input
              id="current-pin"
              data-autofocus
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={currentPin}
              onChange={(event) => setCurrentPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
              className="font-mono tracking-[0.4em]"
            />
          </Field>
          <Field label="New PIN" htmlFor="new-pin">
            <Input
              id="new-pin"
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={newPin}
              onChange={(event) => setNewPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
              className="font-mono tracking-[0.4em]"
            />
          </Field>
          <Field label="Confirm new PIN" htmlFor="confirm-pin" error={pinError || undefined}>
            <Input
              id="confirm-pin"
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={confirmPin}
              onChange={(event) => setConfirmPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
              className="font-mono tracking-[0.4em]"
            />
          </Field>
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            Stored with this workspace · pick something nobody can guess
          </p>
        </div>
      </Dialog>

      <Dialog
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        title="Reset all demo data?"
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setResetOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                dispatch({ type: 'state/reset', state: createSeedState(today) });
                setResetOpen(false);
                navigate({ area: 'landing' });
                toast('Demo data reseeded', 'success');
              }}
            >
              Reset everything
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-muted-foreground">
          Clients, vouchers, plans, rules and logs return to the seeded demo. Any client you
          created from the ERP signup disappears. This cannot be undone.
        </p>
      </Dialog>
    </div>
  );
}
