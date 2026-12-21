import {
  ArrowLeft,
  Banknote,
  BarChart3,
  BookOpenCheck,
  BookUser,
  Boxes,
  Building,
  Building2,
  CalendarRange,
  ClipboardCheck,
  ClipboardList,
  Coins,
  CreditCard,
  DatabaseBackup,
  DoorClosed,
  FileSearch,
  FileSpreadsheet,
  FolderKanban,
  Keyboard,
  Landmark,
  Layers,
  LayoutDashboard,
  LifeBuoy,
  ListChecks,
  LogOut,
  Mail,
  MessageCircle,
  Network,
  PieChart,
  Package,
  PlusSquare,
  Printer,
  ReceiptText,
  Scale,
  Search,
  Settings2,
  ShieldCheck,
  ShoppingCart,
  SlidersHorizontal,
  Sparkles,
  Stamp,
  TrendingUp,
  Users,
  UserCog,
  Warehouse,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { BrandLockup, Logo } from '@/components/brand/Logo';
import { ImpersonationBanner } from '@/components/layout/ImpersonationBanner';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, PlanConfig, TenantClient } from '@/types/admin';
import type {
  CompanyConfig,
  CompanyFeatures,
  CompanyOperator,
  ErpPeriod,
  Voucher,
  VoucherType,
} from '@/types/erp';
import type { ErpScreen } from '@/lib/route';
import { partyPhone } from '@/lib/whatsapp';
import { deliverInvoiceOnWhatsApp } from '@/lib/invoicePdf';
import { isStaleBuildError } from '@/lib/staleBuild';
import { cn } from '@/lib/cn';
import {
  companyStatusOf,
  transitionProblem,
} from '@/lib/companyLifecycle';
import {
  financialYearLabel,
  formatDate,
  monthBounds,
  nowISO,
  parseISODate,
} from '@/lib/date';
import {
  ERP_FILTER_EVENT,
  ERP_VIEW_EVENT,
  MASTER_ACTION_EVENT,
  MASTER_ACTION_KEY,
  PENDING_VOUCHER_KEY,
  VOUCHER_META,
  VOUCHER_ORDER,
  VOUCHER_TYPE_EVENT,
  type MasterAction,
} from '@/lib/constants';
import { activeVouchers, financialYearPeriod, emptyDataset } from '@/lib/dataset';
import { copyMastersInto, periodFromFinancialYear } from '@/lib/company';
import { createTenantClient } from '@/services/adminService';
import { CompanySelectDialog, type CompanyCreateValues } from './CompanySelectDialog';
import { mailtoLink } from '@/lib/delivery';
import { nextVoucherNumber } from '@/lib/gst';
import { formatINRDecimal } from '@/lib/money';
import { cloudActive } from '@/lib/cloud';
import { countOf } from '@/lib/count';
import { stateName } from '@/lib/states';
import { printVoucherFor } from '@/lib/print';
import { pinMatches, roleLabel } from '@/lib/security';
import { navigate } from '@/lib/route';
import { openAdminConsole } from '@/lib/adminWindow';
import { razorpayLive } from '@/lib/razorpayCheckout';
import { expiryDateFor } from '@/lib/subscription';
import { voucherHasUnsavedChanges } from '@/lib/unsavedVoucher';
import { operatorLock, operatorUnlock } from '@/services/operators';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import { ShortcutHelpDialog } from './ShortcutHelpDialog';
import { SupportTicketDialog } from './SupportTicketDialog';
import { TrialBanner } from './TrialBanner';
import { useOperator } from './OperatorContext';

/**
 * P-005 / F11 — a nav row may be gated on a feature switch. Tally hides the
 * dependent screens when the feature is off, so `feature` is what the sidebar
 * filters on; the screen stays reachable by URL for an already-open entry.
 */
const NAV: {
  screen: ErpScreen;
  label: string;
  icon: typeof LayoutDashboard;
  feature?: keyof CompanyFeatures;
}[] = [
  { screen: 'dashboard', label: 'Overview', icon: LayoutDashboard },
  { screen: 'profile', label: 'Company profile', icon: Building2 },
  { screen: 'backup', label: 'Data & backup', icon: DatabaseBackup },
  { screen: 'daybook', label: 'Day book', icon: BookOpenCheck },
  { screen: 'profit-loss', label: 'Profit & loss', icon: TrendingUp },
  { screen: 'balance-sheet', label: 'Balance sheet', icon: Landmark },
  { screen: 'voucher', label: 'New voucher', icon: PlusSquare },
  { screen: 'pos', label: 'POS billing', icon: ShoppingCart, feature: 'inventory' },
  { screen: 'masters', label: 'Masters', icon: Boxes },
  { screen: 'accounts', label: 'Accounts & parties', icon: BookUser },
  { screen: 'items', label: 'Item master', icon: Package },
  { screen: 'orders', label: 'Orders & challans', icon: ClipboardList, feature: 'orders' },
  { screen: 'requisitions', label: 'Purchase indents', icon: ClipboardCheck, feature: 'orders' },
  { screen: 'banking', label: 'Banking', icon: Banknote },
  { screen: 'inventory', label: 'Inventory', icon: Warehouse, feature: 'inventory' },
  { screen: 'payroll', label: 'Payroll', icon: Users, feature: 'payroll' },
  { screen: 'ledgers', label: 'Ledgers', icon: Scale },
  { screen: 'bills', label: 'Outstanding', icon: ReceiptText, feature: 'billwise' },
  { screen: 'assets', label: 'Fixed assets', icon: Building, feature: 'fixedAssets' },
  { screen: 'cost', label: 'Cost centres', icon: PieChart, feature: 'costCentres' },
  { screen: 'projects', label: 'Projects & tasks', icon: FolderKanban },
  { screen: 'tds', label: 'TDS & TCS', icon: Stamp, feature: 'tds' },
  { screen: 'currency', label: 'Currency & forex', icon: Coins, feature: 'multiCurrency' },
  { screen: 'landed', label: 'Landed cost', icon: Layers, feature: 'inventory' },
  { screen: 'compliance', label: 'Compliance docs', icon: ShieldCheck, feature: 'gst' },
  { screen: 'defaults', label: 'Default entries', icon: SlidersHorizontal },
  { screen: 'prints', label: 'Print templates', icon: Printer },
  { screen: 'print-settings', label: 'Print settings', icon: Settings2 },
  { screen: 'group', label: 'Company group', icon: Network },
  { screen: 'gst', label: 'GST returns', icon: FileSpreadsheet, feature: 'gst' },
  { screen: 'itc', label: 'ITC workbench', icon: FileSearch, feature: 'gst' },
  { screen: 'statements', label: 'Statements', icon: Landmark },
  { screen: 'reports', label: 'Reports', icon: BarChart3 },
  { screen: 'audit', label: 'Audit trail', icon: ShieldCheck },
  { screen: 'security', label: 'Security control', icon: UserCog },
  { screen: 'subscription', label: 'My subscription', icon: CreditCard },
];

/**
 * F11 switch labels. `live` marks the switches an engine already reads, so the
 * dialog can be honest about the ones that only gate the menu for now.
 */
