import type { SitePage } from '@/lib/route';
import type { FaqItem } from '@/lib/faq';

export interface CompareRow {
  label: string;
  cloudbills: string;
  rival: string;
}

export interface PriceLine {
  plan: string;
  price: string;
  note: string;
}

export interface ThreeYearLine {
  label: string;
  rival: string;
  cloudbills: string;
}

export interface CompareSource {
  label: string;
  url: string;
}

export interface CompareRival {
  slug: string;
  sitePage: SitePage;
  name: string;
  vendor: string;
  vendorUrl: string;
  pricingUrl: string;
  summary: string;
  entryPrice: string;
  headline: string;
  lede: string;
  rivalBestFor: string[];
  cloudbillsBestFor: string[];
  pricesChecked: string;
  priceBasis: string;
  rivalPrices: PriceLine[];
  cloudbillsPrices: PriceLine[];
  threeYear: ThreeYearLine[];
  threeYearNote: string;
  rows: CompareRow[];
  migration: string[];
  faqs: FaqItem[];
  sources: CompareSource[];
}

const CHECKED = '21 December 2026';

const CLOUDBILLS_PRICES: PriceLine[] = [
  { plan: 'Individual', price: '\u20b9500 / month', note: 'or \u20b94,000 / year' },
  { plan: 'CA Firm', price: '\u20b92,000 / month', note: 'or \u20b920,000 / year' },
  { plan: 'Trial', price: '7 days free', note: 'no card required' },
];

const CLOUDBILLS_RUNS = 'Any modern browser; books saved to a cloud workspace per account. Nothing to install.';
const CLOUDBILLS_PRICING = 'Subscription: Individual \u20b94,000/year or \u20b9500/month; CA Firm \u20b920,000/year or \u20b92,000/month. 7-day free trial.';
const CLOUDBILLS_VOUCHERS = 'Ten Tally-style voucher types on function keys (F8 sales, Alt+F9 delivery challan, F3 switch company, Alt+G jump); every voucher also works with an ordinary keyboard and mouse.';
const CLOUDBILLS_GST = 'GST split per line with HSN code and rate (CGST+SGST inside the state, IGST across states); GSTR-1 JSON for the GST portal\u2019s offline utility; GSTR-2B import and reconciliation; GSTR-3B working; ITC workbench; filing calendar. No direct portal submission.';
const CLOUDBILLS_EINVOICE = 'Registers to record the IRN, acknowledgement number, e-Way bill number and validity as returned by the portal. No direct IRP or NIC connection.';
const CLOUDBILLS_STATEMENTS = 'Day book, ledgers, trial balance, profit & loss, balance sheet, ratios, cash flow, budgets, cost centres, projects, payroll, TDS, multi-currency, fixed assets, bank reconciliation.';
const CLOUDBILLS_IMPORT = 'BUSY-style .DAT import with field mapping; Tally XML and CSV import; JSON backup any time.';
const CLOUDBILLS_AUDIT = 'Dated entries, activity trail aligned to MCA Rule 3, CSV and JSON exports.';
const CLOUDBILLS_CA = 'CA firm console with a firm dashboard, client firms, bulk voucher entry and client subscription controls. One sign-in routes clients and firms.';
const CLOUDBILLS_REMINDERS = 'WhatsApp payment reminders with UPI payment links, on three due-date rules.';
const CLOUDBILLS_OFFLINE = 'No \u2014 it is a browser app with a cloud workspace. There is no desktop or mobile app to install.';

