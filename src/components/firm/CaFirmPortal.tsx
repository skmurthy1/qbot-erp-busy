import {
  ArrowUpRight,
  Building2,
  DatabaseBackup,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BrandLockup, Logo } from '@/components/brand/Logo';
import { PaperBackground } from '@/components/layout/PaperBackground';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import type { Route } from '@/lib/route';
import { cn } from '@/lib/cn';
import { isDemoMode } from '@/lib/demo';
import { formatCountdown, isAdminSessionLive } from '@/lib/session';
import { navigate } from '@/lib/route';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { useToday } from '@/state/useToday';
import { FirmClients } from './FirmClients';
import { FirmBackup } from './FirmBackup';
import { FirmOverview } from './FirmOverview';
import { FirmUsers } from './FirmUsers';

const NAV: { tab: 'overview' | 'clients' | 'users' | 'backup'; label: string; icon: typeof Users }[] = [
  { tab: 'overview', label: 'Overview', icon: LayoutDashboard },
  { tab: 'clients', label: 'Client firms', icon: Building2 },
  { tab: 'backup', label: 'Data & backup', icon: DatabaseBackup },
  { tab: 'users', label: 'Users & access', icon: Users },
];

/**
 * The console has no door of its own: the email on the firm record is the practice's CloudBills
 * address, so signing in there decides the destination. This card only says where to go.
 */
function ConsoleDoor() {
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

        <main className="flex flex-1 items-center justify-center pb-16">
          <div className="w-full max-w-md rounded-sm border border-border bg-card p-6 shadow-sm">
            <span className="inline-flex size-9 items-center justify-center rounded-sm bg-primary/10 text-primary">
              <Building2 className="size-4" />
            </span>
            <h1 className="mt-4 font-serif text-2xl leading-tight">CA firm console</h1>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
              Sign in with the email written on your firm record. The console opens in place of
              the books, with the same password as your CloudBills account.
            </p>
            <Button
              className="mt-5 w-full"
              onClick={() => navigate({ area: 'erp', erpScreen: 'login' })}
            >
              <KeyRound className="size-4" />
              Sign in to open the console
            </Button>
            <p className="mt-3 text-center text-[11px] leading-relaxed text-muted-foreground">
              A client signing in at the same form opens their own books.
            </p>
          </div>
        </main>
      </div>
    </PaperBackground>
  );
}