const FEATURE_ROWS: {
  key: keyof CompanyFeatures;
  label: string;
  description: string;
  live: boolean;
}[] = [
  { key: 'accounting', label: 'Accounts (voucher entry)', description: 'Day book, vouchers, ledgers and statements. Off hides nothing you can still bill from.', live: false },
  { key: 'inventory', label: 'Inventory', description: 'Stock items, batch and serial tracking, godowns and the billing counter.', live: false },
  { key: 'gst', label: 'GST', description: 'Tax columns, HSN/SAC summary and the GSTR-1, 3B and 2B screens.', live: false },
  { key: 'orders', label: 'Orders & challans', description: 'Purchase indents, quotations, sales and purchase orders, delivery challans and the order-to-invoice pipeline.', live: false },
  { key: 'payroll', label: 'Payroll', description: 'Employee master, the monthly salary run and printable payslips.', live: false },
  { key: 'eInvoice', label: 'e-Invoice (IRN)', description: 'Sales over the threshold need an HSN on every line and join the IRN queue.', live: true },
  { key: 'eWayBill', label: 'e-Way bill', description: 'Vehicle and Rule 138A validity carried on the invoice, printed with it and managed on the compliance screen. The NIC portal is not called.', live: false },
  { key: 'multiCurrency', label: 'Multi-currency', description: 'Foreign-currency vouchers on the rupee book, with the dated standard-rate curve, realisation on settlement and closing-date revaluation.', live: true },
  { key: 'costCentres', label: 'Cost centres', description: 'Splits expense lines across cost centres and drives the budget-versus-actual report.', live: true },
  { key: 'budgets', label: 'Budgets & controls', description: 'Ledger and cost-centre budgets with the over-budget warning on entry.', live: true },
  { key: 'fixedAssets', label: 'Fixed assets', description: 'Asset register, Schedule II lives and the one-click depreciation journal.', live: true },
  { key: 'tds', label: 'TDS & TCS', description: 'Section-wise deduction on purchases of ₹30,000 and above, challans and the quarterly statement.', live: true },
  { key: 'interest', label: 'Interest & finance', description: 'Interest schemes on overdue bills in the Outstanding screen.', live: true },
  { key: 'billwise', label: 'Bill-wise allocation', description: 'The Outstanding screen and the bill-allocation panel on receipts and payments.', live: true },
];

const TITLES: Record<string, { title: string; description: string }> = {
  dashboard: { title: 'Overview', description: "This month's sales, purchases, receivables and GST position." },
  profile: {
    title: 'Company profile',
    description: 'The company’s own details — name, GSTIN, PAN, address — and the books year and period.',
  },
  daybook: { title: 'Day book', description: 'Every posted voucher and non-posting document, newest activity first.' },
  voucher: { title: 'New voucher', description: 'Post any of the twelve voucher types with GST and stock lines.' },
  pos: { title: 'POS billing', description: 'Counter-sale billing with item tiles, GST split and instant cash/UPI/card settlement.' },
  masters: { title: 'Masters', description: 'Chart of accounts and inventory items with opening balances.' },
  accounts: {
    title: 'Account master',
    description: 'Create and alter parties and ledgers with the full BUSY account-master field set.',
  },
  items: {
    title: 'Item master',
    description: 'The full BUSY item record — units, prices, tax, packaging, discounts, options and the voucher description.',
  },
  orders: { title: 'Orders & challans', description: 'Quotations, sales orders, purchase orders and delivery challans, ready to bill.' },
  requisitions: { title: 'Purchase indents', description: 'Who asked for what, why, by when — and what the manager said before it became an order.' },
  banking: { title: 'Banking', description: 'Bank reconciliation against imported statements and the post-dated cheque register.' },
  inventory: { title: 'Inventory', description: 'Stock summary, godowns, batch lots and serial tracking with weighted-average valuation.' },
  payroll: { title: 'Payroll', description: 'Employee master, monthly salary runs with PF and TDS, and printable payslips.' },
  bills: { title: 'Outstanding', description: 'Bill-wise outstanding, ageing, interest and collections.' },
  assets: { title: 'Fixed assets', description: 'Asset register, Schedule II depreciation and the disposal journal.' },
  cost: { title: 'Cost centres', description: 'Centre utilisation, budget versus actual and cost allocation.' },
  projects: { title: 'Projects & tasks', description: 'Project profitability, task deadlines and billable work.' },
  tds: { title: 'TDS & TCS', description: 'Section-wise deduction, challans and the quarterly statement.' },
  currency: { title: 'Currency & forex', description: 'Standard rates by date, exchange gain or loss on settlement, and the revaluation of open foreign exposure.' },
  landed: { title: 'Landed cost', description: 'Freight, cartage, insurance and clearing spread across the items of a purchase bill, then carried to cost.' },
  compliance: { title: 'Compliance documents', description: 'e-Invoice acknowledgements and e-way bills — capture an IRN, withdraw one in time, extend a moving bill, consolidate a load.' },
  defaults: { title: 'Default accounting entries', description: 'The Dr/Cr heads a voucher type opens with — contra, journal and the expense report. They pre-fill, they never post.' },
  prints: { title: 'Print templates', description: 'The sheets a voucher prints on — placeholders, conditions and per-type coverage.' },
  'print-settings': {
    title: 'Print settings',
    description: 'Configure Sales Invoice — heading, header blocks, 22 print switches, logo, bank details, declaration and the three layouts.',
  },
  ledgers: { title: 'Ledgers', description: 'Account balances, opening balances and entry-level detail.' },
  group: { title: 'Company group', description: 'Consolidated group view, company comparison and cloning.' },
  gst: { title: 'GST returns', description: 'GSTR-1, GSTR-3B, 2B reconciliation and e-invoice workflow.' },
  itc: {
    title: 'ITC workbench',
    description: 'GSTR-2B against the books: the nine dispositions, the IMS consent layer, and the reversal journals they create.',
  },
  statements: { title: 'Statements', description: 'Trial balance, P&L, balance sheet and ratio analysis.' },
  'profit-loss': {
    title: 'Profit & loss',
    description: 'Income and expenses for the period, with margins and the ledgers behind every figure.',
  },
  'balance-sheet': {
    title: 'Balance sheet',
    description: 'Assets against liabilities and equity as on a date, down to the ledgers behind each line.',
  },
  reports: { title: 'Reports', description: 'GST summary, profit & loss and voucher registers.' },
  audit: { title: 'Audit trail', description: 'Every voucher, master and period change in one log, with the conduct summary that reads it person by person.' },
  security: {
    title: 'Security control',
    description: 'Who may work in this company, what each operator is allowed to do and the risks still open.',
  },
  subscription: { title: 'My subscription', description: 'Plan, invoices, payment methods and auto-renewal.' },
  backup: { title: 'Data & backup', description: 'Back up to Google Drive, migrate BUSY data, export a branch or take a JSON backup.' },
};

function voucherShortcut(event: KeyboardEvent): VoucherType | null {
  if (event.ctrlKey || event.metaKey) {
    if (event.key === 'F8') return 'credit_note';
    if (event.key === 'F9') return 'debit_note';
    return null;
  }
  if (event.altKey) {
    if (event.key === 'F8') return 'quotation';
    if (event.key === 'F9') return 'delivery_challan';
    return null;
  }
  switch (event.key) {
    case 'F8':
      return 'sales';
    case 'F9':
      return 'purchase';
    case 'F6':
      return 'receipt';
    case 'F5':
      return 'payment';
    case 'F4':
      return 'contra';
    case 'F7':
      return 'journal';
    default:
      return null;
  }
}

const FILTER_SCREENS: ErpScreen[] = ['daybook', 'masters', 'ledgers', 'gst', 'reports', 'statements'];

function monthPeriod(iso: ISODate): ErpPeriod {
  const bounds = monthBounds(iso);
  const label = new Intl.DateTimeFormat('en-IN', {
    month: 'short',
    year: 'numeric',
  }).format(parseISODate(bounds.from));
  return { ...bounds, label };
}

function KeyHint({ children }: { children: ReactNode }) {
  return (
    <span className="ml-1 rounded-sm border border-border px-1 font-mono text-[9px] text-muted-foreground">
      {children}
    </span>
  );
}

function InfoRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-border py-2 last:border-0">
      <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
        {label}
      </dt>
      <dd className="text-right text-xs">{value}</dd>
    </div>
  );
}