export const COMPARE_RIVALS: CompareRival[] = [
  {
    slug: 'tally',
    sitePage: 'compare-tally',
    name: 'TallyPrime',
    vendor: 'Tally Solutions',
    vendorUrl: 'https://tallysolutions.com/',
    pricingUrl: 'https://tallysolutions.com/',
    summary:
      'Desktop accounting software from Tally Solutions. Silver is single-user; Gold adds multi-user on one local network. Sold as a one-time licence or monthly/annual rental.',
    entryPrice: 'Silver \u20b922,500 one-time or \u20b9750/month (third-party guides, Dec 2026)',
    headline: 'CloudBills vs TallyPrime',
    lede: 'TallyPrime is the desktop standard your accountant grew up on. CloudBills is the browser workspace that keeps the function keys and adds migration, return preparation and a CA firm console in one yearly price.',
    rivalBestFor: [
      'You want the books on a desktop and want to work offline, which is what TallyPrime is built for.',
      'You need several people in the same company on one local network (TallyPrime Gold).',
      'Your staff already know Tally, and deep customisation (TDL) or a large partner network matters to you.',
      'You want Tally\u2019s own connected e-invoice, e-Way bill and GST return services.',
    ],
    cloudbillsBestFor: [
      'You want the books in a browser on one cloud workspace, with nothing to install or renew.',
      'You are switching from BUSY .DAT or Tally XML/CSV exports and want the import built in.',
      'You want GSTR-1 JSON for the portal\u2019s offline utility, GSTR-2B reconciliation, GSTR-3B working and ITC in the same place as the vouchers.',
      'You want WhatsApp payment reminders with UPI links and a CA firm console inside the same low yearly price.',
    ],
    pricesChecked: CHECKED,
    priceBasis:
      'Tally Solutions\u2019 buy page could not be read directly on 21 December 2026 (it returned 404). The TallyPrime figures below come from third-party price guides published in November\u2013December 2026 and are quoted with the 18% GST the guides note. Confirm current prices on tallysolutions.com before deciding.',
    rivalPrices: [
      { plan: 'TallyPrime Silver (single user)', price: '\u20b922,500 one-time', note: 'plus 18% GST per third-party guides' },
      { plan: 'TallyPrime Silver rental', price: '\u20b9750 / month', note: 'or \u20b98,100 for 12 months; plus GST' },
      { plan: 'TallyPrime Gold (multi-user on a LAN)', price: '\u20b967,500 one-time', note: 'or \u20b92,250 / month rental; plus GST' },
      { plan: 'TSS annual subscription', price: 'separate', note: 'quoted from year 2 by third-party guides; confirm with Tally' },
    ],
    cloudbillsPrices: CLOUDBILLS_PRICES,
    threeYear: [
      {
        label: 'TallyPrime Silver on monthly rental vs CloudBills Individual (yearly)',
        rival: '\u20b927,000 + GST (\u20b9750 \u00d7 36 months)',
        cloudbills: '\u20b912,000 + GST',
      },
      {
        label: 'TallyPrime Silver on 12-month rental vs CloudBills Individual (yearly)',
        rival: '\u20b924,300 + GST (\u20b98,100 \u00d7 3)',
        cloudbills: '\u20b912,000 + GST',
      },
      {
        label: 'TallyPrime Silver one-time licence vs CloudBills Individual (yearly)',
        rival: '\u20b922,500 + GST once (TSS renewal extra)',
        cloudbills: '\u20b912,000 + GST',
      },
      {
        label: 'TallyPrime Gold one-time licence vs CloudBills Individual (yearly)',
        rival: '\u20b967,500 + GST once (TSS renewal extra)',
        cloudbills: '\u20b912,000 + GST',
      },
    ],
    threeYearNote:
      'TallyPrime figures are third-party listings (November\u2013December 2026) plus 18% GST where noted. CloudBills is \u20b94,000/year \u00d7 3 = \u20b912,000, GST extra where applicable. Tally\u2019s cloud access is a separate paid add-on and is not included in either column.',
    rows: [
      { label: 'How it runs', cloudbills: CLOUDBILLS_RUNS, rival: 'Desktop software installed on Windows; remote access through Tally Cloud Access, a separate paid add-on.' },
      { label: 'Pricing model', cloudbills: CLOUDBILLS_PRICING, rival: 'One-time licence or monthly/annual rental (third-party guides, Dec 2026): Silver \u20b922,500 or \u20b9750/month; Gold \u20b967,500 or \u20b92,250/month; plus 18% GST. TSS subscription separate.' },
      { label: 'Voucher entry', cloudbills: CLOUDBILLS_VOUCHERS, rival: 'Native Tally voucher entry and shortcuts with deep customisation (TDL) and a large partner network.' },
      { label: 'GST returns', cloudbills: CLOUDBILLS_GST, rival: 'GST returns including GSTR-1 and GSTR-3B with GSTR-2B reconciliation; connected e-invoice and e-Way bill services through Tally.' },
      { label: 'e-Invoicing & e-Way bills', cloudbills: CLOUDBILLS_EINVOICE, rival: 'Supported through Tally\u2019s connected services and add-ons.' },
      { label: 'Statements & books', cloudbills: CLOUDBILLS_STATEMENTS, rival: 'Full accounting, inventory and payroll with an extensive report set.' },
      { label: 'Bring your old data', cloudbills: CLOUDBILLS_IMPORT, rival: 'Tally data stays in Tally. Tally XML and CSV exports can be imported into CloudBills.' },
      { label: 'Audit trail', cloudbills: CLOUDBILLS_AUDIT, rival: 'Audit and edit-log features depend on the edition \u2014 confirm with Tally Solutions.' },
      { label: 'CA / multi-client work', cloudbills: CLOUDBILLS_CA, rival: 'Multi-user on one local network with Gold; remote CA work through Cloud Access or file copies.' },
      { label: 'Payment reminders', cloudbills: CLOUDBILLS_REMINDERS, rival: 'Not a core built-in feature; handled through add-ons or partners \u2014 confirm with the vendor.' },
      { label: 'Works offline', cloudbills: CLOUDBILLS_OFFLINE, rival: 'Yes \u2014 the desktop licence works offline.' },
    ],
    migration: [
      'Take a backup of your Tally company, then export the masters and vouchers you need as XML or CSV from TallyPrime.',
      'Import the files into CloudBills and map your ledgers to the CloudBills chart of accounts.',
      'Reconcile opening balances, GSTIN and HSN/rate masters, then post one test voucher of each type before you switch over fully.',
      'Download a JSON backup of the CloudBills books once the data is in.',
    ],
    faqs: [
      {
        q: 'Can I move my Tally data to CloudBills?',
        a: 'Yes. CloudBills imports Tally XML and CSV exports. Check your opening balances and GSTIN after the import, and take a JSON backup of the CloudBills books once you are satisfied.',
      },
      {
        q: 'Is CloudBills cheaper than TallyPrime?',
        a: 'On list prices checked in December 2026: CloudBills Individual is \u20b94,000 a year (\u20b912,000 over three years) plus GST where applicable. TallyPrime Silver is \u20b922,500 one-time or \u20b9750 a month, and Gold is \u20b967,500 one-time or \u20b92,250 a month, plus 18% GST (third-party guides). Over three years CloudBills is \u20b912,000 before GST against \u20b927,000 for Silver rental.',
      },
      {
        q: 'Does CloudBills have all of TallyPrime\u2019s features?',
        a: 'No. TallyPrime is a desktop product: offline working, multi-user on a local network with Gold, TDL customisation and a large partner ecosystem. CloudBills focuses on GST billing, a Tally-style day book, return preparation, statements, migration and a CA firm console in the browser.',
      },
      {
        q: 'Does CloudBills work offline?',
        a: 'No. CloudBills runs in a browser and saves to a cloud workspace, so it needs an internet connection while you work. TallyPrime is the better pick if offline desktop working is a hard requirement.',
      },
    ],
    sources: [
      { label: 'Tally Solutions (vendor site; buy page returned 404 at build time)', url: 'https://tallysolutions.com/' },
      { label: 'Third-party TallyPrime price guides, November\u2013December 2026 (see the page note)', url: 'https://tallysolutions.com/' },
    ],
  },
  {
    slug: 'busy',
    sitePage: 'compare-busy',
    name: 'BUSY',
    vendor: 'BUSY Infotech',
    vendorUrl: 'https://busy.in/',
    pricingUrl: 'https://busy.in/pricing',
    summary:
      'Desktop GST billing and accounting from BUSY Infotech. BUSY 21 gives you a perpetual licence (with an annual BLS renewal) and BUSY Magic is a subscription; cloud access is a separate add-on.',
    entryPrice: 'BUSY 21 Express free; Standard \u20b916,500 one-time + \u20b96,500 BLS per 360 days',
    headline: 'CloudBills vs BUSY',
    lede: 'BUSY is the desktop workhorse with direct GST-portal uploads. CloudBills imports BUSY-style .DAT exports, keeps the Tally-style keys and runs the whole ledger, return preparation and CA console in one browser price.',
    rivalBestFor: [
      'You want to upload GSTR-1/IFF and generate e-invoices and e-Way bills directly from the desktop app (Smart/Power/Power+ add validation).',
      'You need fully offline desktop working on Windows, with an Android app alongside.',
      'You run several branches (BUSY 21 Enterprise) or several GSTINs (Magic Power in one company, or Smart with one company per GSTIN).',
      'You already use BUSY and the vendor says existing BUSY 21 data works in BUSY Magic.',
    ],
    cloudbillsBestFor: [
      'You want a browser workspace with one flat yearly price and nothing to install or renew.',
      'You are moving off BUSY 21: CloudBills imports BUSY-style .DAT exports with field mapping, then adds WhatsApp reminders, an MCA Rule 3-aligned audit trail and a CA firm console.',
      'You want GSTR-1 JSON for the offline utility, GSTR-2B reconciliation, GSTR-3B working and an ITC workbench in the same place as the vouchers \u2014 and you submit on the GST portal yourself.',
      'You bill through a CA practice: the CA Firm plan covers client firms, bulk voucher entry and client subscription controls.',
    ],
    pricesChecked: CHECKED,
    priceBasis: 'Read from busy.in/pricing on 21 December 2026. Prices are in INR; BUSY quotes its licences and subscriptions plus GST unless marked otherwise.',
    rivalPrices: [
      { plan: 'BUSY 21 Express', price: 'Free', note: 'basic billing and accounting' },
      { plan: 'BUSY 21 Basic', price: '\u20b911,000 one-time', note: 'non-GST; plus GST' },
      { plan: 'BUSY 21 Standard', price: '\u20b916,500 one-time', note: 'billing, accounting, complete GST; plus GST' },
      { plan: 'BUSY 21 Enterprise', price: '\u20b922,000 one-time', note: 'multi-branch; plus GST' },
      { plan: 'BLS annual renewal', price: '\u20b94,000 / \u20b96,500 / \u20b97,500 per 360 days', note: 'Basic / Standard / Enterprise; plus GST' },
      { plan: 'BUSY Magic SMART', price: '\u20b99,440 per 360 days', note: 'includes 18% GST; up to 10,000 e-way bill + e-invoice documents' },
      { plan: 'BUSY Online (cloud access)', price: '\u20b910,800 or \u20b916,800 per 360 days', note: 'Access or SQL; separate add-on, plus GST' },
    ],
    cloudbillsPrices: CLOUDBILLS_PRICES,
    threeYear: [
      {
        label: 'BUSY 21 Standard (licence + BLS renewal) vs CloudBills Individual (yearly)',
        rival: '\u20b936,000 + GST (\u20b916,500 + \u20b96,500 \u00d7 3), before cloud access',
        cloudbills: '\u20b912,000 + GST',
      },
      {
        label: 'BUSY 21 Standard with BUSY Online cloud access vs CloudBills Individual (yearly)',
        rival: '\u20b968,400 + GST (\u20b936,000 + \u20b910,800 \u00d7 3)',
        cloudbills: '\u20b912,000 + GST',
      },
      {
        label: 'BUSY Magic SMART subscription vs CloudBills Individual (yearly)',
        rival: '\u20b928,320 incl. GST (\u20b99,440 \u00d7 3)',
        cloudbills: '\u20b912,000 + GST',
      },
      {
        label: 'BUSY 21 Express (free edition) vs CloudBills Individual (yearly)',
        rival: 'Free; basic billing and accounting only',
        cloudbills: '\u20b912,000 + GST',
      },
    ],
    threeYearNote:
      'BUSY figures as listed on busy.in/pricing on 21 December 2026. BLS renewal keeps updates, support and BLS-linked connected GST services; without it the BUSY 21 licence stays active but gets no updates or support. CloudBills is \u20b94,000/year \u00d7 3 = \u20b912,000, GST extra where applicable. Over three years CloudBills is \u20b912,000 before GST against \u20b936,000 for BUSY 21 Standard.',
    rows: [
      { label: 'How it runs', cloudbills: CLOUDBILLS_RUNS, rival: 'Windows desktop (BUSY 21 or BUSY Magic) with an Android app; cloud access through the paid BUSY Online add-on.' },
      { label: 'Pricing model', cloudbills: CLOUDBILLS_PRICING, rival: 'BUSY 21 one-time licence (Express free, Basic \u20b911,000, Standard \u20b916,500, Enterprise \u20b922,000) plus BLS renewal (\u20b94,000\u2013\u20b97,500 per 360 days) or BUSY Magic subscription (SMART \u20b99,440 per 360 days incl. GST).' },
      { label: 'Voucher entry', cloudbills: CLOUDBILLS_VOUCHERS, rival: 'Long-standing desktop voucher workflow on Windows.' },
      { label: 'GST returns', cloudbills: CLOUDBILLS_GST, rival: 'Auto-prepares GSTR-1/IFF and can upload directly to the GST portal; Smart/Power/Power+ add validation and reconciliation.' },
      { label: 'e-Invoicing & e-Way bills', cloudbills: CLOUDBILLS_EINVOICE, rival: 'Generates e-Way bills and e-invoices from the desktop app; Smart/Power/Power+ add validation.' },
      { label: 'Statements & books', cloudbills: CLOUDBILLS_STATEMENTS, rival: 'Full accounting and inventory with BUSY\u2019s report set.' },
      { label: 'Bring your old data', cloudbills: CLOUDBILLS_IMPORT, rival: 'BUSY imports Tally/Marg data and existing BUSY 21 data works in BUSY Magic. CloudBills imports BUSY-style .DAT exports with field mapping.' },
      { label: 'Audit trail', cloudbills: CLOUDBILLS_AUDIT, rival: 'Depends on the edition \u2014 confirm with BUSY Infotech.' },
      { label: 'CA / multi-client work', cloudbills: CLOUDBILLS_CA, rival: 'Branches in BUSY 21 Enterprise; multi-GSTIN in Magic Power (one company) or Smart (one company per GSTIN). No firm-wide CA console.' },
      { label: 'Payment reminders', cloudbills: CLOUDBILLS_REMINDERS, rival: 'Not highlighted on the pricing page \u2014 check with the vendor.' },
      { label: 'Works offline', cloudbills: CLOUDBILLS_OFFLINE, rival: 'Yes \u2014 desktop operation.' },
    ],
    migration: [
      'Export your company from BUSY 21 as a BUSY-style .DAT file.',
      'Use the .DAT import in CloudBills and check its legacy field mapping against your chart of accounts, GSTIN, HSN codes and opening balances.',
      'Post a test voucher of each type (sales, purchase, credit note, payment) and reconcile the day book totals.',
      'Take a JSON backup of the CloudBills books once you are satisfied.',
    ],
    faqs: [
      {
        q: 'Can I import my BUSY data into CloudBills?',
        a: 'Yes. CloudBills imports BUSY-style .DAT exports with field mapping. Check the mapped masters, GSTIN and opening balances after import, and take a JSON backup once the books are in.',
      },
      {
        q: 'Does CloudBills upload GSTR-1 to the portal like BUSY?',
        a: 'No. CloudBills prepares GSTR-1 JSON (monthly, quarterly and IFF) for the GST portal\u2019s offline utility and you upload it there. It also imports GSTR-2B for reconciliation and works out GSTR-3B. BUSY\u2019s connected services can upload directly, which is a real advantage if that matters to you.',
      },
      {
        q: 'Is CloudBills cheaper than BUSY?',
        a: 'BUSY 21 Express is free. Against the paid editions, as listed on busy.in/pricing on 21 December 2026: CloudBills Individual is \u20b94,000 a year (\u20b912,000 over three years), plus GST where applicable. BUSY 21 Standard is \u20b916,500 one-time plus \u20b96,500 BLS per 360 days (\u20b936,000 over three years), plus GST, and BUSY Online cloud access is another \u20b910,800 per 360 days. BUSY Magic SMART is \u20b99,440 per 360 days including GST (\u20b928,320 over three years).',
      },
      {
        q: 'Does CloudBills work offline?',
        a: 'No. CloudBills runs in a browser and needs an internet connection while you work. BUSY\u2019s desktop editions are the better choice if offline working is essential.',
      },
    ],
    sources: [
      { label: 'BUSY pricing (read 21 December 2026)', url: 'https://busy.in/pricing' },
    ],
  },
  {
    slug: 'zoho-books',
    sitePage: 'compare-zoho-books',
    name: 'Zoho Books',
    vendor: 'Zoho',
    vendorUrl: 'https://www.zoho.com/in/books/',
    pricingUrl: 'https://www.zoho.com/in/books/pricing/',
    summary:
      'Cloud accounting from Zoho with GST reports and filing, 50+ reports, inventory, a free plan and paid plans priced per organisation per month.',
    entryPrice: 'Free plan; Standard \u20b9749 / org / month billed annually',
    headline: 'CloudBills vs Zoho Books',
    lede: 'Zoho Books is a broad cloud accounting suite with GST filing built in. CloudBills is a leaner, cheaper browser workspace built around a Tally-style day book, GST return working papers and a CA firm console.',
    rivalBestFor: [
      'You want GST reports and e-invoicing filing handled inside the software itself, with an Invoice Management System.',
      'You need breadth: payroll, projects, fixed assets, budgets, cash-flow forecasting and inventory (many on Professional/Premium and above).',
      'You want a free plan for a very small business, or custom modules, workflows and integrations with online sales channels.',
      'You prefer per-organisation plans with several users per plan (Standard 3 users, Professional 5, Premium 10, Elite 15).',
    ],
    cloudbillsBestFor: [
      'Price: CloudBills Individual is \u20b94,000/year (\u20b912,000 over three years) against Zoho Books Standard at \u20b9749/org/month billed annually (\u20b926,964 over three years).',
      'You want a Tally/BUSY-style day book with function keys rather than form-by-form entry \u2014 familiar to staff trained on Tally.',
      'You need BUSY .DAT or Tally XML/CSV import and a CA firm console with a firm dashboard, client firms and bulk voucher entry.',
      'You want WhatsApp payment reminders with UPI links built into the plan.',
    ],
    pricesChecked: CHECKED,
    priceBasis: 'Read from zoho.com/in/books/pricing on 21 December 2026 (INR, per organisation per month). Prices are exclusive of taxes unless Zoho states otherwise.',
    rivalPrices: [
      { plan: 'Free', price: '\u20b90', note: '1 user + 1 accountant; invoices, bills, expenses, payment reminders, GST reports and filing, 50+ reports' },
      { plan: 'Standard', price: '\u20b9899 / mo monthly; \u20b9749 / mo billed annually', note: '3 users' },
      { plan: 'Professional', price: '\u20b91,799 / mo monthly; \u20b91,499 / mo billed annually', note: '5 users' },
      { plan: 'Premium', price: '\u20b93,599 / mo monthly; \u20b92,999 / mo billed annually', note: '10 users' },
      { plan: 'Elite', price: '\u20b95,999 / mo monthly; \u20b94,999 / mo billed annually', note: '15 users' },
      { plan: 'Ultimate', price: '\u20b99,599 / mo monthly; \u20b97,999 / mo billed annually', note: 'pricing page as listed' },
    ],
    cloudbillsPrices: CLOUDBILLS_PRICES,
    threeYear: [
      {
        label: 'Zoho Books Standard (billed annually) vs CloudBills Individual (yearly)',
        rival: '\u20b926,964 (\u20b9749 \u00d7 12 \u00d7 3), plus taxes as applicable',
        cloudbills: '\u20b912,000 + GST',
      },
      {
        label: 'Zoho Books Professional (billed annually) vs CloudBills Individual (yearly)',
        rival: '\u20b953,964 (\u20b91,499 \u00d7 12 \u00d7 3), plus taxes as applicable',
        cloudbills: '\u20b912,000 + GST',
      },
      {
        label: 'Zoho Books Free plan vs CloudBills Individual (yearly)',
        rival: '\u20b90 (1 user + 1 accountant; check the free plan\u2019s limits)',
        cloudbills: '\u20b912,000 + GST',
      },
    ],
    threeYearNote:
      'Zoho Books figures as listed on zoho.com/in/books/pricing on 21 December 2026; the annual rates are the per-month price shown for yearly billing. CloudBills is \u20b94,000/year \u00d7 3 = \u20b912,000, GST extra where applicable. Over three years CloudBills is \u20b912,000 before GST against \u20b926,964 for Zoho Books Standard.',
    rows: [
      { label: 'How it runs', cloudbills: CLOUDBILLS_RUNS, rival: 'Cloud, in any modern browser, with iOS and Android apps.' },
      { label: 'Pricing model', cloudbills: CLOUDBILLS_PRICING, rival: 'Per organisation per month, monthly or annual billing: Free; Standard \u20b9899 (\u20b9749 annual); Professional \u20b91,799 (\u20b91,499); Premium \u20b93,599 (\u20b92,999); Elite \u20b95,999 (\u20b94,999); Ultimate \u20b99,599 (\u20b97,999).' },
      { label: 'Voucher entry', cloudbills: CLOUDBILLS_VOUCHERS, rival: 'Form-based invoice and voucher entry with custom fields and workflows.' },
      { label: 'GST returns', cloudbills: CLOUDBILLS_GST, rival: 'GST reports and filing built in, including an Invoice Management System.' },
      { label: 'e-Invoicing & e-Way bills', cloudbills: CLOUDBILLS_EINVOICE, rival: 'e-Invoicing is part of the Standard plan upward; confirm e-Way bill support for your turnover with Zoho.' },
      { label: 'Statements & books', cloudbills: CLOUDBILLS_STATEMENTS, rival: '50+ reports including P&L and balance sheet; budgets, cash flow, fixed assets and payroll on Premium and above; inventory and projects.' },
      { label: 'Bring your old data', cloudbills: CLOUDBILLS_IMPORT, rival: 'CSV/Excel import tools \u2014 check Zoho\u2019s migration options for Tally or BUSY exports.' },
      { label: 'Audit trail', cloudbills: CLOUDBILLS_AUDIT, rival: 'Audit trail is listed among Zoho Books\u2019 features.' },
      { label: 'CA / multi-client work', cloudbills: CLOUDBILLS_CA, rival: 'Several users per organisation by plan (Standard 3, Professional 5, Premium 10, Elite 15); 1 accountant on the Free plan.' },
      { label: 'Payment reminders', cloudbills: CLOUDBILLS_REMINDERS, rival: 'Automated payment reminders are listed in the plans.' },
      { label: 'Works offline', cloudbills: CLOUDBILLS_OFFLINE, rival: 'No \u2014 cloud app.' },
    ],
    migration: [
      'Export your masters (contacts, items, chart of accounts) and opening balances to CSV or Excel.',
      'Import them into CloudBills, then key in or import GSTIN, HSN codes, rates and opening balances and reconcile the trial balance.',
      'Post one test voucher of each type and check the tax split (CGST+SGST vs IGST) against the old books.',
      'Download a JSON backup of the CloudBills books once the data is in.',
    ],
    faqs: [
      {
        q: 'Does CloudBills file GST returns like Zoho Books?',
        a: 'No. CloudBills does not connect to the GST portal. It prepares GSTR-1 as JSON for the portal\u2019s offline utility, imports GSTR-2B for reconciliation and computes your GSTR-3B liability; you upload and submit on the portal. Zoho Books files GST returns inside the product, which is a real advantage if you want that handled for you.',
      },
      {
        q: 'Why is CloudBills cheaper than Zoho Books?',
        a: 'CloudBills Individual is \u20b94,000 a year (\u20b912,000 over three years), plus GST where applicable. Zoho Books Standard is \u20b9749 per organisation per month billed annually \u2014 \u20b98,988 a year, or \u20b926,964 over three years \u2014 as listed on zoho.com/in/books/pricing on 21 December 2026. Zoho also has a free plan; check its limits for your business.',
      },
      {
        q: 'Which one should I pick?',
        a: 'If you need payroll, projects, fixed assets, custom modules or e-invoicing handled by the platform, Zoho Books is the broader product. If you want a Tally-style day book, BUSY .DAT or Tally import, return working papers in the portal\u2019s offline format, WhatsApp reminders and a CA firm console at one flat yearly price, CloudBills fits better.',
      },
    ],
    sources: [
      { label: 'Zoho Books pricing (read 21 December 2026)', url: 'https://www.zoho.com/in/books/pricing/' },
    ],
  },
  {
    slug: 'vyapar',
    sitePage: 'compare-vyapar',
    name: 'Vyapar',
    vendor: 'Vyapar (Simplyphi Software)',
    vendorUrl: 'https://www.vyaparapp.in/',
    pricingUrl: 'https://www.vyaparapp.in/pricing',
    summary:
      'Mobile-first GST billing and inventory app with a desktop app, a free plan and paid plans at the low end of the market.',
    entryPrice: 'Free plan; paid mobile from about \u20b9699/year (third-party listings, Dec 2026)',
    headline: 'CloudBills vs Vyapar',
    lede: 'Vyapar is the cheapest way to start billing from a phone. CloudBills is the full double-entry ledger with return working papers and a CA firm console \u2014 and costs more because it includes more.',
    rivalBestFor: [
      'You want the lowest sticker price: a free plan and paid plans around \u20b9699\u2013\u20b93,399 a year (third-party listings, December 2026).',
      'Billing happens on a phone or tablet at the counter and speed of invoicing matters most.',
      'You need basic GST invoices, inventory and payment reminders, not a full double-entry ledger with return working papers.',
    ],
    cloudbillsBestFor: [
      'You need a proper day book and statements \u2014 trial balance, P&L, balance sheet and ratios \u2014 that your CA can audit.',
      'You need GST return preparation: GSTR-1 JSON for the portal\u2019s offline utility, GSTR-2B reconciliation, GSTR-3B working and an ITC workbench.',
      'You want Tally-style vouchers on function keys, BUSY .DAT and Tally XML/CSV import, an MCA Rule 3-aligned audit trail and a CA firm console.',
      'You want the same books on a desktop browser as well as a phone \u2014 CloudBills works in any modern browser on a computer, tablet or phone.',
    ],
    pricesChecked: CHECKED,
    priceBasis:
      'Vyapar\u2019s pricing page loads its prices in the browser and could not be read directly on 21 December 2026. The figures below come from third-party listings (G2, Software Advice) dated December 2026. Confirm current prices on vyaparapp.in.',
    rivalPrices: [
      { plan: 'Vyapar free plan', price: '\u20b90', note: 'basic billing and inventory' },
      { plan: 'Vyapar paid mobile', price: 'from about \u20b9699 / year', note: 'third-party listings, Dec 2026' },
      { plan: 'Vyapar Desktop Gold', price: 'from about \u20b93,399 / year', note: 'third-party listings, Dec 2026; a 3-year Gold listing was \u20b98,848' },
    ],
    cloudbillsPrices: CLOUDBILLS_PRICES,
    threeYear: [
      {
        label: 'Vyapar Desktop Gold (from) vs CloudBills Individual (yearly)',
        rival: 'about \u20b910,197 (\u20b93,399 \u00d7 3, third-party listing)',
        cloudbills: '\u20b912,000 + GST',
      },
      {
        label: 'Vyapar paid mobile (from) vs CloudBills Individual (yearly)',
        rival: 'about \u20b92,097 (\u20b9699 \u00d7 3, third-party listing)',
        cloudbills: '\u20b912,000 + GST',
      },
      {
        label: 'Vyapar free plan vs CloudBills Individual (yearly)',
        rival: '\u20b90 (basic features only)',
        cloudbills: '\u20b912,000 + GST',
      },
    ],
    threeYearNote:
      'Vyapar figures are third-party listings (December 2026); read vyaparapp.in for current plans. CloudBills Individual yearly at \u20b94,000 is \u20b912,000 over three years, GST extra where applicable \u2014 more expensive on purpose, because it includes full double-entry accounting, return working papers, migration and the audit trail. For a CA practice the CA Firm plan is \u20b920,000/year.',
    rows: [
      { label: 'How it runs', cloudbills: CLOUDBILLS_RUNS, rival: 'Mobile apps (Android/iOS) plus a desktop app; designed to work offline.' },
      { label: 'Pricing model', cloudbills: CLOUDBILLS_PRICING, rival: 'Free plan; paid mobile and desktop plans listed on vyaparapp.in. Third-party listings, Dec 2026: paid mobile from about \u20b9699/year; desktop Gold from \u20b93,399/year.' },
      { label: 'Voucher entry', cloudbills: CLOUDBILLS_VOUCHERS, rival: 'Fast item-based invoice entry built for phones and shops.' },
      { label: 'GST returns', cloudbills: CLOUDBILLS_GST, rival: 'GST invoices and GST-ready reports; check how returns and filing work for your business with the vendor.' },
      { label: 'e-Invoicing & e-Way bills', cloudbills: CLOUDBILLS_EINVOICE, rival: 'e-Invoicing and e-Way bills are offered in the app; confirm your plan.' },
      { label: 'Statements & books', cloudbills: CLOUDBILLS_STATEMENTS, rival: 'Billing, inventory and payment tracking; the depth of accounting reports varies by plan.' },
      { label: 'Bring your old data', cloudbills: CLOUDBILLS_IMPORT, rival: 'Excel import; check with the vendor whether your Tally or BUSY export format is supported.' },
      { label: 'Audit trail', cloudbills: CLOUDBILLS_AUDIT, rival: 'Not highlighted in pricing \u2014 confirm with the vendor.' },
      { label: 'CA / multi-client work', cloudbills: CLOUDBILLS_CA, rival: 'No CA firm console listed.' },
      { label: 'Payment reminders', cloudbills: CLOUDBILLS_REMINDERS, rival: 'Payment reminders are a listed feature.' },
      { label: 'Works offline', cloudbills: CLOUDBILLS_OFFLINE, rival: 'Yes \u2014 designed to work offline.' },
    ],
    migration: [
      'Export your parties, items and balances from Vyapar to Excel/CSV where the app allows it.',
      'Check which columns map to CloudBills masters (ledger name, GSTIN, HSN, rate, opening balance) before switching.',
      'Import or key in the masters, then reconcile the trial balance and post one test voucher of each type.',
      'Download a JSON backup of the CloudBills books once you are satisfied.',
    ],
    faqs: [
      {
        q: 'Is Vyapar cheaper than CloudBills?',
        a: 'Yes, on list price. Vyapar has a free plan and paid plans from about \u20b9699/year (mobile) and \u20b93,399/year (desktop) per third-party listings dated December 2026. CloudBills Individual is \u20b94,000/year plus GST where applicable, because it includes a full double-entry ledger, return working papers, migration and an audit trail.',
      },
      {
        q: 'Can CloudBills run on a phone?',
        a: 'Yes. CloudBills runs in any modern browser, so it works on a computer, tablet or phone. There is no app to install, which means it needs an internet connection while you work; Vyapar is the better fit if you must bill offline.',
      },
      {
        q: 'Can I bring my Vyapar data across?',
        a: 'CloudBills\u2019 importers cover BUSY-style .DAT and Tally XML/CSV. For a Vyapar export, save it as Excel/CSV and check which columns map before switching \u2014 raise an in-app support ticket if you want a hand with the mapping.',
      },
    ],
    sources: [
      { label: 'Vyapar pricing (loads in the browser; confirm current prices)', url: 'https://www.vyaparapp.in/pricing' },
      { label: 'Third-party listings (G2, Software Advice), December 2026', url: 'https://www.g2.com/products/vyapar/reviews' },
    ],
  },
  {
    slug: 'mybillbook',
    sitePage: 'compare-mybillbook',
    name: 'myBillBook',
    vendor: 'FloBiz',
    vendorUrl: 'https://mybillbook.in/',
    pricingUrl: 'https://mybillbook.in/pricing',
    summary:
      'GST invoicing and inventory for small businesses from FloBiz, on mobile, web and desktop, with a CA login included and e-invoicing on the top plan.',
    entryPrice: 'Plus \u20b93,490/year; Pro \u20b93,990/year; Pro Max from \u20b9570/month billed annually',
    headline: 'CloudBills vs myBillBook',
    lede: 'myBillBook is quick invoicing and inventory with a low entry price. CloudBills is the accounting ledger, GST return working papers and CA firm console that sits behind the invoice.',
    rivalBestFor: [
      'You want low-cost GST invoicing and inventory on a phone with a CA login included (Plus at \u20b93,490/year).',
      'You need to generate e-invoices and unlimited e-Way bills, which are on Pro Max.',
      'You want a Tally export or SMS/WhatsApp marketing messages bundled into the plan.',
    ],
    cloudbillsBestFor: [
      'You need full double-entry accounting and statements for your CA, not just invoicing and inventory.',
      'You need GST return preparation built around the portal\u2019s offline utility: GSTR-1 JSON, GSTR-2B reconciliation, GSTR-3B working and an ITC workbench.',
      'You want Tally-style function-key vouchers, BUSY .DAT and Tally XML/CSV import, an MCA Rule 3-aligned audit trail and WhatsApp reminders with UPI links.',
      'You are a CA practice: the CA Firm plan has a firm dashboard, client firms, bulk voucher entry and client subscription controls at \u20b920,000/year.',
    ],
    pricesChecked: CHECKED,
    priceBasis: 'Read from mybillbook.in/pricing on 21 December 2026 (INR). 7-day money-back; free trial for first-time users; free sign-up.',
    rivalPrices: [
      { plan: 'Plus', price: '\u20b93,490 / year', note: '\u20b9291/month billed annually (\u20b9403 monthly); 1 business, 1 user + 1 CA' },
      { plan: 'Pro', price: '\u20b93,990 / year', note: '\u20b9333/month billed annually (\u20b9665 monthly); adds desktop app, unlimited godowns, SMS+WhatsApp marketing (500 msgs/yr)' },
      { plan: 'Pro Max', price: 'from \u20b9570 / month billed annually', note: '\u20b91,026 monthly; 2 businesses, 3 users + 1 CA; unlimited e-Way bills, e-invoice generation, POS, Tally export on request' },
    ],
    cloudbillsPrices: CLOUDBILLS_PRICES,
    threeYear: [
      {
        label: 'myBillBook Plus vs CloudBills Individual (yearly)',
        rival: '\u20b910,470 (\u20b93,490 \u00d7 3)',
        cloudbills: '\u20b912,000 + GST',
      },
      {
        label: 'myBillBook Pro vs CloudBills Individual (yearly)',
        rival: '\u20b911,970 (\u20b93,990 \u00d7 3)',
        cloudbills: '\u20b912,000 + GST',
      },
      {
        label: 'myBillBook Pro Max (annual-equivalent rate) vs CloudBills Individual (yearly)',
        rival: 'about \u20b920,520 (\u20b9570 \u00d7 12 \u00d7 3)',
        cloudbills: '\u20b912,000 + GST',
      },
    ],
    threeYearNote:
      'myBillBook figures as listed on mybillbook.in/pricing on 21 December 2026; the Pro Max line uses the listed \u201cstarts at\u201d monthly rate for annual billing. CloudBills is \u20b94,000/year \u00d7 3 = \u20b912,000, GST extra where applicable. myBillBook\u2019s Plus and Pro are cheaper than CloudBills on list price; CloudBills includes full double-entry accounting, return working papers, migration and an audit trail.',
    rows: [
      { label: 'How it runs', cloudbills: CLOUDBILLS_RUNS, rival: 'Android, iOS and web on Plus; desktop app and unlimited godowns on Pro; POS on Pro Max.' },
      { label: 'Pricing model', cloudbills: CLOUDBILLS_PRICING, rival: 'Plus \u20b93,490/year (\u20b9291/mo annual; \u20b9403 monthly), Pro \u20b93,990/year (\u20b9333/mo annual; \u20b9665 monthly), Pro Max from \u20b9570/mo billed annually (\u20b91,026 monthly).' },
      { label: 'Voucher entry', cloudbills: CLOUDBILLS_VOUCHERS, rival: 'Simple GST invoicing and inventory entry on mobile, web and desktop.' },
      { label: 'GST returns', cloudbills: CLOUDBILLS_GST, rival: 'GST invoices and GST reports; full return working papers \u2014 confirm with the vendor.' },
      { label: 'e-Invoicing & e-Way bills', cloudbills: CLOUDBILLS_EINVOICE, rival: 'e-Invoicing and unlimited e-Way bills on Pro Max.' },
      { label: 'Statements & books', cloudbills: CLOUDBILLS_STATEMENTS, rival: 'Invoicing, inventory, godowns (Pro), expenses and reports for small businesses.' },
      { label: 'Bring your old data', cloudbills: CLOUDBILLS_IMPORT, rival: 'Tally export on request (Pro Max); Excel import on other plans \u2014 check BUSY data with the vendor.' },
      { label: 'Audit trail', cloudbills: CLOUDBILLS_AUDIT, rival: 'User activity tracker on Pro Max; a formal MCA Rule 3 audit trail \u2014 confirm with the vendor.' },
      { label: 'CA / multi-client work', cloudbills: CLOUDBILLS_CA, rival: '1 user + 1 CA on Plus and Pro; 3 users + 1 CA on Pro Max. No firm console across many client books.' },
      { label: 'Payment reminders', cloudbills: CLOUDBILLS_REMINDERS, rival: 'Payment reminders are listed; SMS/WhatsApp marketing on Pro (500 messages/year).' },
      { label: 'Works offline', cloudbills: CLOUDBILLS_OFFLINE, rival: 'Mobile apps work offline; the web app needs internet.' },
    ],
    migration: [
      'Export your parties, items and balances from myBillBook to Excel where the plan allows it.',
      'Check the column mapping (ledger name, GSTIN, HSN, rate, opening balance) before importing into CloudBills.',
      'Reconcile the trial balance, post one test voucher of each type and check the tax split.',
      'Download a JSON backup of the CloudBills books once the data is in.',
    ],
    faqs: [
      {
        q: 'Does myBillBook generate e-invoices?',
        a: 'Yes, on Pro Max (per mybillbook.in/pricing, 21 December 2026). CloudBills keeps e-invoice and e-Way bill registers for the IRN, acknowledgement and e-Way numbers returned by the portal; it does not connect to the IRP directly. If generating e-invoices from the app matters to you, compare Pro Max honestly against that need.',
      },
      {
        q: 'Can I move my myBillBook data to CloudBills?',
        a: 'myBillBook lists Tally export on request on Pro Max. CloudBills imports BUSY-style .DAT and Tally XML/CSV; for a myBillBook Excel export, check which columns map before switching \u2014 raise an in-app support ticket if you want help.',
      },
      {
        q: 'Which is cheaper, myBillBook or CloudBills?',
        a: 'On list prices from mybillbook.in/pricing read on 21 December 2026: myBillBook Plus is \u20b93,490/year and Pro \u20b93,990/year, both below CloudBills Individual at \u20b94,000/year plus GST where applicable; Pro Max starts at \u20b9570/month billed annually (about \u20b96,840/year). CloudBills includes full double-entry accounting, return working papers, migration and an audit trail at that price.',
      },
    ],
    sources: [
      { label: 'myBillBook pricing (read 21 December 2026)', url: 'https://mybillbook.in/pricing' },
    ],
  },
];

