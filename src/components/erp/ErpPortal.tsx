import { useEffect } from 'react';
import { BrandLockup } from '@/components/brand/Logo';
import { PaperBackground } from '@/components/layout/PaperBackground';
import { Button } from '@/components/ui/Button';
import { navigate, type Route } from '@/lib/route';
import { isWorkable } from '@/lib/companyLifecycle';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { currentClient, planFor } from '@/state/selectors';
import { useToday } from '@/state/useToday';
import { AccountMasterView } from './AccountMasterView';
import { AssetsView } from './AssetsView';
import { AuditTrailView } from './AuditTrailView';
import { BillsView } from './BillsView';
import { BankingView } from './BankingView';
import { CompanyShutScreen } from './CompanyShutScreen';
import { ComplianceDocsView } from './ComplianceDocsView';
import { CostCentreView } from './CostCentreView';
import { CurrencyView } from './CurrencyView';
import { DataBackupRestoreView } from './DataBackupRestoreView';
import { DefaultsView } from './DefaultsView';
import { InventoryView } from './InventoryView';
import { ItemMasterView } from './ItemMasterView';
import { LandedCostView } from './LandedCostView';
import { DayBook } from './DayBook';
import { ErpDashboard } from './ErpDashboard';
import { ErpShell } from './ErpShell';
import { GstReturnsView } from './GstReturnsView';
import { Ledgers } from './Ledgers';
import { MastersView } from './MastersView';
import { OrdersView } from './OrdersView';
import { OtpLogin } from './OtpLogin';
import { PayrollView } from './PayrollView';
import { ProjectsView } from './ProjectsView';
import { PosView } from './PosView';
import { PrintDesignerView } from './PrintDesignerView';
import { ConfigureInvoiceView } from './ConfigureInvoiceView';
import { CompanyGroupView } from './CompanyGroupView';
import { ReportsView } from './ReportsView';
import { RequisitionsView } from './RequisitionsView';
import { ItcWorkbenchView } from './ItcWorkbenchView';
import { SecurityView } from './SecurityView';
import { OperatorProvider } from './OperatorContext';
import { SignupForm } from './SignupForm';
import { StatementsView } from './StatementsView';
import { TdsView } from './TdsView';
import { SubscriptionPanel } from './SubscriptionPanel';
import { VoucherEntry } from './VoucherEntry';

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
            <a href="#/" aria-label="Nexora Books home">
              <BrandLockup size={26} wordmarkClassName="text-lg" />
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
                subscription from the Nexora admin console to restore access.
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
    <OperatorProvider client={client}>
      <ErpShell client={client} plan={plan} screen={screen} today={today}>
      {screen === 'dashboard' ? (
        <ErpDashboard client={client} plan={plan} today={today} />
      ) : null}
      {screen === 'daybook' ? <DayBook client={client} today={today} /> : null}
      {screen === 'voucher' ? <VoucherEntry client={client} today={today} /> : null}
      {screen === 'pos' ? <PosView client={client} today={today} /> : null}
      {screen === 'masters' ? <MastersView client={client} today={today} /> : null}
      {screen === 'accounts' ? <AccountMasterView client={client} today={today} /> : null}
      {screen === 'items' ? <ItemMasterView client={client} today={today} /> : null}
      {screen === 'orders' ? <OrdersView client={client} today={today} /> : null}
      {screen === 'requisitions' ? <RequisitionsView client={client} today={today} /> : null}
      {screen === 'banking' ? <BankingView client={client} today={today} /> : null}
      {screen === 'inventory' ? <InventoryView client={client} today={today} /> : null}
      {screen === 'payroll' ? <PayrollView client={client} today={today} /> : null}
      {screen === 'ledgers' ? <Ledgers client={client} today={today} /> : null}
      {screen === 'bills' ? <BillsView client={client} today={today} /> : null}
      {screen === 'assets' ? <AssetsView client={client} today={today} /> : null}
      {screen === 'cost' ? <CostCentreView client={client} today={today} /> : null}
      {screen === 'projects' ? <ProjectsView client={client} today={today} /> : null}
      {screen === 'tds' ? <TdsView client={client} today={today} /> : null}
      {screen === 'currency' ? <CurrencyView client={client} today={today} /> : null}
      {screen === 'landed' ? <LandedCostView client={client} today={today} /> : null}
      {screen === 'compliance' ? <ComplianceDocsView client={client} today={today} /> : null}
      {screen === 'defaults' ? <DefaultsView client={client} today={today} /> : null}
      {screen === 'prints' ? <PrintDesignerView client={client} today={today} /> : null}
      {screen === 'print-settings' ? <ConfigureInvoiceView client={client} today={today} /> : null}
      {screen === 'group' ? <CompanyGroupView client={client} today={today} /> : null}
      {screen === 'gst' ? <GstReturnsView client={client} today={today} /> : null}
      {screen === 'itc' ? <ItcWorkbenchView client={client} today={today} /> : null}
      {screen === 'statements' ? <StatementsView client={client} today={today} /> : null}
      {screen === 'reports' ? <ReportsView client={client} today={today} /> : null}
      {screen === 'audit' ? <AuditTrailView client={client} today={today} /> : null}
      {screen === 'security' ? <SecurityView client={client} today={today} /> : null}
      {screen === 'backup' ? (
        <DataBackupRestoreView client={client} plan={plan} today={today} />
      ) : null}
      {screen === 'subscription' ? (
        <SubscriptionPanel client={client} plan={plan} today={today} />
      ) : null}
    </ErpShell>
    </OperatorProvider>
  );
}