export function ErpShell({
  client,
  plan,
  screen,
  today,
  children,
}: {
  client: TenantClient;
  plan: PlanConfig;
  screen: ErpScreen;
  today: ISODate;
  children: ReactNode;
}) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);
  const cloud =
    typeof window !== 'undefined' &&
    cloudActive(window.location.hostname, new URLSearchParams(window.location.search).get('cloud'));

  const [supportOpen, setSupportOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [operatorOpen, setOperatorOpen] = useState(false);
  const [operatorAs, setOperatorAs] = useState<CompanyOperator | null>(null);
  const [operatorPin, setOperatorPin] = useState('');
  const [operatorError, setOperatorError] = useState('');
  const working = useOperator();
  const [companyOpen, setCompanyOpen] = useState(false);
  const [switchingCompanyId, setSwitchingCompanyId] = useState<string | null>(null);
  const [companyInfoOpen, setCompanyInfoOpen] = useState(false);
  const [otherVouchersOpen, setOtherVouchersOpen] = useState(false);
  const [featuresOpen, setFeaturesOpen] = useState(false);
  const [configureOpen, setConfigureOpen] = useState(false);
  const [periodOpen, setPeriodOpen] = useState(false);
  const [gotoOpen, setGotoOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [sharingVoucherId, setSharingVoucherId] = useState<string | null>(null);
  const [gotoQuery, setGotoQuery] = useState('');
  const [periodDraft, setPeriodDraft] = useState<ErpPeriod>(dataset.period);
  const [periodError, setPeriodError] = useState('');
  const [narrationDraft, setNarrationDraft] = useState(dataset.config.defaultNarration);
  const [copiesDraft, setCopiesDraft] = useState(dataset.config.printCopies);
  // P-197 / UI-015 — Alt+F4 shuts this company; the portal then shows the shut gate.
  const [shutOpen, setShutOpen] = useState(false);
  const [shutReason, setShutReason] = useState('');

  const openShut = () => {
    setShutReason('');
    setConfigureOpen(false);
    setShutOpen(true);
  };

  const shutCompany = () => {
    const problems = transitionProblem(client, 'shut', {
      reason: shutReason,
      operatorName: working.operator?.name,
    });
    if (problems.length) {
      toast(problems[0], 'error');
      return;
    }
    dispatch({
      type: 'client/companyStatus',
      id: client.id,
      transition: 'shut',
      reason: shutReason.trim(),
      at: nowISO(),
      actor: working.operator?.name || client.ownerName || 'Owner',
    });
    setShutOpen(false);
    setShutReason('');
    toast(
      `${client.businessName} shut — reopen from the company gate; the shut and its reason stay in the audit trail`,
      'success',
    );
  };

  const openPeriod = () => {
    setPeriodDraft({
      from: dataset.period.from,
      to: dataset.period.to,
      label: dataset.period.label,
    });
    setPeriodError('');
    setPeriodOpen(true);
  };

  const openCompany = (next: TenantClient) => {
    dispatch({ type: 'erp/login', clientId: next.id, impersonatedByAdmin: false });
    setCompanyOpen(false);
    navigate({ area: 'erp', erpScreen: 'dashboard' });
    toast(`Switched to ${next.businessName}`);
  };

  /**
   * Switching company is a change inside the same cloud document. Wait for that document
   * to be written before the banner moves, so a reload cannot bring the previous company
   * back; the dialog shows "Switching…" for the round trip.
   */
  const switchCompany = (next: TenantClient) => {
    if (next.id === client.id || !next.isActive || state.impersonation) {
      setCompanyOpen(false);
      return;
    }
    if (
      voucherHasUnsavedChanges() &&
      !window.confirm('This voucher has unsaved changes. Switch company and discard them?')
    ) {
      return;
    }
    if (!cloud) {
      openCompany(next);
      return;
    }
    setSwitchingCompanyId(next.id);
    const done = (saved: boolean) => {
      setSwitchingCompanyId(null);
      if (!saved) {
        toast(
          'The workspace could not be saved, so the company stayed open. Check the connection and try again.',
          'error',
        );
        return;
      }
      openCompany(next);
    };
    window.dispatchEvent(
      new CustomEvent('nexora:cloud-switch', { detail: { clientId: next.id, done } }),
    );
  };

  /**
   * A second company in the same account. It gets its own books slice keyed by its
   * client id, so the cloud document carries both companies while every master,
   * voucher and print setting stays inside the company that owns it.
   */
  const createCompany = (values: CompanyCreateValues) => {
    const accountOwner = state.clients[0] ?? client;
    const draft = createTenantClient({
      businessName: values.name,
      ownerName: accountOwner.ownerName,
      mobile: accountOwner.mobile,
      email: accountOwner.email,
      gstin: values.gstin,
      stateCode: values.stateCode,
      plan,
      billingCycle: client.billingCycle,
      trialDays: state.trialDays,
      existingClientCount: state.clients.length,
      today,
      portalPassword: '',
    });
    const sibling: TenantClient = {
      ...draft,
      shortCode: values.code,
      financialYearStart: values.fyStart,
      address: values.address || undefined,
      // One account, one password: the new company reuses the owner's credential and
      // only takes a portal id and database name of its own.
      credentials: {
        ...draft.credentials,
        passwordDigest: client.credentials.passwordDigest,
        passwordSetAt: client.credentials.passwordSetAt,
        mustChangePassword: client.credentials.mustChangePassword,
      },
      planTier: client.planTier,
      billingCycle: client.billingCycle,
      trialStartedAt: client.trialStartedAt,
      trialEndsAt: client.trialEndsAt,
    };
    let dataset = emptyDataset(today);
    dataset.period = periodFromFinancialYear(values.fyStart);
    if (values.copyMasters) {
      dataset = copyMastersInto(dataset, datasetFor(state, client.id));
    }
    dispatch({ type: 'client/create', client: sibling, dataset });
    dispatch({ type: 'erp/login', clientId: sibling.id, impersonatedByAdmin: false });
    setCompanyOpen(false);
    navigate({ area: 'erp', erpScreen: 'dashboard' });
    toast(`${sibling.businessName} created with empty books`);
    return {};
  };

  const applyPeriod = () => {
    if (!periodDraft.from || !periodDraft.to) {
      setPeriodError('Both period dates are required.');
      return;
    }
    if (periodDraft.from > periodDraft.to) {
      setPeriodError('The period start must be on or before the end date.');
      return;
    }
    const period: ErpPeriod = {
      ...periodDraft,
      label: periodDraft.label.trim() || financialYearLabel(periodDraft.from),
    };
    dispatch({
      type: 'period/set',
      clientId: client.id,
      period,
      actor: client.ownerName,
    });
    setPeriodOpen(false);
    toast(`Financial period set to ${period.label}`);
  };

  /** P-005 — F11 writes the switch to this company and records an F11 audit row. */
  const setFeature = (key: keyof CompanyFeatures, value: boolean) => {
    dispatch({
      type: 'features/set',
      clientId: client.id,
      patch: { [key]: value },
      actor: client.ownerName || 'Owner',
    });
    const label = FEATURE_ROWS.find((row) => row.key === key)?.label ?? key;
    const gone = NAV.filter((item) => item.feature === key).map((item) => item.label);
    toast(
      value
        ? `${label} enabled${gone.length ? ` · ${gone.join(', ')} now visible` : ''}`
        : `${label} disabled${gone.length ? ` · ${gone.join(', ')} hidden from the menu` : ''}`,
    );
  };

  /** P-006 — F12 configuration, one audit row per accepted change. */
  const setConfig = (patch: Partial<CompanyConfig>, note: string) => {
    dispatch({
      type: 'config/set',
      clientId: client.id,
      patch,
      actor: client.ownerName || 'Owner',
    });
    toast(note);
  };

  /** Keep the F12 drafts in step with the stored value each time the dialog opens. */
  useEffect(() => {
    if (configureOpen) {
      setNarrationDraft(dataset.config.defaultNarration);
      setCopiesDraft(dataset.config.printCopies);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configureOpen]);

  const visibleNav = NAV.filter((item) => !item.feature || dataset.features[item.feature]);

  /** P-007 — the base currency is fixed once anything has been carried in it. */
  const baseLocked =
    dataset.vouchers.length > 0 ||
    dataset.ledgers.length > 0 ||
    dataset.accounts.some((account) => Math.abs(account.openingBalance) > 0);

  /** Alt+O — the PIN is checked against the stored digest, never read back. */
  const chooseOperator = (next: CompanyOperator | null) => {
    if (!next) {
      working.signIn(null);
      // The server session is a parallel record, never a prerequisite: a failed
      // lock leaves the local choice and every screen exactly as they were.
      void operatorLock().catch(() => {});
      setOperatorOpen(false);
      setOperatorPin('');
      toast('Working on the company login · every right is available');
      return;
    }
    if (!next.active) {
      setOperatorError(`${next.name} is switched off — the login is refused until it is switched back on.`);
      return;
    }
    if (!pinMatches(next, operatorPin)) {
      setOperatorError('That PIN does not match this operator.');
      return;
    }
    working.signIn(next.id);
    // Shadow infrastructure: unlock in the background so the audit log can name
    // this operator. The local session does not wait for it, so a network or
    // deployment fault can never stop somebody working.
    void operatorUnlock(client.id, next.loginId, operatorPin).catch(() => {});
    setOperatorOpen(false);
    setOperatorPin('');
    setOperatorError('');
    toast(`Working as ${next.name} · ${roleLabel(next.role)}`, 'success');
  };

  const goTo = (target: ErpScreen) => {
    setGotoOpen(false);
    setGotoQuery('');
    navigate({ area: 'erp', erpScreen: target });
  };

  const openVoucherType = (voucherType: VoucherType) => {
    setOtherVouchersOpen(false);
    if (screen === 'voucher') {
      window.dispatchEvent(
        new CustomEvent<VoucherType>(VOUCHER_TYPE_EVENT, { detail: voucherType }),
      );
    } else {
      window.sessionStorage.setItem(PENDING_VOUCHER_KEY, voucherType);
      navigate({ area: 'erp', erpScreen: 'voucher' });
    }
  };

  const openMasterAction = (action: MasterAction) => {
    if (screen === 'masters') {
      window.dispatchEvent(new CustomEvent<MasterAction>(MASTER_ACTION_EVENT, { detail: action }));
      return;
    }
    window.sessionStorage.setItem(MASTER_ACTION_KEY, action);
    navigate({ area: 'erp', erpScreen: 'masters' });
  };

  const openFilters = () => {
    if (!FILTER_SCREENS.includes(screen)) {
      toast('This screen has no filters. Use Alt+G to open a report.', 'error');
      return;
    }
    window.dispatchEvent(new CustomEvent(ERP_FILTER_EVENT));
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;

      if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.key === 'F1') {
          event.preventDefault();
          setShortcutsOpen(true);
          return;
        }
        if (event.key === 'F10') {
          event.preventDefault();
          setOtherVouchersOpen(true);
          return;
        }
        if (event.key === 'F11') {
          event.preventDefault();
          setFeaturesOpen(true);
          return;
        }
        if (event.key === 'F12') {
          event.preventDefault();
          setConfigureOpen(true);
          return;
        }
      }

      if (event.altKey && event.key === 'F3') {
        event.preventDefault();
        setCompanyInfoOpen(true);
        return;
      }

      // P-197 — Alt+F4 shuts the company, the same key Tally uses to leave it.
      if (event.altKey && event.key === 'F4') {
        event.preventDefault();
        openShut();
        return;
      }

      // P-211 — Alt+O switches the operator working on these books.
      if (event.altKey && (event.key === 'o' || event.key === 'O')) {
        event.preventDefault();
        setOperatorAs(null);
        setOperatorPin('');
        setOperatorError('');
        setOperatorOpen(true);
        return;
      }

      if (event.altKey && event.key === 'F12') {
        event.preventDefault();
        openFilters();
        return;
      }

      const voucherType = voucherShortcut(event);
      if (voucherType) {
        event.preventDefault();
        openVoucherType(voucherType);
        return;
      }

      if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'F3') {
        event.preventDefault();
        setCompanyOpen(true);
        return;
      }

      if (event.altKey && event.key === 'F2') {
        event.preventDefault();
        openPeriod();
        return;
      }

      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }

      // Ctrl+Alt+P is the print designer (blueprint UI-801). It has to be tested before the
      // plain Ctrl+P branch below, which the browser also reports as "p".
      if ((event.ctrlKey || event.metaKey) && event.altKey && (event.key === 'p' || event.key === 'P')) {
        event.preventDefault();
        navigate({ area: 'erp', erpScreen: 'prints' });
        return;
      }

      if ((event.ctrlKey || event.metaKey) && (event.key === 'p' || event.key === 'P')) {
        event.preventDefault();
        setPrintOpen(true);
        return;
      }

      if (event.altKey && (event.key === 'g' || event.key === 'G')) {
        event.preventDefault();
        setGotoQuery('');
        setGotoOpen(true);
        return;
      }

      if (event.altKey && (event.key === 'p' || event.key === 'P')) {
        event.preventDefault();
        setPrintOpen(true);
        return;
      }

      if (event.altKey && (event.key === 'c' || event.key === 'C')) {
        event.preventDefault();
        openMasterAction('create');
        return;
      }

      if (event.altKey && (event.key === 'a' || event.key === 'A')) {
        event.preventDefault();
        openMasterAction('alter');
        return;
      }

      if (event.altKey && (event.key === 'd' || event.key === 'D')) {
        event.preventDefault();
        openMasterAction('delete');
        return;
      }

      if ((event.ctrlKey || event.metaKey) && (event.key === 'h' || event.key === 'H')) {
        event.preventDefault();
        if (screen === 'daybook') {
          window.dispatchEvent(new CustomEvent(ERP_VIEW_EVENT));
        } else {
          toast('Ctrl+H changes the Day book view. Open Day book with Alt+G.', 'error');
        }
        return;
      }

      if (event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        setShortcutsOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    screen,
    client.id,
    client.ownerName,
    dataset.period.from,
    dataset.period.to,
    dataset.period.label,
  ]);

  const recentVouchers = activeVouchers(dataset)
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
    .slice(0, 8);

  const gotoResults = visibleNav.filter((item) => {
    const needle = gotoQuery.trim().toLowerCase();
    if (!needle) return true;
    return item.label.toLowerCase().includes(needle) || item.screen.includes(needle);
  });

  const shareMessage = (voucher: Voucher) =>
    `${VOUCHER_META[voucher.type].label} ${voucher.number} · ${client.businessName}\nParty: ${
      voucher.partyName || '—'
    }\nDate: ${formatDate(voucher.date)}\nTotal: ${formatINRDecimal(voucher.total)}`;

  const shareVoucherPdf = (voucher: Voucher) => {
    if (sharingVoucherId) return;
    setSharingVoucherId(voucher.id);
    deliverInvoiceOnWhatsApp(
      dataset,
      client,
      voucher,
      shareMessage(voucher),
      partyPhone(dataset.accounts, voucher.partyName),
    )
      .then((outcome) => {
        if (outcome === 'shared') {
          toast('Invoice PDF handed to WhatsApp', 'success');
        } else if (outcome === 'downloaded') {
          toast(
            'PDF downloaded and WhatsApp opened — attach the downloaded PDF to the message.',
            'default',
          );
        } else if (outcome === 'blocked') {
          toast('PDF downloaded — allow pop-ups to open WhatsApp, or attach it yourself.', 'default');
        }
      })
      .catch((error) =>
        toast(
          isStaleBuildError(error)
            ? 'CloudBills just updated — reload to prepare the PDF.'
            : 'Could not prepare the invoice PDF',
          'error',
        ),
      )
      .finally(() => setSharingVoucherId(null));
  };

  const meta =
    screen === 'subscription' && razorpayLive()
      ? { title: 'My subscription', description: 'Plan, invoices and verified gateway receipts.' }
      : TITLES[screen] ?? TITLES.dashboard;
  const expiry = expiryDateFor(client);
  const openTickets = state.tickets.filter(
    (ticket) => ticket.clientId === client.id && ticket.status !== 'resolved',
  ).length;
  const nextSalesNumber = nextVoucherNumber(dataset.vouchers, 'sales', today);
  const nextPurchaseNumber = nextVoucherNumber(dataset.vouchers, 'purchase', today);
  const featureRows = [
    ['Voucher types', 'All twelve Tally-style types are available.'],
    ['Chart of accounts', `${dataset.accounts.length} ledger masters.`],
    ['Inventory', `${dataset.stockItems.length} stock items, moving-average valuation.`],
    ['Orders & challans', `${dataset.orders.length} quotations, orders and challans.`],
    ['GST returns', 'GSTR-1, GSTR-3B, 2B matching and a simulated e-invoice queue.'],
    ['Audit trail', `${dataset.audit.length} recorded changes, MCA Rule 3 style.`],
    ['Backup', 'JSON export and restore in Data & backup.'],
    ['Companies', `${state.clients.length} workspaces in this browser.`],
  ];

  const signOut = () => {
    const impersonation = state.impersonation;
    dispatch({ type: 'erp/logout' });
    // On a cloud host the ERP session and the cloud session must end together,
    // otherwise the login screen is overlaid with a live "Saved … Sign out" chip.
    if (!impersonation) window.dispatchEvent(new Event('nexora:cloud-signout'));
    toast('Signed out of the workspace');
    navigate(
      impersonation
        ? impersonation.source === 'cafirm'
          ? { area: 'firm', firmTab: 'clients' }
          : { area: 'admin', adminTab: 'clients' }
        : { area: 'erp', erpScreen: 'login' },
    );
  };

  const navLink = (item: (typeof NAV)[number], compact = false) => {
    const Icon = item.icon;
    const active = screen === item.screen;
    return (
      <a
        key={item.screen}
        href={`#/erp/${item.screen}`}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'flex items-center gap-2.5 rounded-sm border-l-2 py-2 text-sm transition-colors',
          compact ? 'whitespace-nowrap px-3 text-xs' : 'px-3.5',
          active
            ? 'border-primary bg-card font-medium text-foreground'
            : 'border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground',
        )}
      >
        <Icon className="size-4 shrink-0" />
        {item.label}
      </a>
    );
  };

  return (
    <div className="min-h-screen bg-background">
      <ImpersonationBanner />

      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[224px] flex-col border-r border-border bg-sidebar lg:flex">
        <div className="border-b border-border px-4 py-4">
          <a href="#/" aria-label="CloudBills public site" className="inline-block rounded-sm">
            <BrandLockup size={34} wordmarkClassName="text-xl" />
          </a>
          <p className="mt-3 truncate font-serif text-sm leading-tight">{client.businessName}</p>
          <p className="mt-1 font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
            {client.shortCode ?? client.credentials.portalId} · {plan.name}
          </p>
          {client.gstin ? (
            <p className="mt-1 font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
              GSTIN {client.gstin}
            </p>
          ) : null}
          {client.caFirmId ? (
            <p className="mt-1 text-[10px] leading-tight text-muted-foreground">
              Managed by{' '}
              {state.caFirms.find((firm) => firm.id === client.caFirmId)?.name ?? 'CA firm'}
            </p>
          ) : null}
        </div>

        <nav
          aria-label="Workspace sections"
          className="flex-1 space-y-0.5 overflow-y-auto px-2 py-3"
        >
          {visibleNav.map((item) => navLink(item))}
        </nav>

        <div className="space-y-2 border-t border-border px-3 py-3">
          <div className="px-1">
            <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
              {client.trialEndsAt ? 'Trial ends' : 'Next due'}
            </p>
            <p className="mt-0.5 font-mono text-[11px] tabular-nums">
              {expiry ? formatDate(expiry) : 'No date set'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setOperatorAs(null);
              setOperatorPin('');
              setOperatorError('');
              setOperatorOpen(true);
            }}
            title="Change operator (Alt+O)"
            className="flex w-full items-center gap-2 rounded-sm border border-border px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <UserCog className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              {working.operator ? working.operator.name : 'Company login'}
            </span>
            <span className="shrink-0 font-mono text-[9px] uppercase tracking-[0.14em]">
              {working.operator ? roleLabel(working.operator.role) : 'Alt+O'}
            </span>
          </button>
          <a
            href="#/"
            className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" />
            Exit to site
          </a>
          <button
            type="button"
            onClick={() => setSupportOpen(true)}
            className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <LifeBuoy className="size-3.5" />
            Support tickets
            {openTickets > 0 ? (
              <span className="ml-auto font-mono text-[9px] text-brand-amber">{openTickets}</span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => setShortcutsOpen(true)}
            className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Keyboard className="size-3.5" />
            Keyboard shortcuts
            <span className="ml-auto rounded-sm border border-border px-1 font-mono text-[9px]">?</span>
          </button>
          <button
            type="button"
            onClick={() => openAdminConsole('clients')}
            title="Open the Super Admin console in a separate window"
            className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ShieldCheck className="size-3.5" />
            Admin console
            <span className="ml-auto rounded-sm border border-border px-1 font-mono text-[9px]">↗</span>
          </button>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start px-2 text-muted-foreground"
            onClick={signOut}
          >
            <LogOut className="size-3.5" />
            Sign out
          </Button>
          <div className="flex items-center gap-2 px-2 pt-1">
            <Logo size={24} />
            <span className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
              {cloud ? 'Cloud · saved to account' : 'Demo · local data'}
            </span>
          </div>
        </div>
      </aside>

      <div className="lg:pl-[224px]">
        <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur">
          <div className="flex items-center justify-between gap-3 px-4 py-3 lg:hidden">
            <a href="#/" aria-label="CloudBills public site">
              <BrandLockup size={30} wordmarkClassName="text-lg" />
            </a>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                className="px-2.5"
                onClick={() => {
                  setGotoQuery('');
                  setGotoOpen(true);
                }}
                aria-label="Go To a screen"
              >
                <Search className="size-3.5" />
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="px-2.5"
                onClick={() => setSupportOpen(true)}
                aria-label="Support tickets"
              >
                <LifeBuoy className="size-3.5" />
                {openTickets > 0 ? <span className="font-mono text-[10px]">{openTickets}</span> : null}
              </Button>
              <a
                href="#/erp/voucher"
                className={buttonClasses({ size: 'sm', className: 'px-2.5' })}
              >
                <PlusSquare className="size-3.5" />
                Voucher
              </a>
              <Button variant="secondary" size="sm" onClick={signOut} aria-label="Sign out">
                <LogOut className="size-3.5" />
              </Button>
            </div>
          </div>
          <nav
            aria-label="Workspace sections"
            className="flex gap-1 overflow-x-auto [scrollbar-width:none] lg:hidden [&::-webkit-scrollbar]:hidden"
          >
            {visibleNav.map((item) => navLink(item, true))}
          </nav>

          <div className="hidden flex-wrap items-center justify-between gap-3 px-6 py-4 lg:flex">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                {client.businessName}
                {client.gstin ? ` · GSTIN ${client.gstin}` : ''}
              </p>
              <h1 className="mt-1 font-serif text-2xl leading-tight">{meta.title}</h1>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setCompanyOpen(true)}
                title="Select company (F3)"
              >
                <Building2 className="size-3.5" />
                Company
                <KeyHint>F3</KeyHint>
              </Button>
              <Button variant="secondary" size="sm" onClick={openPeriod} title="Financial period (Alt+F2)">
                <CalendarRange className="size-3.5" />
                <span className="hidden xl:inline">{dataset.period.label}</span>
                <span className="xl:hidden">Period</span>
                <KeyHint>Alt+F2</KeyHint>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setGotoQuery('');
                  setGotoOpen(true);
                }}
                title="Go To any screen (Alt+G)"
              >
                <Search className="size-3.5" />
                Go To
                <KeyHint>Alt+G</KeyHint>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setSupportOpen(true)}
              >
                <LifeBuoy className="size-3.5" />
                Support
                {openTickets > 0 ? (
                  <span className="font-mono text-[10px] text-brand-amber">{openTickets}</span>
                ) : null}
              </Button>
              <a href="#/erp/voucher" className={buttonClasses({ size: 'sm' })}>
                <PlusSquare className="size-3.5" />
                New voucher
                <span className="ml-1 rounded-sm border border-primary-foreground/25 px-1 font-mono text-[9px] opacity-80">
                  F8
                </span>
              </a>
            </div>
          </div>
        </header>

        <TrialBanner client={client} plan={plan} today={today} />

        <main className="mx-auto w-full max-w-[1180px] px-4 py-5 sm:px-6">
          <div className="mb-4 lg:hidden">
            <h1 className="font-serif text-xl leading-tight">{meta.title}</h1>
            <p className="mt-1 text-xs text-muted-foreground">{meta.description}</p>
          </div>
          {children}
        </main>
      </div>

      <SupportTicketDialog
        client={client}
        open={supportOpen}
        onClose={() => setSupportOpen(false)}
      />
      <ShortcutHelpDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <CompanySelectDialog
        open={companyOpen}
        onClose={() => setCompanyOpen(false)}
        clients={state.clients}
        currentId={client.id}
        today={today}
        locked={Boolean(state.impersonation)}
        switchingId={switchingCompanyId}
        onCreate={createCompany}
        onSwitch={switchCompany}
      />

      <Dialog
        open={periodOpen}
        onClose={() => setPeriodOpen(false)}
        title="Financial period"
        description="Alt+F2 sets the book-start and book-end used by ledgers, registers and statements."
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setPeriodOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={applyPeriod}>
              Apply period
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPeriodDraft(financialYearPeriod(today))}
            >
              Current FY
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPeriodDraft(monthPeriod(today))}
            >
              This month
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="From" htmlFor="period-from">
              <Input
                id="period-from"
                type="date"
                data-autofocus
                value={periodDraft.from}
                onChange={(event) => {
                  setPeriodDraft((current) => ({ ...current, from: event.target.value }));
                  setPeriodError('');
                }}
                className="font-mono text-xs"
              />
            </Field>
            <Field label="To" htmlFor="period-to">
              <Input
                id="period-to"
                type="date"
                value={periodDraft.to}
                onChange={(event) => {
                  setPeriodDraft((current) => ({ ...current, to: event.target.value }));
                  setPeriodError('');
                }}
                className="font-mono text-xs"
              />
            </Field>
          </div>
          <Field
            label="Period label"
            htmlFor="period-label"
            hint="Shown in the workspace header and on reports."
          >
            <Input
              id="period-label"
              value={periodDraft.label}
              onChange={(event) =>
                setPeriodDraft((current) => ({ ...current, label: event.target.value }))
              }
              placeholder="FY 2026-27"
            />
          </Field>
          {periodError ? <p className="text-xs text-destructive">{periodError}</p> : null}
          <p className="rounded-sm border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            Books currently run {formatDate(dataset.period.from)} to{' '}
            {formatDate(dataset.period.to)} with {countOf(dataset.vouchers.length, 'voucher')}. Opening
            balances stay outside the period; entries before the start date are treated as opening
            balances in ledger views.
          </p>
        </div>
      </Dialog>

      <Dialog
        open={gotoOpen}
        onClose={() => setGotoOpen(false)}
        title="Go To"
        description="Alt+G jumps straight to any screen in the workspace."
        size="sm"
      >
        <div className="space-y-3">
          <Input
            data-autofocus
            value={gotoQuery}
            onChange={(event) => setGotoQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && gotoResults[0]) goTo(gotoResults[0].screen);
            }}
            placeholder="Search screens"
            aria-label="Search screens"
          />
          {gotoResults.length === 0 ? (
            <p className="rounded-sm border border-dashed border-border px-3 py-6 text-center text-sm text-muted-foreground">
              No screen matches “{gotoQuery}”.
            </p>
          ) : (
            <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-sm border border-border">
              {gotoResults.map((item) => {
                const Icon = item.icon;
                const current = screen === item.screen;
                return (
                  <li key={item.screen}>
                    <button
                      type="button"
                      onClick={() => goTo(item.screen)}
                      className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm transition-colors hover:bg-muted/60"
                    >
                      <Icon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="flex-1">{item.label}</span>
                      {current ? (
                        <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-primary">
                          Current
                        </span>
                      ) : item.screen === 'voucher' ? (
                        <KeyHint>F8</KeyHint>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Dialog>

      <Dialog
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        title="Print or share"
        description="Alt+P lists the most recent vouchers. Printing uses the browser dialog; sharing sends the invoice sheet on WhatsApp as a PDF."
        size="lg"
      >
        {recentVouchers.length === 0 ? (
          <div className="rounded-sm border border-dashed border-border px-4 py-8 text-center">
            <p className="font-serif text-lg">Nothing to print yet.</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Post a voucher and it will appear here.
            </p>
            <button
              type="button"
              onClick={() => {
                setPrintOpen(false);
                navigate({ area: 'erp', erpScreen: 'voucher' });
              }}
              className={buttonClasses({ size: 'sm', className: 'mt-4' })}
            >
              New voucher
            </button>
          </div>
        ) : (
          <ul className="divide-y divide-border rounded-sm border border-border">
            {recentVouchers.map((voucher) => (
              <li key={voucher.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-xs">
                    {voucher.number}
                    <span className="ml-2 font-sans text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                      {VOUCHER_META[voucher.type].label}
                    </span>
                  </p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {voucher.partyName || '—'} · {formatDate(voucher.date)} ·{' '}
                    {formatINRDecimal(voucher.total)}
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => printVoucherFor(dataset, client, voucher)}
                >
                  <Printer className="size-3.5" />
                  Print
                </Button>
                <a
                  href={mailtoLink({
                    subject: `${VOUCHER_META[voucher.type].label} ${voucher.number}`,
                    body: shareMessage(voucher),
                  })}
                  className={buttonClasses({ variant: 'secondary', size: 'sm' })}
                >
                  <Mail className="size-3.5" />
                  Email
                </a>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => shareVoucherPdf(voucher)}
                  disabled={sharingVoucherId === voucher.id}
                >
                  <MessageCircle className="size-3.5" />
                  {sharingVoucherId === voucher.id ? 'Preparing…' : 'Share PDF'}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Dialog>

      <Dialog
        open={otherVouchersOpen}
        onClose={() => setOtherVouchersOpen(false)}
        title="Other vouchers"
        description="F10 opens every voucher type, like Tally's Other Vouchers menu. Pick one to switch the entry screen in place."
      >
        <div className="grid gap-1.5 sm:grid-cols-2">
          {VOUCHER_ORDER.map((entry) => {
            const entryMeta = VOUCHER_META[entry];
            return (
              <button
                key={entry}
                type="button"
                onClick={() => openVoucherType(entry)}
                className="flex items-center justify-between gap-2 rounded-sm border border-border px-3 py-2 text-left text-sm transition-colors hover:bg-muted/60"
              >
                <span>
                  {entryMeta.label}
                  <span className="ml-1.5 font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                    {entryMeta.posting ? 'posting' : 'document'}
                  </span>
                </span>
                <KeyHint>{entryMeta.shortcut}</KeyHint>
              </button>
            );
          })}
        </div>
        <p className="mt-3 rounded-sm border border-border bg-muted/40 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
          F8 and F9 remain the one-key routes for sales and purchase. F10 is the full menu.
        </p>
      </Dialog>

      <Dialog
        open={companyInfoOpen}
        onClose={() => setCompanyInfoOpen(false)}
        title="Company information"
        description="Alt+F3 mirrors Tally's company information screen for the active workspace."
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setCompanyInfoOpen(false)}>
              Close
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setCompanyInfoOpen(false);
                setCompanyOpen(true);
              }}
            >
              <Building2 className="size-3.5" />
              Select company
              <KeyHint>F3</KeyHint>
            </Button>
          </>
        }
      >
        <dl>
          <InfoRow label="Business" value={client.businessName} />
          <InfoRow label="Owner" value={client.ownerName} />
          <InfoRow label="Mobile" value={<span className="font-mono">{client.mobile}</span>} />
          <InfoRow label="Email" value={client.email || '—'} />
          <InfoRow label="GSTIN" value={<span className="font-mono">{client.gstin || '—'}</span>} />
          <InfoRow label="State" value={`${stateName(client.stateCode)} (${client.stateCode})`} />
          <InfoRow label="Plan" value={plan.name} />
          <InfoRow
            label={client.trialEndsAt ? 'Trial ends' : 'Next renewal'}
            value={expiry ? formatDate(expiry) : '—'}
          />
          <InfoRow label="Portal ID" value={<span className="font-mono">{client.credentials.portalId}</span>} />
          <InfoRow label="Database" value={<span className="font-mono">{client.credentials.dbName}</span>} />
          <InfoRow
            label="Status"
            value={client.isActive ? 'Active' : 'Inactive'}
          />
        </dl>
      </Dialog>

      <Dialog
        open={operatorOpen}
        onClose={() => setOperatorOpen(false)}
        title="Change operator"
        description="Alt+O in Tally. Whoever is signed in is the name the audit trail and the approval queue carry — the rights below are the ones that get enforced on entry."
        footer={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => chooseOperator(null)}
              disabled={!working.operator}
            >
              Company login
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setOperatorOpen(false);
                navigate({ area: 'erp', erpScreen: 'security' });
              }}
            >
              <UserCog className="size-3.5" />
              Security control
            </Button>
            <Button size="sm" onClick={() => chooseOperator(operatorAs)} disabled={!operatorAs}>
              Sign in
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {dataset.operators.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No operators have been added to this company, so the books run on the company login
              with every right available. Add operators under Security control to start recording
              who did what.
            </p>
          ) : (
            <>
              <ul className="grid gap-1.5 sm:grid-cols-2">
                {dataset.operators.map((row) => (
                  <li key={row.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setOperatorAs(row);
                        setOperatorError('');
                      }}
                      aria-pressed={operatorAs?.id === row.id}
                      className={cn(
                        'w-full rounded-sm border px-3 py-2 text-left transition-colors',
                        operatorAs?.id === row.id
                          ? 'border-primary bg-primary/5'
                          : 'border-border hover:bg-muted/60',
                      )}
                    >
                      <span className="flex items-center gap-2 text-sm">
                        {row.name}
                        {working.operator?.id === row.id ? (
                          <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-primary">
                            current
                          </span>
                        ) : null}
                      </span>
                      <span className="mt-0.5 block font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                        {roleLabel(row.role)} · {row.loginId}
                        {!row.active ? ' · switched off' : ''}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <Field
                label={`PIN for ${operatorAs?.name ?? 'the operator'}`}
                htmlFor="operator-pin"
                error={operatorError}
                hint="The stored value is a digest, so a wrong PIN is simply refused."
              >
                <Input
                  id="operator-pin"
                  type="password"
                  value={operatorPin}
                  disabled={!operatorAs}
                  onChange={(event) => {
                    setOperatorPin(event.target.value);
                    setOperatorError('');
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && operatorAs) chooseOperator(operatorAs);
                  }}
                  className="font-mono text-xs"
                />
              </Field>
            </>
          )}
        </div>
      </Dialog>

      <Dialog
        open={featuresOpen}
        onClose={() => setFeaturesOpen(false)}
        title="Company features"
        description="F11 — features are switched per company. A change saves at once, writes an F11 row to the audit trail, and hides the screens that depend on it."
        size="lg"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setFeaturesOpen(false)}>
              Close
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setFeaturesOpen(false);
                navigate({ area: 'erp', erpScreen: 'subscription' });
              }}
            >
              My subscription
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-sm border border-border bg-muted/40 px-3 py-2.5">
            <Sparkles className="mt-0.5 size-4 shrink-0 text-primary" />
            <div>
              <p className="text-sm font-medium">
                {client.businessName} · {plan.name}
              </p>
              <p className="text-xs text-muted-foreground">
                {FEATURE_ROWS.filter((row) => dataset.features[row.key]).length} of{' '}
                {FEATURE_ROWS.length} features on. Disabled features hide their menu entry; vouchers
                already posted stay in the books and their ledgers still report.
              </p>
            </div>
          </div>
          <h3 className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
            <ListChecks className="size-3.5" />
            Features for this company
          </h3>
          <div className="grid gap-x-8 gap-y-3.5 sm:grid-cols-2">
            {FEATURE_ROWS.map((row) => (
              <div key={row.key} className="border-b border-border/60 pb-3 last:border-0 sm:border-0 sm:pb-0">
                <Switch
                  checked={dataset.features[row.key]}
                  onCheckedChange={(next) => setFeature(row.key, next)}
                  label={row.label}
                  description={row.description}
                />
                {!row.live ? (
                  <p className="mt-1 font-mono text-[9px] uppercase tracking-[0.14em] text-brand-amber">
                    {dataset.features[row.key] ? 'Menu only · engine pending' : 'Menu only'}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
          <details className="rounded-sm border border-border bg-muted/30 px-3 py-2">
            <summary className="cursor-pointer font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              What this company holds today
            </summary>
            <dl className="mt-2">
              {featureRows.map(([label, detail]) => (
                <InfoRow key={label} label={label} value={detail} />
              ))}
            </dl>
          </details>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Rows tagged <span className="font-mono text-[10px]">menu only</span> are switches the
            books do not act on yet — the screen disappears from the menu, but the underlying engine
            is still the one described on My subscription. Switches are saved with the company, so a
            second workspace keeps its own set.
          </p>
        </div>
      </Dialog>

      <Dialog
        open={configureOpen}
        onClose={() => setConfigureOpen(false)}
        title="Workspace configuration"
        description="F12 — how this company enters, numbers, prints and blocks vouchers. Every control writes to the company and an F12 audit row."
        size="md"
        footer={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setConfigureOpen(false);
                navigate({ area: 'erp', erpScreen: 'backup' });
              }}
            >
              <DatabaseBackup className="size-3.5" />
              Backup
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setConfigureOpen(false);
                openPeriod();
              }}
            >
              <CalendarRange className="size-3.5" />
              Period
            </Button>
            <Button size="sm" onClick={() => setConfigureOpen(false)}>
              Close
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-muted-foreground">
            <Settings2 className="size-4" />
            <p className="font-mono text-[10px] uppercase tracking-[0.14em]">
              {client.businessName} · {plan.name}
            </p>
          </div>

          <section className="space-y-3">
            <h3 className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Money
            </h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label="Books currency"
                hint={
                  baseLocked
                    ? `The books already carry ${dataset.vouchers.length} vouchers in ${dataset.config.baseCurrency}; the base can only change while the books are empty.`
                    : 'Every amount on every screen is shown in this currency. Changing it re-quotes the forex table against the new base.'
                }
              >
                <Select
                  aria-label="Books currency"
                  value={dataset.config.baseCurrency}
                  disabled={baseLocked}
                  onChange={(event) => {
                    const code = event.target.value;
                    setConfig(
                      { baseCurrency: code },
                      `Books moved to ${code} · forex rates start again from this base`,
                    );
                  }}
                >
                  {dataset.currencies.map((entry) => (
                    <option key={entry.code} value={entry.code}>
                      {entry.symbol} {entry.code} — {entry.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field
                label="Decimals on amounts"
                hint={`Amounts show ${dataset.config.amountDecimals} decimal place${dataset.config.amountDecimals === 1 ? '' : 's'}. Zero is for a currency without a sub-unit.`}
              >
                <Select
                  aria-label="Decimals on amounts"
                  value={String(dataset.config.amountDecimals)}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    setConfig(
                      { amountDecimals: next },
                      `Amounts now show ${next} decimal place${next === 1 ? '' : 's'}`,
                    );
                  }}
                >
                  <option value="0">0 — whole units</option>
                  <option value="1">1 decimal</option>
                  <option value="2">2 decimals — the usual</option>
                  <option value="3">3 decimals — Gulf dinars</option>
                </Select>
              </Field>
            </div>
          </section>

          <section className="space-y-3 border-t border-border pt-3">
            <h3 className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Voucher entry
            </h3>
            <Field
              label="Voucher numbering"
              hint={
                dataset.config.numbering === 'automatic'
                  ? `Sales continues from ${nextSalesNumber}.`
                  : dataset.config.numbering === 'manual'
                    ? 'The entry screen lets you type the number and checks it against the series.'
                    : 'A saved number is kept when the voucher is altered.'
              }
            >
              <Select
                aria-label="Voucher numbering"
                value={dataset.config.numbering}
                onChange={(event) => {
                  const value = event.target.value as CompanyConfig['numbering'];
                  setConfig({ numbering: value }, `Numbering set to ${value}`);
                }}
              >
                <option value="automatic">Automatic — next free number in the series</option>
                <option value="manual">Manual — type the number on every entry</option>
                <option value="preserve">Preserve — keep the number after an alter</option>
              </Select>
            </Field>
            <Field
              label="Default entry mode"
              hint="The mode a new voucher opens in. Item-invoice and inventory-only are chosen per entry on the voucher screen."
            >
              <Select
                aria-label="Default entry mode"
                value={dataset.config.entryMode}
                onChange={(event) => {
                  const value = event.target.value as CompanyConfig['entryMode'];
                  setConfig(
                    { entryMode: value },
                    value === 'accounting' ? 'Defaults to accounting values' : 'Defaults to inventory values',
                  );
                }}
              >
                <option value="accounting">Accounting — amounts first, stock optional</option>
                <option value="inventory">Inventory — quantities first, rate from the item master</option>
              </Select>
            </Field>
            <Field label="Default narration" hint="Prefills the narration on a new voucher. Leave blank for a clean line.">
              <Input
                aria-label="Default narration"
                value={narrationDraft}
                placeholder="e.g. As per our contract dated"
                onChange={(event) => setNarrationDraft(event.target.value)}
                onBlur={() => {
                  if (narrationDraft !== dataset.config.defaultNarration) {
                    setConfig({ defaultNarration: narrationDraft.trim() }, 'Default narration saved');
                  }
                }}
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Print copies" hint="Sheets per voucher when you print from the day book or an entry. One to six.">
                <Input
                  aria-label="Print copies"
                  type="number"
                  min={1}
                  max={6}
                  value={copiesDraft}
                  onChange={(event) => setCopiesDraft(Number(event.target.value))}
                  onBlur={() => {
                    const next = Math.max(1, Math.min(6, Math.floor(copiesDraft) || 1));
                    setCopiesDraft(next);
                    if (next !== dataset.config.printCopies) {
                      setConfig({ printCopies: next }, `Printing ${next} cop${next === 1 ? 'y' : 'ies'} per voucher`);
                    }
                  }}
                />
              </Field>
              <Field
                label="Credit-limit override role"
                hint="Named role that may push a voucher past a blocked credit limit. Blank means nobody."
              >
                <Input
                  aria-label="Credit-limit override role"
                  value={dataset.config.creditOverrideRole ?? ''}
                  placeholder="Manager"
                  onChange={(event) =>
                    setConfig({ creditOverrideRole: event.target.value }, 'Override role saved')
                  }
                />
              </Field>
            </div>
          </section>

          <section className="space-y-3 border-t border-border pt-3">
            <h3 className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Warnings and blocks
            </h3>
            <Switch
              checked={dataset.config.warnDuplicate}
              onCheckedChange={(next) =>
                setConfig(
                  { warnDuplicate: next },
                  next ? 'Duplicate voucher numbers will be flagged' : 'Duplicate checking is off',
                )
              }
              label="Warn on a duplicate voucher number"
              description="Checks the number and the party-plus-date twin while you type, and blocks the save until the twin is allowed once."
            />
            <Switch
              checked={dataset.config.blockNegativeStock}
              onCheckedChange={(next) =>
                setConfig(
                  { blockNegativeStock: next },
                  next ? 'Negative stock is now a hard block' : 'Negative stock drops to a warning',
                )
              }
              label="Disallow negative stock"
              description="On, an issue that runs a batch below zero cannot be saved. Off, it saves and the stock report carries the deficit."
            />
            <Switch
              checked={dataset.config.blockExpiryStock}
              onCheckedChange={(next) =>
                setConfig(
                  { blockExpiryStock: next },
                  next ? 'Expired batches are blocked again' : 'Expired batches now only warn',
                )
              }
              label="Block an expired batch"
              description="Refuses an issue from a batch whose expiry date has passed."
            />
            <Switch
              checked={dataset.config.showBalancesUnderCursor}
              onCheckedChange={(next) =>
                setConfig(
                  { showBalancesUnderCursor: next },
                  next ? 'Balances show under the party field' : 'Balances hidden on entry',
                )
              }
              label="Show balances under cursor"
              description="Carries the party's outstanding, overdue and credit-limit usage beside the name field on every voucher."
            />
          </section>

          <details className="rounded-sm border border-border bg-muted/30 px-3 py-2">
            <summary className="cursor-pointer font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Company record
            </summary>
            <dl className="mt-2">
              <InfoRow label="GSTIN" value={<span className="font-mono">{client.gstin || '—'}</span>} />
              <InfoRow label="Home state" value={`${stateName(client.stateCode)} (${client.stateCode})`} />
              <InfoRow label="Books period" value={`${formatDate(dataset.period.from)} – ${formatDate(dataset.period.to)}`} />
              <InfoRow label="Next sales" value={<span className="font-mono">{nextSalesNumber}</span>} />
              <InfoRow label="Next purchase" value={<span className="font-mono">{nextPurchaseNumber}</span>} />
              <InfoRow label="Vouchers" value={`${dataset.vouchers.length} posted or saved`} />
              <InfoRow label="Storage" value="This browser · localStorage" />
              <InfoRow label="Audit" value={`${dataset.audit.length} entries`} />
              <InfoRow
                label="Company status"
                value={`${companyStatusOf(client)}${
                  client.shutReason ? ` · ${client.shutReason}` : ''
                }`}
              />
            </dl>
            <Button variant="secondary" size="sm" className="mt-2" onClick={openShut}>
              <DoorClosed className="size-3.5" />
              Shut company
              <span className="ml-1 font-mono text-[9px] opacity-70">Alt+F4</span>
            </Button>
          </details>

          <p className="rounded-sm border border-brand-amber/30 bg-brand-amber/[0.06] px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
            These settings apply to this company only and take effect on the next voucher you open.
            The accounting period is set from Period above, ledgers and stock items from Masters, and
            the data itself from Data &amp; backup. Standard rates are published on Currency &amp;
            forex; interest rates and the print template are not configurable in this build.
          </p>
        </div>
      </Dialog>

      <Dialog
        open={shutOpen}
        onClose={() => setShutOpen(false)}
        title="Shut this company"
        description="Alt+F4 — the books close for the day. Nothing is deleted: the company gate replaces every screen until it is reopened, and the audit trail records who shut it and why (P-197, UI-015)."
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setShutOpen(false)}>
              Keep working
            </Button>
            <Button size="sm" onClick={shutCompany}>
              <DoorClosed className="size-3.5" />
              Shut company
            </Button>
          </>
        }
      >
        <Field
          label="Reason"
          hint="Required — it is written with the audit entry and shown on the gate."
        >
          <Input
            value={shutReason}
            onChange={(event) => setShutReason(event.target.value)}
            placeholder="Books closed for the day"
            className="mt-1 h-9 text-xs"
          />
        </Field>
        <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
          {client.businessName} is {companyStatusOf(client)}. Archiving the company — the
          retention shelf it moves to after this — is taken from the gate itself once the books
          are shut (P-008).
        </p>
      </Dialog>
    </div>
  );
}