function SessionClock({ expiresAt, onExpire }: { expiresAt: number; onExpire: () => void }) {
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

export function CaFirmPortal({ route }: { route: Route }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const today = useToday();

  const [now, setNow] = useState(() => Date.now());
  const lastTouch = useRef(0);
  const expireGuard = useRef(false);

  const session = state.caFirmSession;
  const demo = isDemoMode();
  const firm = session ? state.caFirms.find((candidate) => candidate.id === session.caFirmId) : undefined;
  const live = isAdminSessionLive(session, now);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    expireGuard.current = false;
  }, [session?.expiresAt]);

  const signOut = useCallback(() => {
    dispatch({ type: 'cafirm/logout' });
    // The console session and the cloud account must end together, or a reload or the
    // door's sign-in link restores the console automatically from the live cloud session.
    window.dispatchEvent(new Event('nexora:cloud-signout'));
    toast('Signed out of the CA console');
    navigate({ area: 'firm', firmTab: 'overview' });
  }, [dispatch, toast]);

  const handleExpire = useCallback(() => {
    if (expireGuard.current) return;
    expireGuard.current = true;
    dispatch({ type: 'cafirm/logout' });
    toast('CA console locked after 15 minutes of inactivity', 'error');
  }, [dispatch, toast]);

  useEffect(() => {
    if (!live) return;
    const touch = () => {
      const stamp = Date.now();
      if (stamp - lastTouch.current < 30_000) return;
      lastTouch.current = stamp;
      dispatch({ type: 'cafirm/touch', now: stamp });
    };
    window.addEventListener('pointerdown', touch);
    window.addEventListener('keydown', touch);
    return () => {
      window.removeEventListener('pointerdown', touch);
      window.removeEventListener('keydown', touch);
    };
  }, [live, dispatch]);

  if (!session || !live) return <ConsoleDoor />;

  if (!firm || !firm.active) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="w-full max-w-md rounded-sm border border-border bg-card p-6 shadow-sm">
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-brand-red">
            CA firm paused
          </p>
          <h1 className="mt-2 font-serif text-2xl leading-tight">
            {firm?.name ?? 'CA firm'}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            CloudBills has paused this CA firm account. Client books stay intact; contact
            support to reactivate the console.
          </p>
          <div className="mt-5 flex gap-2">
            <Button onClick={signOut}>Sign out</Button>
            <a
              href="#/"
              className="inline-flex h-10 items-center rounded-sm border border-border bg-card px-4 text-sm transition-colors hover:bg-muted"
            >
              Public site
            </a>
          </div>
        </div>
      </div>
    );
  }

  const activeTab = NAV.find((item) => item.tab === route.firmTab) ?? NAV[0];

  const navLink = (item: (typeof NAV)[number]) => {
    const Icon = item.icon;
    const active = route.firmTab === item.tab;
    return (
      <a
        key={item.tab}
        href={`#/firm/${item.tab}`}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'flex shrink-0 items-center gap-2 whitespace-nowrap rounded-sm px-3 py-2 text-sm transition-colors',
          active
            ? 'bg-card font-medium text-foreground shadow-sm'
            : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
        )}
      >
        <Icon className="size-4 shrink-0" />
        {item.label}
      </a>
    );
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-20 border-b border-border bg-sidebar/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-[1280px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <a href="#/firm/overview" aria-label="CA firm console" className="inline-block rounded-sm">
              <BrandLockup size={30} wordmarkClassName="text-lg" />
            </a>
            <div className="hidden h-8 w-px bg-border sm:block" />
            <div className="hidden sm:block">
              <p className="text-sm font-medium leading-tight">{firm.name}</p>
              <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
                CA firm console · {firm.loginId}
              </p>
            </div>
          </div>

          <nav aria-label="CA firm sections" className="order-3 flex w-full gap-1 overflow-x-auto sm:order-none sm:w-auto">
            {NAV.map((item) => navLink(item))}
          </nav>

          <div className="flex items-center gap-2">
            <SessionClock expiresAt={session.expiresAt} onExpire={handleExpire} />
            <a
              href="#/erp/login"
              className="hidden items-center gap-1.5 rounded-sm border border-border bg-card px-2.5 py-1.5 text-xs transition-colors hover:bg-muted sm:inline-flex"
            >
              <ArrowUpRight className="size-3.5" />
              Client sign in
            </a>
            <Button variant="secondary" size="sm" onClick={signOut}>
              <LogOut className="size-3.5" />
              Sign out
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1280px] px-4 py-5 sm:px-6">
        <div className="mb-4 flex items-center justify-between gap-3 sm:hidden">
          <div>
            <p className="text-sm font-medium">{firm.name}</p>
            <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
              {activeTab.label}
            </p>
          </div>
        </div>

        {route.firmTab === 'clients' ? <FirmClients firm={firm} today={today} /> : null}
        {route.firmTab === 'users' ? <FirmUsers firm={firm} today={today} /> : null}
        {route.firmTab === 'backup' ? <FirmBackup firm={firm} today={today} /> : null}
        {route.firmTab === 'overview' ? <FirmOverview firm={firm} today={today} /> : null}

        <footer className="mt-8 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <div className="flex items-center gap-2">
            <Logo size={24} />
            <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
              {demo ? 'CloudBills · local demo data' : 'CloudBills · saved to your account'}
            </span>
          </div>
          <a href="#/" className="text-[11px] text-muted-foreground hover:text-foreground">
            Public site
          </a>
        </footer>
      </main>
    </div>
  );
}
