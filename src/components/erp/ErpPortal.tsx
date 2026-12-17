import { lazy, Suspense, useEffect } from 'react';
import { BrandLockup } from '@/components/brand/Logo';
import { PaperBackground } from '@/components/layout/PaperBackground';
import { Button } from '@/components/ui/Button';
import { navigate, type Route } from '@/lib/route';
import { isWorkable } from '@/lib/companyLifecycle';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { currentClient, planFor } from '@/state/selectors';
import { useToday } from '@/state/useToday';
import { CompanyShutScreen } from './CompanyShutScreen';
import { OtpLogin } from './OtpLogin';
import { SignupForm } from './SignupForm';

const ErpWorkspace = lazy(() =>
  import('./ErpWorkspace').then((module) => ({ default: module.ErpWorkspace })),
);

export function ErpPortal({ route }: { route: Route }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const today = useToday();

  const session = state.erpSession;
  const client = currentClient(state);
  const screen =
    route.erpScreen === 'login' || route.erpScreen === 'signup'
      ? 'dashboard'
      : route.erpScreen;

  useEffect(() => {
    if (session && (route.erpScreen === 'login' || route.erpScreen === 'signup')) {
      navigate({ area: 'erp', erpScreen: 'dashboard' });
    }
  }, [session, route.erpScreen]);

  useEffect(() => {
    if (session && !client) {
      dispatch({ type: 'erp/logout' });
    }
  }, [session, client, dispatch]);

  if (!session) {
    return route.erpScreen === 'signup' ? <SignupForm /> : <OtpLogin />;
  }

  if (!client) {
    return <OtpLogin />;
  }

  if (!client.isActive && !session.impersonatedByAdmin) {
    return (
      <PaperBackground>
        <div className="mx-auto flex min-h-screen w-full max-w-[1180px] flex-col px-5">
          <div className="flex items-center justify-between py-5">
            <a href="#/" aria-label="CloudBills home">
              <BrandLockup size={38} wordmarkClassName="text-2xl" />
            </a>
            <a
              href="#/"
              className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground hover:text-foreground"
            >
              Public site
            </a>
          </div>
          <div className="flex flex-1 items-center justify-center pb-20">
            <div className="w-full max-w-md rounded-sm border border-border bg-card p-6 shadow-sm">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-brand-red">
                Workspace paused
              </p>
              <h1 className="mt-2 font-serif text-2xl leading-tight">{client.businessName}</h1>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                This workspace is inactive, so the day book is locked. Reactivate the
                subscription from the CloudBills admin console to restore access.
              </p>
              <div className="mt-5 flex flex-wrap gap-2">
                <Button
                  onClick={() => {
                    dispatch({ type: 'erp/logout' });
                    navigate({ area: 'erp', erpScreen: 'login' });
                  }}
                >
                  Sign out
                </Button>
                <a
                  href="#/"
                  className="inline-flex h-10 items-center rounded-sm border border-border bg-card px-4 text-sm transition-colors hover:bg-muted"
                >
                  Back to site
                </a>
              </div>
            </div>
          </div>
        </div>
      </PaperBackground>
    );
  }

  const plan = planFor(state, client);

  // P-197 — a shut or archived company opens to its own gate, not to the screens.
  if (!isWorkable(client)) {
    return <CompanyShutScreen client={client} today={today} />;
  }

  return (
    <Suspense
      fallback={
        <div
          role="status"
          aria-live="polite"
          className="flex min-h-screen items-center justify-center bg-background"
        >
          <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
            Loading workspace…
          </span>
        </div>
      }
    >
      <ErpWorkspace client={client} plan={plan} screen={screen} today={today} />
    </Suspense>
  );
}
