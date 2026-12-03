export type Area = 'landing' | 'erp' | 'admin' | 'marketing' | 'firm';
export type AdminTab = 'clients' | 'cafirms' | 'subscriptions' | 'pricing' | 'automation';
export type FirmTab =
  | 'overview'
  | 'clients'
  | 'users'
  | 'identity'
  | 'staff'
  | 'compliance'
  | 'evidence'
  | 'billing'
  | 'firmaudit'
  | 'transfer';
export type MarketingTab =
  | 'overview'
  | 'calendar'
  | 'composer'
  | 'queue'
  | 'assets'
  | 'strategy'
  | 'setup';
export type ErpScreen =
  | 'login'
  | 'signup'
  | 'dashboard'
  | 'daybook'
  | 'voucher'
  | 'pos'
  | 'ledgers'
  | 'bills'
  | 'masters'
  | 'accounts'
  | 'items'
  | 'orders'
  | 'requisitions'
  | 'banking'
  | 'assets'
  | 'cost'
  | 'projects'
  | 'inventory'
  | 'payroll'
  | 'tds'
  | 'currency'
  | 'landed'
  | 'compliance'
  | 'defaults'
  | 'prints'
  | 'print-settings'
  | 'group'
  | 'gst'
  /** P-126 — the ITC workbench sits beside the returns it feeds. */
  | 'itc'
  | 'statements'
  | 'reports'
  | 'audit'
  | 'security'
  | 'subscription'
  | 'backup';

export interface Route {
  area: Area;
  adminTab: AdminTab;
  firmTab: FirmTab;
  erpScreen: ErpScreen;
  marketingTab: MarketingTab;
}

const ADMIN_TABS: AdminTab[] = [
  'clients',
  'cafirms',
  'subscriptions',
  'pricing',
  'automation',
];
const FIRM_TABS: FirmTab[] = [
  'overview',
  'clients',
  'users',
  'identity',
  'staff',
  'compliance',
  'evidence',
  'billing',
  'firmaudit',
  'transfer',
];
const MARKETING_TABS: MarketingTab[] = [
  'overview',
  'calendar',
  'composer',
  'queue',
  'assets',
  'strategy',
  'setup',
];
const ERP_SCREENS: ErpScreen[] = [
  'login',
  'signup',
  'dashboard',
  'daybook',
  'voucher',
  'pos',
  'ledgers',
  'bills',
  'masters',
  'accounts',
  'items',
  'orders',
  'requisitions',
  'banking',
  'assets',
  'cost',
  'projects',
  'inventory',
  'payroll',
  'tds',
  'currency',
  'landed',
  'compliance',
  'defaults',
  'prints',
  'print-settings',
  'group',
  'gst',
  'itc',
  'statements',
  'reports',
  'audit',
  'security',
  'subscription',
  'backup',
];

export function parseRoute(hash: string): Route {
  const clean = hash.replace(/^#\/?/, '').replace(/\/+$/, '');
  if (!clean) {
    return {
      area: 'landing',
      adminTab: 'clients',
      firmTab: 'overview',
      erpScreen: 'dashboard',
      marketingTab: 'overview',
    };
  }

  const [area, section] = clean.split('/');

  if (area === 'admin') {
    const adminTab = ADMIN_TABS.includes(section as AdminTab)
      ? (section as AdminTab)
      : 'clients';
    return {
      area: 'admin',
      adminTab,
      firmTab: 'overview',
      erpScreen: 'dashboard',
      marketingTab: 'overview',
    };
  }

  if (area === 'erp') {
    const erpScreen = ERP_SCREENS.includes(section as ErpScreen)
      ? (section as ErpScreen)
      : 'dashboard';
    return {
      area: 'erp',
      adminTab: 'clients',
      firmTab: 'overview',
      erpScreen,
      marketingTab: 'overview',
    };
  }

  if (area === 'firm') {
    const firmTab = FIRM_TABS.includes(section as FirmTab) ? (section as FirmTab) : 'overview';
    return {
      area: 'firm',
      adminTab: 'clients',
      firmTab,
      erpScreen: 'dashboard',
      marketingTab: 'overview',
    };
  }

  if (area === 'marketing') {
    const marketingTab = MARKETING_TABS.includes(section as MarketingTab)
      ? (section as MarketingTab)
      : 'overview';
    return {
      area: 'marketing',
      adminTab: 'clients',
      firmTab: 'overview',
      erpScreen: 'dashboard',
      marketingTab,
    };
  }

  return {
    area: 'landing',
    adminTab: 'clients',
    firmTab: 'overview',
    erpScreen: 'dashboard',
    marketingTab: 'overview',
  };
}

export function toHash(route: Partial<Route>): string {
  const area = route.area ?? 'landing';
  if (area === 'admin') {
    return `#/admin/${route.adminTab ?? 'clients'}`;
  }
  if (area === 'erp') {
    return `#/erp/${route.erpScreen ?? 'dashboard'}`;
  }
  if (area === 'firm') {
    return `#/firm/${route.firmTab ?? 'overview'}`;
  }
  if (area === 'marketing') {
    return `#/marketing/${route.marketingTab ?? 'overview'}`;
  }
  return '#/';
}

export function navigate(route: Partial<Route>): void {
  const next = toHash(route);
  if (window.location.hash !== next) {
    window.location.hash = next;
  }
}
