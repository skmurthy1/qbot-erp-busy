export type Area = 'landing' | 'erp' | 'admin' | 'marketing' | 'firm';
/** The public marketing site is a set of real pages, one per address. */
export type SitePage =
  | 'home'
  | 'product'
  | 'demo'
  | 'pricing'
  | 'portals'
  | 'privacy'
  | 'compare'
  | 'compare-tally'
  | 'compare-busy'
  | 'compare-zoho-books'
  | 'compare-vyapar'
  | 'compare-mybillbook'
  | 'about'
  | 'terms'
  | 'refund';
export type AdminTab = 'clients' | 'tickets' | 'cafirms' | 'subscriptions' | 'pricing' | 'automation';
export type FirmTab =
  | 'overview'
  | 'clients'
  | 'users'
  | 'backup'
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
  | 'profile'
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
  /** The two sheets an owner opens daily get their own menu entries as well. */
  | 'profit-loss'
  | 'balance-sheet'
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
  sitePage: SitePage;
}

const SITE_PAGE_PATHS: Record<SitePage, string> = {
  home: '/',
  product: '/product',
  demo: '/demo',
  pricing: '/pricing',
  portals: '/portals',
  privacy: '/privacy',
  compare: '/compare',
  'compare-tally': '/compare/tally',
  'compare-busy': '/compare/busy',
  'compare-zoho-books': '/compare/zoho-books',
  'compare-vyapar': '/compare/vyapar',
  'compare-mybillbook': '/compare/mybillbook',
  about: '/about',
  terms: '/terms',
  refund: '/refund',
};

export function sitePagePath(page: SitePage): string {
  return SITE_PAGE_PATHS[page];
}

/** Maps a marketing pathname (trailing slash tolerated) to its page, or null. */
export function sitePageForPath(pathname: string): SitePage | null {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const entry = (Object.entries(SITE_PAGE_PATHS) as [SitePage, string][]).find(
    ([, path]) => path === clean,
  );
  return entry ? entry[0] : null;
}

/**
 * Public pages live at real paths while the app areas stay behind the hash.
 * A known area hash wins, so `/product#/erp/login` still opens the app.
 */
export function resolveRoute(pathname: string, hash: string): Route {
  if (/^#?\/(erp|admin|firm|marketing)(\/|$)/.test(hash)) return parseRoute(hash);

  if ((pathname.replace(/\/+$/, '') || '/') === '/admin') return parseRoute('#/admin');

  const sitePage = sitePageForPath(pathname);
  if (sitePage) return { ...parseRoute(''), sitePage };

  return parseRoute(hash);
}

const ADMIN_TABS: AdminTab[] = [
  'clients',
  'tickets',
  'cafirms',
  'subscriptions',
  'pricing',
  'automation',
];
const FIRM_TABS: FirmTab[] = [
  'overview',
  'clients',
  'users',
  'backup',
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
  'profile',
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
  'profit-loss',
  'balance-sheet',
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
      sitePage: 'home',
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
      sitePage: 'home',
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
      sitePage: 'home',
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
      sitePage: 'home',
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
      sitePage: 'home',
    };
  }

  return {
    area: 'landing',
    adminTab: 'clients',
    firmTab: 'overview',
    erpScreen: 'dashboard',
    marketingTab: 'overview',
    sitePage: 'home',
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