export const COMPARE_FAQS: FaqItem[] = [
  {
    q: 'Who writes these comparisons?',
    a: 'CloudBills does. To keep them useful rather than promotional, every page has a \u201cwhere the other product is the better choice\u201d section, and every price says where it came from and the date it was checked.',
  },
  {
    q: 'How are the prices checked?',
    a: 'From each vendor\u2019s own pricing page on the date shown on the page. Where a vendor page could not be read at build time (it loads prices in the browser, or the buy page returned 404), we say so and use third-party price guides or listings dated in the same period.',
  },
  {
    q: 'Are these prices final?',
    a: 'No. Software vendors change prices and plan contents. Treat every figure as a starting point for the date shown and confirm on the vendor\u2019s own website before you decide.',
  },
  {
    q: 'What does CloudBills not do that some rivals do?',
    a: 'CloudBills does not submit anything to the GST portal or the IRP. It prepares GSTR-1 JSON for the portal\u2019s offline utility, imports GSTR-2B for reconciliation, computes GSTR-3B and keeps e-invoice and e-Way bill registers. Some rivals (TallyPrime, BUSY, Zoho Books, myBillBook Pro Max) upload or generate those documents directly, and the comparison pages say so.',
  },
];

export function compareRivalForPage(sitePage: SitePage): CompareRival | null {
  return COMPARE_RIVALS.find((rival) => rival.sitePage === sitePage) ?? null;
}

export function otherRivals(rival: CompareRival): CompareRival[] {
  return COMPARE_RIVALS.filter((other) => other.slug !== rival.slug);
}
