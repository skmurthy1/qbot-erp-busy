import { AccountMasterView } from './AccountMasterView';
import { AssetsView } from './AssetsView';
import { AuditTrailView } from './AuditTrailView';
import { BillsView } from './BillsView';
import { BankingView } from './BankingView';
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
import { PayrollView } from './PayrollView';
import { ProjectsView } from './ProjectsView';
import { PosView } from './PosView';
import { PrintDesignerView } from './PrintDesignerView';
import { ConfigureInvoiceView } from './ConfigureInvoiceView';
import { CompanyProfileView } from './CompanyProfileView';
import { CompanyGroupView } from './CompanyGroupView';
import { ReportsView } from './ReportsView';
import { RequisitionsView } from './RequisitionsView';
import { ItcWorkbenchView } from './ItcWorkbenchView';
import { SecurityView } from './SecurityView';
import { OperatorProvider } from './OperatorContext';
import { StatementsView } from './StatementsView';
import { TdsView } from './TdsView';
import { SubscriptionPanel } from './SubscriptionPanel';
import { VoucherEntry } from './VoucherEntry';
import type { ErpScreen } from '@/lib/route';
import type { ISODate, PlanConfig, TenantClient } from '@/types/admin';

/**
 * The signed-in half of the ERP. Kept in its own module so the login and signup
 * screens do not download every ledger, voucher and report view before they paint.
 */
export function ErpWorkspace({
  client,
  plan,
  screen,
  today,
}: {
  client: TenantClient;
  plan: PlanConfig;
  screen: ErpScreen;
  today: ISODate;
}) {
  return (
    <OperatorProvider client={client}>
      <ErpShell client={client} plan={plan} screen={screen} today={today}>
        {screen === 'dashboard' ? (
          <ErpDashboard client={client} plan={plan} today={today} />
        ) : null}
        {screen === 'profile' ? <CompanyProfileView client={client} today={today} /> : null}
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
        {screen === 'print-settings' ? (
          <ConfigureInvoiceView client={client} today={today} />
        ) : null}
        {screen === 'group' ? <CompanyGroupView client={client} today={today} /> : null}
        {screen === 'gst' ? <GstReturnsView client={client} today={today} /> : null}
        {screen === 'itc' ? <ItcWorkbenchView client={client} today={today} /> : null}
        {screen === 'statements' ? <StatementsView client={client} today={today} /> : null}
        {screen === 'profit-loss' ? (
          <StatementsView key="profit-loss" client={client} today={today} initialTab="pnl" />
        ) : null}
        {screen === 'balance-sheet' ? (
          <StatementsView key="balance-sheet" client={client} today={today} initialTab="balance" />
        ) : null}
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
