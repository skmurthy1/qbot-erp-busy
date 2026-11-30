import type {
  CaFirm,
  ClientUser,
  ISODate,
  PlanConfig,
  ReminderLogEntry,
  TenantClient,
} from '@/types/admin';
import type {
  BillingEvent,
  BillingInvoice,
  InvoiceStatus,
  SavedPaymentMethod,
} from '@/types/billing';
import type { SupportTicket, TicketAuthor, TicketCategory, TicketPriority, TicketStatus } from '@/types/support';
import type {
  AttendanceRecord,
  AttributeDimension,
  AuditEntry,
  CostCentre,
  Employee,
  ErpDataset,
  ErpOrder,
  ErpPeriod,
  FixedAsset,
  Gstr2bEntry,
  GstFiling,
  Godown,
  LandedCharge,
  LandedCost,
  LedgerAccount,
  PurchaseRequisition,
  StockItem,
  UnitOfMeasure,
  Voucher,
  VoucherDefaultAllocation,
  VoucherLine,
  VoucherType,
} from '@/types/erp';
import type { CompanyGroup, PersistedState } from '@/types/state';
import {
  DEFAULT_PLANS,
  DEFAULT_RULES,
  DEFAULT_SETTINGS,
  DEFAULT_TEMPLATE,
  DEFAULT_TRIAL_DAYS,
  DEMO_FIRM_PASSWORD,
  VOUCHER_META,
} from '@/lib/constants';
import { formatMethodLabel, buildRenewalInvoice } from '@/lib/billing';
import { seededCredential } from '@/lib/credentials';
import {
  defaultConfig,
  defaultFeatures,
  defaultPeriodLock,
  financialYearPeriod,
  systemAccounts,
} from '@/lib/dataset';
import { addDays, financialYearLabel, todayLocal } from '@/lib/date';
import {
  defaultCurrencies,
  defaultFxRates,
} from '@/lib/fx';
import {
  computeVoucherTotals,
  nextOrderNumber,
  nextVoucherNumber,
  voucherToLedgerEntries,
} from '@/lib/gst';
import { round2 } from '@/lib/money';
import { buildPayrollVoucher, buildSalaryRun, prevMonth, payrollVoucherDate, standardWorkingDays } from '@/lib/payroll';
import { requisitionToOrder, requisitionValue } from '@/lib/requisitions';
import { defaultPrintTemplates } from '@/lib/printTemplates';
import { operatorsFromSeed } from '@/lib/security';
import { buildWaLink, normalizeIndianMobile } from '@/lib/whatsapp';
import { defaultUnits } from '@/lib/units';

const PARTIES = [
  { name: 'Mehta Garments', gstin: '27AABCM1234K1Z5', state: '27', group: 'debtor' as const, phone: '9820012345' },
  { name: 'Deccan Hardware', gstin: '29AACDI2244H1Z6', state: '29', group: 'creditor' as const, phone: '9886001234' },
  { name: 'Bluepeak Logistics', gstin: '07AABCB6655L1Z9', state: '07', group: 'creditor' as const, phone: '9811005678' },
  { name: 'Anand Pharma', gstin: '29AAGCA9911J1Z4', state: '29', group: 'debtor' as const, phone: '9902003456' },
  { name: 'Kiran Textiles', gstin: '27AACCK7788R1Z2', state: '27', group: 'creditor' as const, phone: '9822007890' },
  { name: 'Saanvi Stationers', gstin: '27AAECS9988Q1Z7', state: '27', group: 'debtor' as const, phone: '9823004567' },
  { name: 'Vidya & Co.', gstin: '29AAFCC3322M1Z3', state: '29', group: 'debtor' as const, phone: '9880001122' },
];

/**
 * P-215 — the demo group (see seedCompanyGroups). Sunrise, Kiran Textiles and Deccan Hardware
 * are one family, and the group report is only worth opening if the books actually hold
 * balances against each other. interCompanyPairs matches a party ledger to a company through
 * its GSTIN, so a sister concern needs a ledger carrying the *other* company's GSTIN.
 *
 * Sunrise's side already exists: 'Kiran Textiles' and 'Deccan Hardware' are both in PARTIES, so
 * every company — Sunrise included — has them as creditors. The mirror side does not, because
 * 'Sunrise Traders' is deliberately kept out of PARTIES for the same reason 'Coastal Exports
 * LLC' is: adding a name to that list renumbers every voucher the rotation produces.
 */
const GROUP_MIRRORS: Record<string, { name: string; gstin: string }> = {
  'cl-kiran': { name: 'Sunrise Traders', gstin: '27AABCS1429B1Z1' },
  'cl-deccan': { name: 'Sunrise Traders', gstin: '27AABCS1429B1Z1' },
};

const STOCK_ITEMS: StockItem[] = [
  {
    id: 'stk-cotton-shirts',
    name: 'Cotton shirts',
    sku: 'CS-001',
    hsn: '6205',
    unit: 'pcs',
    gstRate: 18,
    openingQty: 120,
    openingRate: 420,
    reorderLevel: 40,
    godown: 'Main godown',
    orderUnit: 'Box',
    orderFactor: 12,
    attributes: { Size: '40', Colour: 'White', Brand: 'Nexora' },
  },
  {
    id: 'stk-denim-jeans',
    name: 'Denim jeans',
    sku: 'DJ-002',
    hsn: '6203',
    unit: 'pcs',
    gstRate: 18,
    openingQty: 80,
    openingRate: 650,
    reorderLevel: 30,
    godown: 'Main godown',
    orderUnit: 'Carton',
    orderFactor: 24,
    attributes: { Size: '38', Colour: 'Blue', Brand: 'Nexora' },
  },
  {
    id: 'stk-fabric-rolls',
    name: 'Fabric rolls',
    sku: 'FR-003',
    hsn: '5208',
    unit: 'roll',
    gstRate: 12,
    openingQty: 45,
    openingRate: 1800,
    reorderLevel: 15,
    godown: 'Main godown',
  },
  {
    id: 'stk-office-stationery',
    name: 'Office stationery',
    sku: 'OS-004',
    hsn: '4820',
    unit: 'box',
    gstRate: 12,
    openingQty: 60,
    openingRate: 240,
    reorderLevel: 20,
    godown: 'Front office',
  },
  {
    id: 'stk-packaging-cartons',
    name: 'Packaging cartons',
    sku: 'PC-005',
    hsn: '4819',
    unit: 'box',
    gstRate: 18,
    openingQty: 200,
    openingRate: 45,
    reorderLevel: 50,
    godown: 'Packing bay',
  },
  {
    id: 'stk-led-fittings',
    name: 'LED fittings',
    sku: 'LF-006',
    hsn: '9405',
    unit: 'pcs',
    gstRate: 18,
    openingQty: 90,
    openingRate: 320,
    reorderLevel: 25,
    godown: 'Main godown',
    serialTracking: true,
  },
  {
    id: 'stk-silk-sarees',
    name: 'Silk sarees',
    sku: 'SS-007',
    hsn: '5007',
    unit: 'pcs',
    gstRate: 5,
    openingQty: 15,
    openingRate: 2200,
    reorderLevel: 12,
    godown: 'Showroom',
    batchTracking: true,
    orderUnit: 'Roll',
    orderFactor: 6,
    attributes: { Colour: 'Maroon', Brand: 'Kanchi' },
  },
];

/** P-166 — an item's answers are a map, so a copy of the item has to copy the map too. */
function copySeedItem(item: StockItem): StockItem {
  return { ...item, attributes: item.attributes ? { ...item.attributes } : undefined };
}

const SEED_GODOWNS: Godown[] = [
  { id: 'gdw-main', name: 'Main godown', isPrimary: true },
  { id: 'gdw-showroom', name: 'Showroom' },
];

/**
 * P-025 / P-158 — the demo company ships with the built-in list plus one conversion the
 * garments business actually uses: cartons hold six packed boxes, and a box holds twelve
 * pieces, so a carton is seventy-two pieces on the shelf. The chain is walked, not flattened,
 * which is the point of keeping the factor on the unit rather than in someone's head.
 */
const SEED_UNITS: UnitOfMeasure[] = [
  ...defaultUnits(),
  { id: 'unit-carton', name: 'Carton', uqc: 'CTN', decimals: 0, baseUnit: 'Box', factor: 6 },
];

/**
 * P-166 — Additional Item Details. Three groups a garment trader genuinely sorts a stock list
 * by; the item rows below answer them, so the pick-list filter has something to filter.
 */
const SEED_ATTRIBUTES: AttributeDimension[] = [
  { id: 'att-size', name: 'Size', values: ['32', '38', '40', '42', '44'] },
  { id: 'att-colour', name: 'Colour', values: ['White', 'Blue', 'Black', 'Maroon'] },
  { id: 'att-brand', name: 'Brand', values: ['Nexora', 'Kanchi', 'Unbranded'] },
];

function seedEmployees(clientId: string): Employee[] {
  return [
    {
      id: `${clientId}-emp-1`,
      clientId,
      name: 'Mohan Sharma',
      designation: 'Sales executive',
      department: 'Sales',
      phone: '9826011223',
      pan: 'ABXPS4411K',
      uan: '101023456789',
      joinDate: '2024-06-10',
      monthlySalary: 32000,
      tdsPercent: 5,
      active: true,
    },
    {
      id: `${clientId}-emp-2`,
      clientId,
      name: 'Priya Nair',
      designation: 'Store manager',
      department: 'Operations',
      phone: '9845223344',
      pan: 'BQZPN2277D',
      uan: '101098765432',
      joinDate: '2023-11-01',
      monthlySalary: 45000,
      tdsPercent: 10,
      active: true,
    },
    {
      id: `${clientId}-emp-3`,
      clientId,
      name: 'Arjun Patel',
      designation: 'Packing assistant',
      department: 'Warehouse',
      phone: '9912334455',
      pan: 'CGDAP9312M',
      joinDate: '2025-04-15',
      monthlySalary: 18500,
      tdsPercent: 0,
      active: true,
    },
  ];
}

/**
 * P-057 — a starter attendance register for the demo company, so the Attendance tab opens on
 * a month that already shows what a loss-of-pay day costs rather than an empty grid.
 *
 * This is seed data only. The backfill below deliberately never writes attendance: a firm
 * that has been paying salaries without a register must keep being paid the full month until
 * someone actually enters their days, because inventing LOP for a live company would change
 * money that has already gone out.
 */
function seedAttendance(
  clientId: string,
  month: string,
  employees: Employee[],
  updatedAt: string,
): AttendanceRecord[] {
  const working = standardWorkingDays(month);
  // Mohan took two days off, Priya a full month, Arjun a week.
  const lop = [2, 0, 4];
  return employees.map((employee, index) => ({
    id: `${clientId}-att-${index + 1}-${month}`,
    clientId,
    employeeId: employee.id,
    month,
    workingDays: working,
    presentDays: working - Math.min(working, lop[index] ?? 0),
    lopDays: Math.min(working, lop[index] ?? 0),
    holidayDays: 0,
    updatedAt,
    updatedBy: 'Workspace user',
  }));
}

/**
 * P-054 — the indents the demo company is working through. Six rows, chosen so every state the
 * screen can reach is reachable on the first open, including the two the manager is judged on: a
 * pending request that has been sitting past a week and is now past its needed-by date, and a
 * rejection whose reason is on the record. The approved-and-converted row is not decoration —
 * the purchase order beside it is the one the convert action produces, so the paper trail from
 * indent to order reads the same as a real conversion.
 */
function seedRequisitions(
  clientId: string,
  ownerName: string,
  today: ISODate,
  items: StockItem[],
  orders: ErpOrder[],
): { rows: PurchaseRequisition[]; order?: ErpOrder } {
  const fy = financialYearLabel(today);
  const day = (offset: number) => addDays(today, offset);
  const at = (offset: number, clock: string) => `${day(offset)}T${clock}`;
  const itemId = (name: string) =>
    items.find((item) => item.name.trim().toLowerCase() === name.trim().toLowerCase())?.id;
  const number = (index: number) => `REQ/${fy}/${String(index).padStart(4, '0')}`;

  const rows: PurchaseRequisition[] = [
    {
      id: `${clientId}-req-1`,
      clientId,
      number: number(1),
      date: day(-21),
      raisedBy: 'Ravi Kumar',
      department: 'Stores',
      requiredBy: day(-6),
      reason:
        'Wholesale commitment to Saanvi Stationers — 60 shirts and 24 jeans for the December order.',
      supplierSuggestion: 'Kiran Textiles',
      deliveryTo: 'Main godown',
      lines: [
        {
          description: 'Cotton shirts',
          stockItemId: itemId('Cotton shirts'),
          quantity: 60,
          unit: 'pcs',
          estRate: 430,
        },
        {
          description: 'Denim jeans',
          stockItemId: itemId('Denim jeans'),
          quantity: 24,
          unit: 'pcs',
          estRate: 660,
        },
      ],
      estimatedValue: 0,
      status: 'ordered',
      approval: {
        requestedAt: at(-21, '10:05:00.000Z'),
        requestedBy: 'Ravi Kumar',
        decidedAt: at(-19, '16:20:00.000Z'),
        decidedBy: ownerName,
        decision: 'approved',
        comment: 'Approved at the estimate. Buy on the existing rate, no negotiation needed.',
      },
      notes: 'Converted the same week; the order carries the indent number.',
      createdAt: at(-21, '10:05:00.000Z'),
    },
    {
      id: `${clientId}-req-2`,
      clientId,
      number: number(2),
      date: day(-9),
      raisedBy: 'Meena Iyer',
      department: 'Showroom',
      requiredBy: day(4),
      reason: 'Two showroom LED fittings failed the electrical safety check.',
      supplierSuggestion: 'Deccan Hardware',
      deliveryTo: 'Showroom',
      lines: [
        {
          description: 'LED fittings',
          stockItemId: itemId('LED fittings'),
          quantity: 8,
          unit: 'Nos',
          estRate: 640,
        },
      ],
      estimatedValue: 0,
      status: 'approved',
      approval: {
        requestedAt: at(-9, '11:40:00.000Z'),
        requestedBy: 'Meena Iyer',
        decidedAt: at(-7, '09:15:00.000Z'),
        decidedBy: ownerName,
        decision: 'approved',
        comment: 'Safety item — raise the order before the weekend.',
      },
      createdAt: at(-9, '11:40:00.000Z'),
    },
    {
      id: `${clientId}-req-3`,
      clientId,
      number: number(3),
      date: day(-10),
      raisedBy: 'Ravi Kumar',
      department: 'Packing',
      requiredBy: day(-1),
      reason: 'Packaging cartons are down to two days of cover at the Main godown.',
      supplierSuggestion: 'Bluepeak Logistics',
      deliveryTo: 'Main godown',
      lines: [
        {
          description: 'Packaging cartons',
          stockItemId: itemId('Packaging cartons'),
          quantity: 300,
          unit: 'Nos',
          estRate: 28,
        },
      ],
      estimatedValue: 0,
      status: 'pending',
      approval: {
        requestedAt: at(-10, '17:05:00.000Z'),
        requestedBy: 'Ravi Kumar',
      },
      notes: 'Waiting ten days with the needed-by date already past — the funnel opens on this.',
      createdAt: at(-10, '17:05:00.000Z'),
    },
    {
      id: `${clientId}-req-4`,
      clientId,
      number: number(4),
      date: day(-2),
      raisedBy: 'Meena Iyer',
      department: 'Back office',
      requiredBy: day(7),
      reason: 'Four visitor chairs for the new billing desk.',
      deliveryTo: 'Main godown',
      lines: [
        { description: 'Visitor chairs', quantity: 4, unit: 'Nos', estRate: 2350, note: 'Any local supplier.' },
      ],
      estimatedValue: 0,
      status: 'pending',
      approval: {
        requestedAt: at(-2, '12:10:00.000Z'),
        requestedBy: 'Meena Iyer',
      },
      createdAt: at(-2, '12:10:00.000Z'),
    },
    {
      id: `${clientId}-req-5`,
      clientId,
      number: number(5),
      date: day(-6),
      raisedBy: 'Counter cashier',
      department: 'Counter',
      requiredBy: day(14),
      reason: 'A second coffee machine for the staff cabin.',
      lines: [{ description: 'Coffee machine', quantity: 1, unit: 'Nos', estRate: 18500 }],
      estimatedValue: 0,
      status: 'rejected',
      approval: {
        requestedAt: at(-6, '15:25:00.000Z'),
        requestedBy: 'Counter cashier',
        decidedAt: at(-4, '10:05:00.000Z'),
        decidedBy: ownerName,
        decision: 'rejected',
        comment: 'The existing unit is still under warranty. Revisit next quarter.',
      },
      createdAt: at(-6, '15:25:00.000Z'),
    },
    {
      id: `${clientId}-req-6`,
      clientId,
      number: number(6),
      date: today,
      raisedBy: 'Ravi Kumar',
      department: 'Stores',
      lines: [
        {
          description: 'Silk sarees',
          stockItemId: itemId('Silk sarees'),
          quantity: 10,
          unit: 'pcs',
          estRate: 1800,
        },
      ],
      estimatedValue: 0,
      status: 'draft',
      notes: 'Saved without a reason — the screen refuses to submit it until one is added.',
      createdAt: at(0, '09:35:00.000Z'),
    },
  ];

  rows.forEach((row) => {
    row.estimatedValue = requisitionValue(row.lines);
  });

  const source = rows[0];
  const order = requisitionToOrder(
    { ...source, status: 'approved' },
    items,
    day(-18),
    nextOrderNumber(orders, 'purchase_order', day(-18)),
  );
  source.orderId = order.id;
  source.orderNumber = order.number;

  return { rows, order };
}

const VOUCHER_PATTERN: VoucherType[] = [  'sales',
  'purchase',
  'sales',
  'receipt',
  'sales',
  'purchase',
  'payment',
  'credit_note',
  'sales',
  'contra',
  'purchase',
  'journal',
  'quotation',
  'sales',
  'debit_note',
  'receipt',
  'delivery_challan',
  'sales',
];

function clonePlans(): PlanConfig[] {
  return DEFAULT_PLANS.map((plan) => ({ ...plan, features: [...plan.features] }));
}

function seedAccounts(): LedgerAccount[] {
  const accounts = systemAccounts();
  const upsert = (account: LedgerAccount) => {
    const index = accounts.findIndex(
      (entry) => entry.name.toLowerCase() === account.name.toLowerCase(),
    );
    if (index >= 0) accounts[index] = account;
    else accounts.push(account);
  };

  upsert({
    id: 'acc-cash',
    name: 'Cash',
    group: 'cash',
    openingBalance: 50000,
    openingType: 'dr',
    isSystem: true,
  });
  upsert({
    id: 'acc-bank',
    name: 'Bank',
    group: 'bank',
    openingBalance: 270000,
    openingType: 'dr',
    isSystem: true,
  });
  for (const [index, party] of PARTIES.entries()) {
    accounts.push({
      id: `acc-party-${index + 1}`,
      name: party.name,
      group: party.group,
      openingBalance: 0,
      openingType: 'dr',
      gstin: party.gstin,
      phone: party.phone,
    });
  }
  // P-188 — the export counterparty. Deliberately kept out of PARTIES so every rupee
  // voucher that cycles through that list keeps the number it has always had.
  accounts.push({
    id: 'acc-party-export',
    name: 'Coastal Exports LLC',
    group: 'debtor',
    openingBalance: 0,
    openingType: 'dr',
    taxability: 'zero-rated',
    classOfSupply: 'goods',
  });
  accounts.push(
    {
      id: 'acc-capital',
      name: "Owner's Capital",
      group: 'capital',
      openingBalance: 500000,
      openingType: 'cr',
    },
    {
      id: 'acc-furniture',
      name: 'Furniture & fixtures',
      group: 'asset',
      openingBalance: 180000,
      openingType: 'dr',
    },
    { id: 'acc-rent', name: 'Office rent', group: 'expense', openingBalance: 0, openingType: 'dr' },
    { id: 'acc-salaries', name: 'Salaries', group: 'expense', openingBalance: 0, openingType: 'dr' },
    {
      id: 'acc-electricity',
      name: 'Electricity',
      group: 'expense',
      openingBalance: 0,
      openingType: 'dr',
    },
    {
      id: 'acc-commission',
      name: 'Commission received',
      group: 'income',
      openingBalance: 0,
      openingType: 'dr',
    },
  );
  return accounts;
}

const SEED_COST_CENTRES: CostCentre[] = [
  {
    id: 'cc-retail',
    name: 'Retail counter',
    category: 'Direct',
    notes: 'Walk-in billing at the shop counter.',
  },
  {
    id: 'cc-wholesale',
    name: 'Wholesale',
    category: 'Direct',
    notes: 'Bulk supply to traders and resellers.',
  },
];

function seedFixedAssets(today: ISODate): FixedAsset[] {
  const current = financialYearLabel(today);
  const previous = financialYearLabel(addDays(today, -370));
  const cost = 180000;
  const salvage = 20000;
  const years = 5;
  const charge = round2((cost - salvage) / years);
  const firstOpening = cost;
  const firstClosing = round2(firstOpening - charge);
  return [
    {
      id: 'fa-fixture',
      name: 'Showroom furniture & fixtures',
      category: 'Furniture & fixtures',
      purchaseDate: addDays(today, -430),
      cost,
      salvageValue: salvage,
      usefulYears: years,
      method: 'slm',
      block: 'Furniture & fixtures',
      ledgerName: 'Furniture & fixtures',
      depreciation: [
        {
          year: previous,
          opening: firstOpening,
          charge,
          closing: firstClosing,
          method: 'slm',
          posted: true,
        },
        {
          year: current,
          opening: firstClosing,
          charge,
          closing: round2(firstClosing - charge),
          method: 'slm',
          posted: false,
        },
      ],
    },
  ];
}

/**
 * The Tally-parity slices that have no screen yet but must render something in
 * the demo. Deterministic and anchored on `today`, matching the rest of the seed.
 */
function seedFoundation(
  client: TenantClient,
  period: ErpPeriod,
  today: ISODate,
): Pick<
  ErpDataset,
  'costCentres' | 'budgets' | 'fixedAssets' | 'tdsChallans' | 'interestSchemes' | 'features' | 'config' | 'periodLock' | 'operators' | 'currencies' | 'fxRates' | 'landedCosts' | 'defaults' | 'ewaySets'
> {
  return {
    costCentres: SEED_COST_CENTRES.map((centre) => ({ ...centre })),
    budgets: [
      {
        id: 'bud-rent',
        name: 'Office rent control',
        from: period.from,
        to: period.to,
        ledgerName: 'Office rent',
        costCentreId: 'cc-retail',
        limit: 120000,
        alertPercent: 80,
      },
    ],
    fixedAssets: seedFixedAssets(today),
    tdsChallans: [
      {
        id: `${client.id}-tds-1`,
        bsr: '050912001',
        cin: '05091200100456789',
        depositDate: addDays(today, -21),
        head: '194C - Contracts',
        quarter: 'Q2',
        amount: 4500,
        ledgerName: 'TDS payable',
      },
    ],
    interestSchemes: [
      {
        id: 'is-overdue',
        name: 'Overdue receivables 18% simple',
        mode: 'simple',
        rate: 18,
        basis: 365,
        rounding: 'monthly',
        appliesTo: 'receivable',
        minDueDays: 30,
      },
    ],
    features: defaultFeatures(),
    config: defaultConfig(),
    periodLock: defaultPeriodLock(),
    // P-210/P-211 — a realistic roster so the security screen has something to
    // show. The owner carries a strong PIN; the entry desk is deliberately left
    // on the issued PIN so the posture panel has a live finding.
    operators: operatorsFromSeed(
      [
        {
          name: client.ownerName || 'Owner',
          loginId: 'owner',
          role: 'owner',
          pin: 'Nexora@2026',
          lastSeenAt: `${today}T09:12:00.000Z`,
        },
        {
          name: 'Meena Iyer',
          loginId: 'accounts',
          role: 'accountant',
          pin: 'Books#91',
          lastSeenAt: `${today}T08:40:00.000Z`,
        },
        { name: 'Ravi Kumar', loginId: 'entry', role: 'data_entry' },
        {
          name: 'Counter cashier',
          loginId: 'cashier',
          role: 'cashier',
          pin: 'Cash@123',
          deny: ['reports.view'],
        },
        {
          name: 'Statutory auditor',
          loginId: 'audit',
          role: 'auditor',
          pin: 'Read@2026',
          createdAt: addDays(today, -60),
        },
      ],
      client.credentials.portalId,
    ),
    // P-188 — the currency catalogue and an opening rate curve ship with the demo so a
    // foreign bill can be entered on the first run. Two dated points per currency, which
    // is also what makes the realisation report show a difference rather than a zero.
    currencies: defaultCurrencies(),
    fxRates: defaultFxRates(today),
    // P-073 / P-072 — the two registers are built by the operator, so the demo starts
    // them empty and the client-0 block below adds the one allocation worth showing.
    landedCosts: [],
    defaults: [],
    // P-143 — a consolidated set belongs to a movement, so the demo starts with none.
    ewaySets: [],
  };
}

function makeTradeVoucher(
  client: TenantClient,
  vouchers: Voucher[],
  index: number,
  clientIndex: number,
  type: VoucherType,
  date: ISODate,
): Voucher {
  const party = PARTIES[(index + clientIndex) % PARTIES.length];
  const item = STOCK_ITEMS[(index + clientIndex) % STOCK_ITEMS.length];
  const quantity = 4 + ((index * 3 + clientIndex) % 11);
  const rate = round2(item.openingRate * (type === 'purchase' ? 0.85 : 1.12));
  const line: VoucherLine = {
    ledgerName: item.name,
    taxable: round2(quantity * rate),
    gstRate: item.gstRate,
    stockItemId: item.id,
    quantity,
    rate,
    unit: item.unit,
    hsn: item.hsn,
  };
  const totals = computeVoucherTotals([line], party.state === client.stateCode);
  const posting = VOUCHER_META[type].posting;
  return {
    id: `${client.id}-v${index + 1}`,
    clientId: client.id,
    number: nextVoucherNumber(vouchers, type, date),
    type,
    date,
    partyName: party.name,
    partyGstin: party.gstin,
    narration: `${VOUCHER_META[type].label} with ${party.name}`,
    lines: [line],
    ...totals,
    createdAt: `${date}T09:30:00.000Z`,
    posting,
  };
}

export function buildDataset(
  client: TenantClient,
  clientIndex: number,
  count: number,
  today: ISODate,
): ErpDataset {
  const accounts = seedAccounts();
  // P-215 — the sister concern's own party ledger, so the bill pushed below lands against a
  // debtor that carries Sunrise's GSTIN. Opening nil on purpose: the figure the group report
  // nets out has to come from a document, the same as every other seeded balance.
  const mirror = GROUP_MIRRORS[client.id];
  if (mirror && !accounts.some((account) => account.name === mirror.name)) {
    accounts.push({
      id: `acc-group-${client.id}`,
      name: mirror.name,
      group: 'debtor',
      openingBalance: 0,
      openingType: 'dr',
      gstin: mirror.gstin,
    });
  }
  const vouchers: Voucher[] = [];
  const orders: ErpOrder[] = [];

  for (let index = 0; index < count; index += 1) {
    const type = VOUCHER_PATTERN[index % VOUCHER_PATTERN.length];
    const date = addDays(today, -(count - index) * 3 - 1);
    const party = PARTIES[(index + clientIndex) % PARTIES.length];
    let voucher: Voucher;

    if (VOUCHER_META[type].inventory) {
      voucher = makeTradeVoucher(client, vouchers, index, clientIndex, type, date);
      if (type === 'quotation' || type === 'delivery_challan') {
        orders.unshift({
          id: `${client.id}-o${orders.length + 1}`,
          clientId: client.id,
          kind: type === 'quotation' ? 'quotation' : 'delivery_challan',
          number: voucher.number,
          date,
          partyName: voucher.partyName,
          partyGstin: voucher.partyGstin,
          validUntil: type === 'quotation' ? addDays(date, 15) : undefined,
          lines: voucher.lines,
          total: voucher.total,
          status: 'open',
          notes: type === 'quotation' ? 'Convert to a tax invoice on acceptance.' : 'Goods dispatched; invoice pending.',
          createdAt: voucher.createdAt,
        });
      }
    } else if (type === 'receipt' || type === 'payment') {
      const amount = 12000 + ((index * 2400 + clientIndex * 600) % 18000);
      voucher = {
        id: `${client.id}-v${index + 1}`,
        clientId: client.id,
        number: nextVoucherNumber(vouchers, type, date),
        type,
        date,
        partyName: party.name,
        narration: `${type === 'receipt' ? 'Receipt from' : 'Payment to'} ${party.name}`,
        lines: [],
        subtotal: 0,
        cgst: 0,
        sgst: 0,
        igst: 0,
        total: amount,
        createdAt: `${date}T10:15:00.000Z`,
        paymentMode: (index + 1) % 2 === 0 ? 'bank' : 'cash',
      };
    } else if (type === 'contra') {
      const amount = 10000 + ((index * 1500 + clientIndex * 500) % 12000);
      const cashToBank = index % 2 === 0;
      voucher = {
        id: `${client.id}-v${index + 1}`,
        clientId: client.id,
        number: nextVoucherNumber(vouchers, type, date),
        type,
        date,
        partyName: cashToBank ? 'Cash → Bank' : 'Bank → Cash',
        narration: cashToBank ? 'Cash deposited into bank' : 'Cash withdrawn for expenses',
        lines: [
          { ledgerName: cashToBank ? 'Cash' : 'Bank', taxable: amount, gstRate: 0 },
          { ledgerName: cashToBank ? 'Bank' : 'Cash', taxable: amount, gstRate: 0 },
        ],
        subtotal: amount,
        cgst: 0,
        sgst: 0,
        igst: 0,
        total: amount,
        createdAt: `${date}T11:00:00.000Z`,
      };
    } else {
      const expense = ['Office rent', 'Salaries', 'Electricity'][index % 3];
      const amount = 1800 + ((index * 650 + clientIndex * 120) % 9000);
      voucher = {
        id: `${client.id}-v${index + 1}`,
        clientId: client.id,
        number: nextVoucherNumber(vouchers, type, date),
        type,
        date,
        partyName: expense,
        narration: `Journal adjustment for ${expense.toLowerCase()}`,
        lines: [
          { ledgerName: expense, taxable: amount, gstRate: 0 },
          { ledgerName: index % 2 === 0 ? 'Cash' : 'Bank', taxable: amount, gstRate: 0 },
        ],
        subtotal: amount,
        cgst: 0,
        sgst: 0,
        igst: 0,
        total: amount,
        createdAt: `${date}T12:00:00.000Z`,
      };
    }

    vouchers.push(voucher);
  }

  const latestBankReceipt = vouchers
    .filter((voucher) => voucher.type === 'receipt' && voucher.paymentMode === 'bank')
    .sort((left, right) => right.date.localeCompare(left.date))[0];
  if (latestBankReceipt) {
    latestBankReceipt.cheque = {
      number: `004512${String(31 + clientIndex)}`,
      date: addDays(today, 10),
      status: 'pending',
    };
  }

  const rcmLine: VoucherLine = {
    ledgerName: 'Freight charges',
    taxable: 8000,
    gstRate: 5,
  };  const rcmTotals = computeVoucherTotals([rcmLine], true);
  vouchers.push({
    id: `${client.id}-v-rcm`,
    clientId: client.id,
    number: nextVoucherNumber(vouchers, 'purchase', today),
    type: 'purchase',
    date: addDays(today, -2),
    partyName: 'Sri Freight Services',
    partyGstin: '33AAQFS1234L1ZR',
    narration: 'GTA transport under reverse charge (RCM)',
    lines: [rcmLine],
    ...rcmTotals,
    createdAt: `${addDays(today, -2)}T10:00:00.000Z`,
    rcm: true,
    supplyType: 'intra',
  });

  const exportItem = STOCK_ITEMS[0];
  const exportLine: VoucherLine = {
    ledgerName: exportItem.name,
    taxable: 65000,
    gstRate: 0,
    stockItemId: exportItem.id,
    quantity: 50,
    rate: 1300,
    unit: exportItem.unit,
    hsn: exportItem.hsn,
  };
  vouchers.push({
    id: `${client.id}-v-export`,
    clientId: client.id,
    number: nextVoucherNumber(vouchers, 'sales', today),
    type: 'sales',
    date: addDays(today, -1),
    partyName: 'Global Textiles LLC',
    narration: 'Export under LUT — zero-rated supply',
    lines: [exportLine],
    subtotal: 65000,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: 65000,
    createdAt: `${addDays(today, -1)}T09:45:00.000Z`,
    supplyType: 'export',
    lut: true,
  });

  orders.unshift({
    id: `${client.id}-so1`,
    clientId: client.id,
    kind: 'sales_order',
    number: `SO/2026-27/${String(clientIndex + 1).padStart(4, '0')}`,
    date: addDays(today, -2),
    partyName: PARTIES[clientIndex % PARTIES.length].name,
    partyGstin: PARTIES[clientIndex % PARTIES.length].gstin,
    validUntil: addDays(today, 12),
    lines: [
      {
        ledgerName: STOCK_ITEMS[clientIndex % STOCK_ITEMS.length].name,
        taxable: round2(
          STOCK_ITEMS[clientIndex % STOCK_ITEMS.length].openingRate * 12,
        ),
        gstRate: STOCK_ITEMS[clientIndex % STOCK_ITEMS.length].gstRate,
        stockItemId: STOCK_ITEMS[clientIndex % STOCK_ITEMS.length].id,
        quantity: 12,
        rate: STOCK_ITEMS[clientIndex % STOCK_ITEMS.length].openingRate,
        unit: STOCK_ITEMS[clientIndex % STOCK_ITEMS.length].unit,
        hsn: STOCK_ITEMS[clientIndex % STOCK_ITEMS.length].hsn,
      },
    ],
    total: round2(
      STOCK_ITEMS[clientIndex % STOCK_ITEMS.length].openingRate *
        12 *
        (1 + STOCK_ITEMS[clientIndex % STOCK_ITEMS.length].gstRate / 100),
    ),
    status: 'open',
    notes: 'Customer purchase order received over WhatsApp.',
    createdAt: `${addDays(today, -2)}T16:20:00.000Z`,
  });

  const poItem = STOCK_ITEMS[(clientIndex + 2) % STOCK_ITEMS.length];
  const poQty = 20;
  const poRate = round2(poItem.openingRate * 0.85);
  orders.unshift({
    id: `${client.id}-po1`,
    clientId: client.id,
    kind: 'purchase_order',
    number: `PO/2026-27/${String(clientIndex + 1).padStart(4, '0')}`,
    date: addDays(today, -1),
    partyName: PARTIES[(clientIndex + 1) % PARTIES.length].name,
    partyGstin: PARTIES[(clientIndex + 1) % PARTIES.length].gstin,
    lines: [
      {
        ledgerName: poItem.name,
        taxable: round2(poQty * poRate),
        gstRate: poItem.gstRate,
        stockItemId: poItem.id,
        quantity: poQty,
        rate: poRate,
        unit: poItem.unit,
        hsn: poItem.hsn,
      },
    ],
    total: round2(poQty * poRate * (1 + poItem.gstRate / 100)),
    status: 'open',
    notes: 'Confirmed with the supplier; goods due at Main godown.',
    createdAt: `${addDays(today, -1)}T11:05:00.000Z`,
  });

  // P-188 / P-189 — one dollar export invoice and its part-settlement on the primary
  // demo company, so the currency screen opens on a realised exchange difference and a
  // live exposure instead of two empty tables. The bill is raised at the fiscal-year
  // opening rate and the money arrives at the current rate; that gap is exactly what
  // realisation exists to measure. A service consignment, deliberately, so no stock item
  // is drawn down and the inventory reports keep their seeded closing quantities.
  // P-073 / P-072 — client 0 also carries one landed-cost allocation and two default
  // entries, so both screens open on real rows the way the currency screen does.
  const landedCosts: LandedCost[] = [];
  const defaultAllocations: VoucherDefaultAllocation[] = [];

  if (clientIndex === 0) {
    const fxBillForeign = 4000;
    const fxBillRate = 83.2;
    const fxSettleForeign = 2500;
    const fxSettleRate = 84.45;
    const fxBillBase = round2(fxBillForeign * fxBillRate);
    const fxSettleBase = round2(fxSettleForeign * fxSettleRate);
    const fxBillDate = addDays(today, -40);
    const fxSettleDate = addDays(today, -12);
    vouchers.push({
      id: `${client.id}-vfx1`,
      clientId: client.id,
      number: nextVoucherNumber(vouchers, 'sales', fxBillDate),
      type: 'sales',
      date: fxBillDate,
      partyName: 'Coastal Exports LLC',
      narration: 'Export of services against LUT · invoiced in USD',
      lines: [
        {
          ledgerName: 'Export services',
          taxable: fxBillBase,
          gstRate: 0,
          quantity: 1,
          rate: fxBillBase,
          unit: 'job',
        },
      ],
      subtotal: fxBillBase,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: fxBillBase,
      createdAt: `${fxBillDate}T12:05:00.000Z`,
      supplyType: 'export',
      lut: true,
      currency: {
        code: 'USD',
        rate: fxBillRate,
        foreignAmount: fxBillForeign,
        outstandingForeign: fxBillForeign,
      },
    });
    vouchers.push({
      id: `${client.id}-vfx2`,
      clientId: client.id,
      number: nextVoucherNumber(vouchers, 'receipt', fxSettleDate),
      type: 'receipt',
      date: fxSettleDate,
      partyName: 'Coastal Exports LLC',
      narration: 'Part-settlement of the USD export bill · TT remittance',
      lines: [],
      subtotal: 0,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: fxSettleBase,
      createdAt: `${fxSettleDate}T09:40:00.000Z`,
      paymentMode: 'bank',
      currency: {
        code: 'USD',
        rate: fxSettleRate,
        foreignAmount: fxSettleForeign,
        outstandingForeign: fxSettleForeign,
      },
    });

    // P-073 — the charge heads the allocation credits out of. Added to this company's
    // chart only, and with nil openings, so no seeded ledger entry moves.
    for (const head of [
      { id: 'acc-freight-inward', name: 'Freight Inward' },
      { id: 'acc-insurance-inward', name: 'Insurance' },
    ]) {
      if (!accounts.some((account) => account.name === head.name)) {
        accounts.push({ ...head, group: 'expense', openingBalance: 0, openingType: 'dr' });
      }
    }

    // The first purchase bill that actually brought stock in. Freight follows the goods,
    // so an item-less bill would give the demo nothing to allocate against.
    const landedBill = vouchers.find(
      (voucher) => voucher.type === 'purchase' && voucher.lines.some((line) => line.stockItemId),
    );
    if (landedBill) {
      const charges: LandedCharge[] = [
        {
          id: `${client.id}-lc-1`,
          ledgerName: 'Freight Inward',
          description: 'Transport from the supplier godown',
          amount: 4200,
        },
        {
          id: `${client.id}-lc-2`,
          ledgerName: 'Insurance',
          description: 'Transit cover on the consignment',
          amount: 1150,
        },
      ];
      landedCosts.push({
        id: `${client.id}-ldc-1`,
        clientId: client.id,
        number: `LDC-${financialYearLabel(landedBill.date)}/0001`,
        date: landedBill.date,
        purchaseVoucherId: landedBill.id,
        basis: 'value',
        charges,
        total: round2(charges.reduce((sum, charge) => sum + charge.amount, 0)),
        note: 'Supplier delivered ex-works; the freight was paid to the carrier separately.',
        status: 'recorded',
        journalVoucherIds: [],
        createdAt: `${landedBill.date}T13:20:00.000Z`,
      });
    }

    // P-072 — the two defaults a shop actually uses: a contra moves cash into the bank,
    // and a counter expense claim settles against the rent head until it is retuned.
    defaultAllocations.push(
      { voucherType: 'contra', debitLedger: 'Bank', creditLedger: 'Cash', narration: 'Cash deposited into the bank' },
      { voucherType: 'expense_report', debitLedger: 'Office rent', creditLedger: 'Cash' },
    );
  }

  // P-215 — the intra-group trade, one document at a time. Kiran sells Sunrise fabric and
  // Deccan sells it packaging cartons; Sunrise books both bills as purchases. Because each side
  // is a real voucher, the group sheet eliminates a balance the two companies agree on and
  // reports the one they do not, instead of netting two hand-written openings that no screen
  // can drill into.
  if (mirror) {
    const fromKiran = client.id === 'cl-kiran';
    const groupLine: VoucherLine = fromKiran
      ? { ledgerName: 'Fabric rolls', taxable: 42500, gstRate: 12, quantity: 25, rate: 1700, unit: 'roll', hsn: '5208' }
      : { ledgerName: 'Packaging cartons', taxable: 18000, gstRate: 18, quantity: 400, rate: 45, unit: 'box', hsn: '4819' };
    const groupTax = fromKiran ? { cgst: 2550, sgst: 2550, igst: 0 } : { cgst: 0, sgst: 0, igst: 3240 };
    const groupDate = addDays(today, fromKiran ? -18 : -14);
    vouchers.push({
      id: `${client.id}-vgrp-1`,
      clientId: client.id,
      number: nextVoucherNumber(vouchers, 'sales', groupDate),
      type: 'sales',
      date: groupDate,
      partyName: mirror.name,
      partyGstin: mirror.gstin,
      narration: fromKiran
        ? 'Greige fabric drawn by the group concern'
        : 'Packaging cartons drawn by the group concern',
      lines: [groupLine],
      subtotal: groupLine.taxable,
      ...groupTax,
      total: round2(groupLine.taxable + groupTax.cgst + groupTax.sgst + groupTax.igst),
      createdAt: `${groupDate}T11:30:00.000Z`,
      supplyType: fromKiran ? 'intra' : 'inter',
    });
  }

  if (clientIndex === 0) {
    // Sunrise's side of the same two bills, at the same amounts, plus the part-payment Deccan
    // has not banked yet. That payment is the whole difference between the two ledgers, which
    // is what the group report lists as an open item rather than eliminating.
    const inKiranBill = addDays(today, -17);
    const inDeccanBill = addDays(today, -13);
    const inDeccanPaid = addDays(today, -6);
    vouchers.push(
      {
        id: 'cl-sunrise-vgrp-kiran',
        clientId: 'cl-sunrise',
        number: nextVoucherNumber(vouchers, 'purchase', inKiranBill),
        type: 'purchase',
        date: inKiranBill,
        partyName: 'Kiran Textiles',
        partyGstin: '27AACCK7788R1Z2',
        narration: 'Fabric drawn from the group concern',
        lines: [{ ledgerName: 'Fabric rolls', taxable: 42500, gstRate: 12, quantity: 25, rate: 1700, unit: 'roll', hsn: '5208' }],
        subtotal: 42500,
        cgst: 2550,
        sgst: 2550,
        igst: 0,
        total: 47600,
        createdAt: `${inKiranBill}T12:10:00.000Z`,
        supplyType: 'intra',
        },
      {
        id: 'cl-sunrise-vgrp-deccan',
        clientId: 'cl-sunrise',
        number: nextVoucherNumber(vouchers, 'purchase', inDeccanBill),
        type: 'purchase',
        date: inDeccanBill,
        partyName: 'Deccan Hardware',
        partyGstin: '29AACDI2244H1Z6',
        narration: 'Cartons drawn from the group concern',
        lines: [{ ledgerName: 'Packaging cartons', taxable: 18000, gstRate: 18, quantity: 400, rate: 45, unit: 'box', hsn: '4819' }],
        subtotal: 18000,
        cgst: 0,
        sgst: 0,
        igst: 3240,
        total: 21240,
        createdAt: `${inDeccanBill}T12:20:00.000Z`,
        supplyType: 'inter',
        },
      {
        id: 'cl-sunrise-vgrp-pay',
        clientId: 'cl-sunrise',
        number: nextVoucherNumber(vouchers, 'payment', inDeccanPaid),
        type: 'payment',
        date: inDeccanPaid,
        partyName: 'Deccan Hardware',
        narration: 'Part-settlement of the carton bill · the group concern has not banked it',
        lines: [],
        subtotal: 0,
        cgst: 0,
        sgst: 0,
        igst: 0,
        total: 6240,
        createdAt: `${inDeccanPaid}T15:40:00.000Z`,
        paymentMode: 'bank',
      },
    );
  }

  const audit: AuditEntry[] = [
    {
      id: `${client.id}-aud-period`,
      at: `${addDays(today, -30)}T08:05:00.000Z`,
      actor: client.ownerName,
      action: 'Period changed',
      entity: financialYearPeriod(today).label,
      detail: `${financialYearPeriod(today).from} to ${financialYearPeriod(today).to}`,
    },
    {
      id: `${client.id}-aud-stock`,
      at: `${addDays(today, -28)}T09:10:00.000Z`,
      actor: client.ownerName,
      action: 'Stock item created',
      entity: STOCK_ITEMS[0].name,
      detail: `${STOCK_ITEMS[0].sku} · HSN ${STOCK_ITEMS[0].hsn} · GST ${STOCK_ITEMS[0].gstRate}%`,
    },
    {
      id: `${client.id}-aud-capital`,
      at: `${addDays(today, -27)}T09:20:00.000Z`,
      actor: client.ownerName,
      action: 'Ledger created',
      entity: "Owner's Capital",
      detail: 'capital · opening CR 500000',
    },
    ...vouchers
      .slice(-8)
      .reverse()
      .map((voucher, index) => ({
        id: `${client.id}-aud-v${index + 1}`,
        at: voucher.createdAt,
        actor: client.ownerName,
        action: voucher.posting === false ? 'Document created' : 'Voucher posted',
        entity: `${VOUCHER_META[voucher.type].label} ${voucher.number}`,
        detail: `${voucher.partyName} · ${voucher.total.toFixed(2)}`,
      })),
  ];

  const purchases = vouchers.filter((voucher) => voucher.type === 'purchase');
  const gstr2b: Gstr2bEntry[] = purchases.slice(0, 2).map((voucher, index) => ({
    id: `${client.id}-2b-${index + 1}`,
    supplierName: voucher.partyName,
    supplierGstin: voucher.partyGstin ?? '27AAACN1234M1Z9',
    invoiceNumber: voucher.number,
    date: voucher.date,
    taxable: voucher.subtotal,
    cgst: voucher.cgst,
    sgst: voucher.sgst,
    igst: voucher.igst,
    matched: true,
  }));
  gstr2b.push({
    id: `${client.id}-2b-missing`,
    supplierName: 'Rajesh Fabric Mills',
    supplierGstin: '29AACCR5678P1Z3',
    invoiceNumber: 'RFM/26-27/778',
    date: addDays(today, -5),
    taxable: 22000,
    cgst: 1320,
    sgst: 1320,
    igst: 0,
    matched: false,
  });

  const employees = seedEmployees(client.id);
  const lastMonth = prevMonth(today.slice(0, 7));
  // P-056 / P-057 — the demo company keeps attendance and leaves a Pay Voucher behind, so
  // the salary expense is in the day book on the same pass that produced the payslips.
  const attendance = seedAttendance(
    client.id,
    lastMonth,
    employees,
    `${addDays(today, -1)}T10:30:00.000Z`,
  );
  const salaryRun = buildSalaryRun(
    `${client.id}-run-prev`,
    client.id,
    lastMonth,
    employees,
    `${addDays(today, -1)}T10:30:00.000Z`,
    attendance,
  );
  const payrollVoucher = buildPayrollVoucher(salaryRun, {
    id: `${client.id}-vch-payroll`,
    number: `PRL/${financialYearLabel(addDays(today, -1))}/0001`,
    date: payrollVoucherDate(lastMonth, today),
  });
  const seededRun = {
    ...salaryRun,
    voucherId: payrollVoucher.id,
    voucherNumber: payrollVoucher.number,
  };
  const bookVouchers = [...vouchers, payrollVoucher];

  // P-054 — the indents need the item list and the order series, so they are built last and the
  // purchase order they produced is appended beside the documents the voucher loop made.
  const stockList = STOCK_ITEMS.map(copySeedItem);
  const indents = seedRequisitions(
    client.id,
    client.ownerName || 'Owner',
    today,
    stockList,
    orders,
  );
  if (indents.order) orders.push(indents.order);

  return {
    ...seedFoundation(client, financialYearPeriod(today), today),
    vouchers: bookVouchers,
    landedCosts,
    defaults: defaultAllocations,
    ledgers: bookVouchers.flatMap((voucher) => voucherToLedgerEntries(voucher, accounts)),
    accounts,
    stockItems: stockList,
    // P-025 / P-166 — the masters the item rows above name. Copied, because the screens let a
    // firm edit them in place and the demo must not write through to the constant.
    units: SEED_UNITS.map((unit) => ({ ...unit })),
    attributes: SEED_ATTRIBUTES.map((dimension) => ({
      ...dimension,
      values: [...dimension.values],
    })),
    godowns: SEED_GODOWNS.map((godown) => ({ ...godown })),
    orders,
    requisitions: indents.rows,
    audit,
    period: financialYearPeriod(today),
    gstr2b,
    gstFilings: buildSeedFilings(vouchers, today),
    brs: { lines: [], matches: [] },
    employees,
    attendance,
    salaryRuns: [seededRun],
    // P-217 — the demo company ships with the built-in sheets so the designer opens on
    // something a firm can edit rather than an empty table.
    printTemplates: defaultPrintTemplates(),
  };
}

function buildSeedFilings(vouchers: Voucher[], today: ISODate): GstFiling[] {
  const currentPeriod = today.slice(0, 7);
  const periods = Array.from(new Set(vouchers.map((voucher) => voucher.date.slice(0, 7))))
    .filter((period) => period < currentPeriod)
    .sort();
  return periods.map((period, index) => {
    const [year, month] = period.split('-').map(Number);
    const next = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
    const pad = (value: number) => String(value).padStart(2, '0');
    const ack = `ARN${period.replace('-', '')}${String(index + 1).padStart(3, '0')}K`;
    return {
      period,
      gstr1: {
        filedAt: `${next.year}-${pad(next.month)}-11T10:30:00.000Z`,
        ackNumber: ack,
      },
      gstr3b: {
        filedAt: `${next.year}-${pad(next.month)}-20T11:15:00.000Z`,
        ackNumber: ack,
      },
    };
  });
}

export function backfillLegacyDataset(
  client: TenantClient,
  dataset: ErpDataset,
  today: ISODate,
): ErpDataset {
  let stockItems = dataset.stockItems;
  if (stockItems.length === 0) {
    stockItems = STOCK_ITEMS.map(copySeedItem);
  } else if (
    stockItems.some(
      (item) =>
        (item.name === 'Silk sarees' && !item.batchTracking) ||
        (item.name === 'LED fittings' && !item.serialTracking),
    )
  ) {
    stockItems = stockItems.map((item) => {
      if (item.name === 'Silk sarees' && !item.batchTracking) {
        return { ...item, batchTracking: true };
      }
      if (item.name === 'LED fittings' && !item.serialTracking) {
        return { ...item, serialTracking: true };
      }
      return item;
    });
  }

  let orders = dataset.orders;
  if (orders.length === 0 && stockItems.length > 0) {
    const item = stockItems[0];
    const party = PARTIES[0];
    const quantity = 12;
    orders = [
      {
        id: `${client.id}-so-backfill`,
        clientId: client.id,
        kind: 'sales_order',
        number: nextOrderNumber([], 'sales_order', today),
        date: addDays(today, -2),
        partyName: party.name,
        partyGstin: party.gstin,
        validUntil: addDays(today, 12),
        lines: [
          {
            ledgerName: item.name,
            taxable: round2(quantity * item.openingRate),
            gstRate: item.gstRate,
            stockItemId: item.id,
            quantity,
            rate: item.openingRate,
            unit: item.unit,
            hsn: item.hsn,
          },
        ],
        total: round2(quantity * item.openingRate * (1 + item.gstRate / 100)),
        status: 'open',
        notes: 'Customer purchase order received over WhatsApp.',
        createdAt: `${addDays(today, -2)}T16:20:00.000Z`,
      },
    ];
  }
  if (!orders.some((order) => order.kind === 'purchase_order') && stockItems.length > 0) {
    const item = stockItems[(stockItems.length + 2) % stockItems.length];
    const party = PARTIES[1 % PARTIES.length];
    const quantity = 20;
    const rate = round2(item.openingRate * 0.85);
    orders = [
      {
        id: `${client.id}-po-backfill`,
        clientId: client.id,
        kind: 'purchase_order',
        number: nextOrderNumber(orders, 'purchase_order', today),
        date: addDays(today, -1),
        partyName: party.name,
        partyGstin: party.gstin,
        lines: [
          {
            ledgerName: item.name,
            taxable: round2(quantity * rate),
            gstRate: item.gstRate,
            stockItemId: item.id,
            quantity,
            rate,
            unit: item.unit,
            hsn: item.hsn,
          },
        ],
        total: round2(quantity * rate * (1 + item.gstRate / 100)),
        status: 'open',
        notes: 'Confirmed with the supplier; goods due at Main godown.',
        createdAt: `${addDays(today, -1)}T11:05:00.000Z`,
      },
      ...orders,
    ];
  }

  let audit = dataset.audit;
  if (audit.length === 0) {
    const period = dataset.period ?? financialYearPeriod(today);
    const first = stockItems[0];
    audit = [
      {
        id: `${client.id}-aud-backfill-period`,
        at: `${addDays(today, -30)}T08:05:00.000Z`,
        actor: client.ownerName,
        action: 'Period changed',
        entity: period.label,
        detail: `${period.from} to ${period.to}`,
      },
      {
        id: `${client.id}-aud-backfill-stock`,
        at: `${addDays(today, -28)}T09:10:00.000Z`,
        actor: client.ownerName,
        action: 'Stock item created',
        entity: first?.name ?? 'Inventory restored',
        detail: first
          ? `${first.sku} · HSN ${first.hsn} · GST ${first.gstRate}%`
          : 'Inventory masters restored for this workspace',
      },
      ...dataset.vouchers
        .slice(-8)
        .reverse()
        .map((voucher, index) => ({
          id: `${client.id}-aud-backfill-v${index + 1}`,
          at: voucher.createdAt,
          actor: client.ownerName,
          action: voucher.posting === false ? 'Document created' : 'Voucher posted',
          entity: `${VOUCHER_META[voucher.type].label} ${voucher.number}`,
          detail: `${voucher.partyName} · ${voucher.total.toFixed(2)}`,
        })),
    ];
  }

  let gstr2b = dataset.gstr2b;
  if (gstr2b.length === 0) {
    const purchases = dataset.vouchers.filter((voucher) => voucher.type === 'purchase');
    gstr2b = purchases.slice(0, 2).map((voucher, index) => ({
      id: `${client.id}-2b-backfill-${index + 1}`,
      supplierName: voucher.partyName,
      supplierGstin: voucher.partyGstin ?? '27AAACN1234M1Z9',
      invoiceNumber: voucher.number,
      date: voucher.date,
      taxable: voucher.subtotal,
      cgst: voucher.cgst,
      sgst: voucher.sgst,
      igst: voucher.igst,
      matched: true,
    }));
    gstr2b.push({
      id: `${client.id}-2b-backfill-missing`,
      supplierName: 'Rajesh Fabric Mills',
      supplierGstin: '29AACCR5678P1Z3',
      invoiceNumber: 'RFM/26-27/778',
      date: addDays(today, -5),
      taxable: 22000,
      cgst: 1320,
      sgst: 1320,
      igst: 0,
      matched: false,
    });
  }

  const hasCheque = dataset.vouchers.some((voucher) => voucher.cheque);
  let vouchers = dataset.vouchers;
  let ledgers = dataset.ledgers;
  if (!hasCheque && vouchers.length > 0) {
    const latestBankReceipt = vouchers
      .filter((voucher) => voucher.type === 'receipt' && voucher.paymentMode === 'bank')
      .sort((left, right) => right.date.localeCompare(left.date))[0];
    if (latestBankReceipt) {
      const index = vouchers.indexOf(latestBankReceipt);
      vouchers = vouchers.map((voucher, position) =>
        position === index
          ? {
              ...voucher,
              cheque: {
                number: '00451231',
                date: addDays(today, 10),
                status: 'pending' as const,
              },
            }
          : voucher,
      );
    } else {
      const pdcDate = addDays(today, -3);
      const pdcParty = PARTIES[0];
      const pdcVoucher: Voucher = {
        id: `${client.id}-v-pdc`,
        clientId: client.id,
        number: nextVoucherNumber(vouchers, 'receipt', pdcDate),
        type: 'receipt',
        date: pdcDate,
        partyName: pdcParty.name,
        narration: `Cheque received from ${pdcParty.name} — post-dated`,
        lines: [],
        subtotal: 0,
        cgst: 0,
        sgst: 0,
        igst: 0,
        total: 45000,
        createdAt: `${pdcDate}T10:15:00.000Z`,
        paymentMode: 'bank',
        cheque: { number: '00451231', date: addDays(today, 10), status: 'pending' },
      };
      vouchers = [...vouchers, pdcVoucher];
      ledgers = [...ledgers, ...voucherToLedgerEntries(pdcVoucher, dataset.accounts)];
    }
  }

  let employees = dataset.employees;
  let salaryRuns = dataset.salaryRuns;
  // P-057 — an existing company's register is never invented for it. No rows means every
  // employee is paid the full monthly gross, which is exactly what that company's payroll
  // did before the register existed, so the backfill stays silent here.
  let attendance = dataset.attendance;
  if (employees.length === 0) {
    employees = seedEmployees(client.id);
    if (salaryRuns.length === 0) {
      const runMonth = prevMonth(today.slice(0, 7));
      attendance = seedAttendance(
        client.id,
        runMonth,
        employees,
        `${addDays(today, -1)}T10:30:00.000Z`,
      );
      salaryRuns = [
        buildSalaryRun(
          `${client.id}-run-prev`,
          client.id,
          runMonth,
          employees,
          `${addDays(today, -1)}T10:30:00.000Z`,
          attendance,
        ),
      ];
    }
  }

  // The schema-9 foundation slices arrive empty from normalizeDataset for a
  // pre-v7 workspace; give it the same cost centre / asset / interest starters
  // a freshly seeded workspace gets, but never overwrite what is already there.
  const needsFoundation =
    dataset.costCentres.length === 0 &&
    dataset.budgets.length === 0 &&
    dataset.fixedAssets.length === 0 &&
    dataset.tdsChallans.length === 0 &&
    dataset.interestSchemes.length === 0;

  if (
    stockItems === dataset.stockItems &&
    orders === dataset.orders &&
    audit === dataset.audit &&
    gstr2b === dataset.gstr2b &&
    vouchers === dataset.vouchers &&
    ledgers === dataset.ledgers &&
    employees === dataset.employees &&
    salaryRuns === dataset.salaryRuns &&
    attendance === dataset.attendance &&
    !needsFoundation
  ) {
    return dataset;
  }

  return {
    ...dataset,
    ...(needsFoundation ? seedFoundation(client, dataset.period, today) : {}),
    stockItems,
    orders,
    audit,
    gstr2b,
    vouchers,
    ledgers,
    employees,
    salaryRuns,
    attendance,
  };
}

function makeLog(
  client: TenantClient,
  ruleId: string,
  ruleLabel: string,
  dueDate: ISODate,
  message: string,
): ReminderLogEntry {
  const phone = normalizeIndianMobile(client.mobile) ?? '';
  return {
    id: `log-${client.id}-${ruleId}-${dueDate}`,
    clientId: client.id,
    clientName: client.businessName,
    ruleId,
    ruleLabel,
    periodKey: `${client.id}:${ruleId}:${dueDate}`,
    phone,
    message,
    waUrl: buildWaLink(phone, message),
    sentAt: `${addDays(dueDate, -3)}T11:20:00.000Z`,
  };
}

interface MethodSeed {
  type: SavedPaymentMethod['type'];
  label: string;
  detail: string;
  isDefault: boolean;
  daysAgo: number;
}

interface InvoiceSeed {
  daysAgo: number;
  status: InvoiceStatus;
}

const METHOD_SEED: Record<string, MethodSeed[]> = {
  'cl-sunrise': [
    { type: 'upi', label: 'UPI', detail: 'rakesh@okhdfcbank', isDefault: true, daysAgo: 400 },
    { type: 'card', label: 'Card', detail: '•••• 4242', isDefault: false, daysAgo: 210 },
  ],
  'cl-mehta': [
    { type: 'upi', label: 'UPI', detail: 'nisha@okicici', isDefault: true, daysAgo: 8 },
  ],
  'cl-kiran': [
    { type: 'upi', label: 'UPI', detail: 'kiran@okaxis', isDefault: true, daysAgo: 362 },
  ],
  'cl-deccan': [
    { type: 'upi', label: 'UPI', detail: 'imran@okhdfcbank', isDefault: true, daysAgo: 200 },
  ],
  'cl-vidya': [
    {
      type: 'netbanking',
      label: 'Netbanking',
      detail: 'HDFC Bank · Current A/c 4412',
      isDefault: true,
      daysAgo: 317,
    },
  ],
};

const INVOICE_SEED: Record<string, InvoiceSeed[]> = {
  'cl-sunrise': [
    { daysAgo: 69, status: 'paid' },
    { daysAgo: 39, status: 'paid' },
    { daysAgo: 9, status: 'paid' },
  ],
  'cl-kiran': [{ daysAgo: 362, status: 'paid' }],
  'cl-deccan': [{ daysAgo: 32, status: 'pending' }],
  'cl-bluepeak': [{ daysAgo: 16, status: 'failed' }],
  'cl-vidya': [{ daysAgo: 317, status: 'paid' }],
};

export function buildSeedBilling(
  clients: TenantClient[],
  plans: PlanConfig[],
  today: ISODate,
): {
  invoices: BillingInvoice[];
  paymentMethods: SavedPaymentMethod[];
  billingEvents: BillingEvent[];
} {
  const invoices: BillingInvoice[] = [];
  const paymentMethods: SavedPaymentMethod[] = [];
  const billingEvents: BillingEvent[] = [];

  for (const client of clients) {
    const plan = plans.find((entry) => entry.tier === client.planTier);
    if (!plan) continue;

    const methods = (METHOD_SEED[client.id] ?? []).map((seed, index) => ({
      id: `pm-${client.id}-${index + 1}`,
      clientId: client.id,
      type: seed.type,
      label: seed.label,
      detail: seed.detail,
      isDefault: seed.isDefault,
      addedAt: `${addDays(today, -seed.daysAgo)}T08:15:00.000Z`,
    }));
    paymentMethods.push(...methods);
    const defaultMethod = methods.find((method) => method.isDefault) ?? methods[0] ?? null;
    const methodLabel = formatMethodLabel(defaultMethod);

    const history: BillingInvoice[] = [];
    for (const seed of INVOICE_SEED[client.id] ?? []) {
      const issuedAt = addDays(today, -seed.daysAgo);
      const invoice = buildRenewalInvoice({
        client,
        plan,
        cycle: client.billingCycle,
        today: issuedAt,
        existing: history,
        status: seed.status,
        methodLabel: seed.status === 'paid' ? methodLabel : methodLabel ?? 'UPI · demo',
        periodStart: issuedAt,
        paidAt: seed.status === 'paid' ? `${issuedAt}T09:30:00.000Z` : null,
      });
      history.push(invoice);
      invoices.push(invoice);
      if (seed.status === 'paid') {
        billingEvents.push({
          id: `evt-${invoice.id}-paid`,
          clientId: client.id,
          type: 'invoice_paid',
          message: `Invoice ${invoice.number} paid via ${invoice.methodLabel ?? 'saved method'}`,
          amount: invoice.total,
          createdAt: `${issuedAt}T09:30:00.000Z`,
        });
      } else if (seed.status === 'failed') {
        billingEvents.push({
          id: `evt-${invoice.id}-failed`,
          clientId: client.id,
          type: 'payment_failed',
          message: `Auto-renewal for ${invoice.number} failed · no saved method accepted`,
          amount: invoice.total,
          createdAt: `${issuedAt}T09:32:00.000Z`,
        });
      }
    }

    for (const method of methods) {
      if (!method.isDefault) continue;
      billingEvents.push({
        id: `evt-${method.id}-added`,
        clientId: client.id,
        type: 'method_added',
        message: `${method.label} added as the default payment method`,
        createdAt: method.addedAt,
      });
    }
  }

  const sunrise = clients.find((client) => client.id === 'cl-sunrise');
  if (sunrise?.nextDueDate) {
    billingEvents.push({
      id: 'evt-cl-sunrise-scheduled',
      clientId: sunrise.id,
      type: 'auto_renew_scheduled',
      message: `Professional monthly auto-renew scheduled for ${sunrise.nextDueDate}`,
      amount: sunrise.amountDue,
      createdAt: `${today}T07:00:00.000Z`,
    });
  }

  const bluepeak = clients.find((client) => client.id === 'cl-bluepeak');
  if (bluepeak) {
    billingEvents.push({
      id: 'evt-cl-bluepeak-paused',
      clientId: bluepeak.id,
      type: 'auto_renew_paused',
      message: 'Auto-renew paused while the workspace is deactivated',
      createdAt: `${addDays(today, -20)}T12:00:00.000Z`,
    });
  }

  billingEvents.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  return { invoices, paymentMethods, billingEvents };
}

interface TicketSeed {
  id: string;
  clientId: string;
  subject: string;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  messages: { author: TicketAuthor; body: string; daysAgo: number }[];
}

const TICKET_SEED: TicketSeed[] = [
  {
    id: 'tkt_7b91c4',
    clientId: 'cl-deccan',
    subject: 'UPI payment not reflected in My Subscription',
    category: 'billing',
    priority: 'high',
    status: 'open',
    messages: [
      {
        author: 'client',
        daysAgo: 2,
        body: 'I paid ₹499 from imran@okhdfcbank on Monday but the subscription still shows payment pending. The UPI reference is 412398871233.',
      },
    ],
  },
  {
    id: 'tkt_2e88d1',
    clientId: 'cl-mehta',
    subject: 'Day book opens on last month',
    category: 'technical',
    priority: 'normal',
    status: 'open',
    messages: [
      {
        author: 'client',
        daysAgo: 1,
        body: 'Whenever I open the day book from the sidebar it shows October dates. I have to change the range every time.',
      },
    ],
  },
  {
    id: 'tkt_4c62fa',
    clientId: 'cl-sunrise',
    subject: 'Input credit on office chairs',
    category: 'gst',
    priority: 'normal',
    status: 'in_progress',
    messages: [
      {
        author: 'client',
        daysAgo: 6,
        body: 'We purchased four ergonomic chairs for the billing team. Can we claim the 18% input credit in GSTR-3B?',
      },
      {
        author: 'support',
        daysAgo: 5,
        body: 'Yes — office chairs used in your taxable business carry input credit. Post the bill as a purchase with HSN 9401 and the credit will appear in Input CGST/SGST on the GST summary.',
      },
      {
        author: 'client',
        daysAgo: 4,
        body: 'Posted as PUR/2026-27/0046. The credit now shows in the GST summary. Waiting for the supplier to file before I claim it.',
      },
    ],
  },
  {
    id: 'tkt_8d47e3',
    clientId: 'cl-kiran',
    subject: 'IGST on a Karnataka fabric purchase',
    category: 'gst',
    priority: 'normal',
    status: 'resolved',
    messages: [
      {
        author: 'client',
        daysAgo: 12,
        body: 'The Karnataka mill charged IGST 5%. Nexora recorded it correctly, but I wanted to confirm it should not be split as CGST/SGST.',
      },
      {
        author: 'support',
        daysAgo: 11,
        body: 'That is correct. The place of supply is outside Maharashtra, so the full amount posts to Input IGST. Your GST summary nets it against output IGST first.',
      },
    ],
  },
  {
    id: 'tkt_5f19b7',
    clientId: 'cl-sunrise',
    subject: 'Invoice download on Android',
    category: 'technical',
    priority: 'normal',
    status: 'resolved',
    messages: [
      {
        author: 'client',
        daysAgo: 18,
        body: 'Tapping the invoice download on my phone opens a blank tab.',
      },
      {
        author: 'support',
        daysAgo: 17,
        body: 'We now open the invoice as a printable page in the same tab. Please download it again from My Subscription and it will offer Save as PDF.',
      },
    ],
  },
];

export function buildSeedTickets(clients: TenantClient[], today: ISODate): SupportTicket[] {
  const known = new Set(clients.map((client) => client.id));
  return TICKET_SEED.filter((seed) => known.has(seed.clientId)).map((seed) => {
    const messages = seed.messages
      .slice()
      .sort((left, right) => right.daysAgo - left.daysAgo)
      .map((message, index) => ({
        id: `${seed.id}-m${index + 1}`,
        author: message.author,
        body: message.body,
        createdAt: `${addDays(today, -message.daysAgo)}T10:${String(10 + index * 7).padStart(2, '0')}:00.000Z`,
      }));
    return {
      id: seed.id,
      clientId: seed.clientId,
      subject: seed.subject,
      category: seed.category,
      priority: seed.priority,
      status: seed.status,
      createdAt: messages[0].createdAt,
      updatedAt: messages[messages.length - 1].createdAt,
      messages,
    };
  });
}

export const SEED_CA_FIRM_ID = 'cf-vidya';

/**
 * J-3 — a seeded portal login. The password below is the published demo access the launch notes tell
 * a reviewer to type; what the state, the JSON backup and the cloud workspace carry is the digest
 * `seededCredential` returns, salted from the portal ID so a rebuild digests identically on every
 * machine. Nothing in this file's output is a recoverable secret.
 */
function seedPortal(
  portalId: string,
  dbName: string,
  password: string,
): TenantClient['credentials'] {
  return { portalId, dbName, ...seededCredential(password, portalId) };
}

export function seedCaFirms(today: ISODate): CaFirm[] {
  return [
    {
      id: SEED_CA_FIRM_ID,
      name: 'Vidya & Associates',
      ownerName: 'CA Vidya Krishnan',
      mobile: '9886775544',
      email: 'vidya@vidyaca.in',
      loginId: 'VIDYA-CA',
      ...seededCredential(DEMO_FIRM_PASSWORD, 'VIDYA-CA'),
      active: true,
      createdAt: addDays(today, -317),
      maxClients: 1000,
    },
  ];
}

function firmClientUser(
  id: string,
  name: string,
  loginId: string,
  password: string,
  createdAt: ISODate,
): ClientUser {
  return { id, name, loginId, ...seededCredential(password, loginId), createdAt };
}

export function attachSeedFirmAccess(
  clients: TenantClient[],
  firms: CaFirm[],
  today: ISODate,
): TenantClient[] {
  const firm = firms.find((candidate) => candidate.id === SEED_CA_FIRM_ID);
  if (!firm) return clients;
  return clients.map((client) => {
    if (client.id === 'cl-kiran') {
      return {
        ...client,
        caFirmId: firm.id,
        users:
          client.users && client.users.length > 0
            ? client.users
            : [
                firmClientUser(
                  'usr-kiran-1',
                  'Kiran Shah',
                  'KIRAN-TX',
                  'Kiran@26',
                  addDays(today, -300),
                ),
              ],
      };
    }
    if (client.id === 'cl-anand') {
      return {
        ...client,
        caFirmId: firm.id,
        users:
          client.users && client.users.length > 0
            ? client.users
            : [
                firmClientUser(
                  'usr-anand-1',
                  'Dr. Anand Rao',
                  'ANAND-PH',
                  'Anand@26',
                  addDays(today, -30),
                ),
              ],
      };
    }
    return client;
  });
}


/**
 * P-215 — one demo grouping, so the combined reports have something to read on a first run.
 * Sunrise bills Kiran and buys from Deccan under their GSTINs, which is what lets the group
 * balance sheet find intra-group balances to eliminate.
 */
export function seedCompanyGroups(today: ISODate): CompanyGroup[] {
  return [
    {
      id: 'cg-murthy',
      name: 'Murthy group',
      clientIds: ['cl-sunrise', 'cl-kiran', 'cl-deccan'],
      note: 'Three companies, one family. Kiran bills Sunrise and Sunrise buys from Deccan, so the group sheet nets those balances out.',
      createdAt: `${today}T09:15:00.000Z`,
    },
  ];
}

export function createSeedState(today: ISODate = todayLocal()): PersistedState {
  const clients: TenantClient[] = [
    {
      id: 'cl-sunrise',
      businessName: 'Sunrise Traders',
      ownerName: 'Rakesh Murthy',
      mobile: '9876543210',
      email: 'accounts@sunrisetraders.in',
      gstin: '27AABCS1429B1Z1',
      stateCode: '27',
      planTier: 'professional',
      billingCycle: 'monthly',
      trialStartedAt: null,
      trialEndsAt: null,
      nextDueDate: addDays(today, 21),
      lastPaidAt: addDays(today, -9),
      amountDue: 999,
      paymentPending: false,
      autoRenew: true,
      isActive: true,
      createdAt: addDays(today, -410),
      credentials: seedPortal('NX-1001', 'nx_sunrise_traders', 'Sunrise@26'),
      notes: 'Flagship demo workspace. Uses WhatsApp reminders every cycle.',
    },
    {
      id: 'cl-mehta',
      businessName: 'Mehta & Associates',
      ownerName: 'Nisha Mehta',
      mobile: '9820011223',
      email: 'nisha@mehtaassociates.in',
      gstin: '27AABCM5533P1Z8',
      stateCode: '27',
      planTier: 'professional',
      billingCycle: 'monthly',
      trialStartedAt: addDays(today, -8),
      trialEndsAt: addDays(today, 6),
      nextDueDate: null,
      lastPaidAt: null,
      amountDue: 999,
      paymentPending: false,
      autoRenew: false,
      isActive: true,
      createdAt: addDays(today, -8),
      credentials: seedPortal('NX-1002', 'nx_mehta_associates', 'Mehta@26'),
      notes: 'Trial started after a CA referral.',
    },
    {
      id: 'cl-kiran',
      businessName: 'Kiran Textiles',
      ownerName: 'Kiran Shah',
      mobile: '9765432109',
      email: 'kiran@kirantextiles.in',
      gstin: '27AACCK7788R1Z2',
      stateCode: '27',
      planTier: 'enterprise',
      billingCycle: 'yearly',
      trialStartedAt: null,
      trialEndsAt: null,
      nextDueDate: addDays(today, 3),
      lastPaidAt: addDays(today, -362),
      amountDue: 19999,
      paymentPending: false,
      autoRenew: true,
      isActive: true,
      createdAt: addDays(today, -365),
      credentials: seedPortal('NX-1003', 'nx_kiran_textiles', 'Kiran@26'),
    },
    {
      id: 'cl-deccan',
      businessName: 'Deccan Hardware',
      ownerName: 'Imran Qureshi',
      mobile: '9845098450',
      email: 'imran@deccanhardware.in',
      gstin: '29AACDI2244H1Z6',
      stateCode: '29',
      planTier: 'starter',
      billingCycle: 'monthly',
      trialStartedAt: null,
      trialEndsAt: null,
      nextDueDate: addDays(today, -2),
      lastPaidAt: addDays(today, -32),
      amountDue: 499,
      paymentPending: true,
      autoRenew: true,
      isActive: true,
      createdAt: addDays(today, -200),
      credentials: seedPortal('NX-1004', 'nx_deccan_hardware', 'Deccan@26'),
      notes: 'UPI payment pending for the current cycle.',
    },
    {
      id: 'cl-anand',
      businessName: 'Anand Pharma',
      ownerName: 'Dr. Anand Rao',
      mobile: '9900112233',
      email: 'anand@anandpharma.in',
      gstin: '29AAGCA9911J1Z4',
      stateCode: '29',
      planTier: 'starter',
      billingCycle: 'monthly',
      trialStartedAt: addDays(today, -23),
      trialEndsAt: addDays(today, -9),
      nextDueDate: null,
      lastPaidAt: null,
      amountDue: 499,
      paymentPending: false,
      autoRenew: false,
      isActive: true,
      createdAt: addDays(today, -23),
      credentials: seedPortal('NX-1005', 'nx_anand_pharma', 'Anand@26'),
      notes: 'Trial lapsed. Auto-deactivation should pick this up.',
    },
    {
      id: 'cl-bluepeak',
      businessName: 'Bluepeak Logistics',
      ownerName: 'Sana Kapoor',
      mobile: '9739111222',
      email: 'sana@bluepeak.in',
      gstin: '07AABCB6655L1Z9',
      stateCode: '07',
      planTier: 'professional',
      billingCycle: 'monthly',
      trialStartedAt: null,
      trialEndsAt: null,
      nextDueDate: addDays(today, 14),
      lastPaidAt: addDays(today, -16),
      amountDue: 999,
      paymentPending: true,
      autoRenew: true,
      isActive: false,
      createdAt: addDays(today, -140),
      credentials: seedPortal('NX-1006', 'nx_bluepeak_logistics', 'Bluepeak@26'),
      notes: 'Paused at client request until invoice is settled.',
    },
    {
      id: 'cl-vidya',
      businessName: 'Vidya CA Group',
      ownerName: 'Vidya Krishnan',
      mobile: '9886775544',
      email: 'vidya@vidyaca.in',
      gstin: '29AAFCC3322M1Z3',
      stateCode: '29',
      planTier: 'ca_multi_firm',
      billingCycle: 'yearly',
      trialStartedAt: null,
      trialEndsAt: null,
      nextDueDate: addDays(today, 48),
      lastPaidAt: addDays(today, -317),
      amountDue: 29999,
      paymentPending: false,
      autoRenew: true,
      isActive: true,
      createdAt: addDays(today, -317),
      credentials: seedPortal('NX-1007', 'nx_vidya_ca_group', DEMO_FIRM_PASSWORD),
      notes: 'Runs 11 client firms under the multi-firm plan.',
    },
  ];

  const caFirms = seedCaFirms(today);
  const seededClients = attachSeedFirmAccess(clients, caFirms, today);
  const counts = [12, 6, 9, 5, 4, 3, 7];
  const erpData: Record<string, ErpDataset> = {};
  seededClients.forEach((client, index) => {
    erpData[client.id] = buildDataset(client, index, counts[index], today);
  });

  const sunrise = seededClients[0];
  const kiran = seededClients[2];
  const deccan = seededClients[3];
  const bluepeak = seededClients[5];

  const reminderLogs: ReminderLogEntry[] = [
    makeLog(
      sunrise,
      'rule-before-3',
      '3 days before due',
      addDays(today, -30),
      `Namaste ${sunrise.businessName}, this reminder was sent for the previous cycle.`,
    ),
    makeLog(
      kiran,
      'rule-due',
      'On the due date',
      addDays(today, -60),
      `Namaste ${kiran.businessName}, this reminder was sent for the previous cycle.`,
    ),
    makeLog(
      deccan,
      'rule-overdue-2',
      '2 days overdue',
      addDays(today, -33),
      `Namaste ${deccan.businessName}, this reminder was sent for the previous cycle.`,
    ),
    makeLog(
      bluepeak,
      'manual',
      'Manual reminder',
      addDays(today, -14),
      `Namaste ${bluepeak.businessName}, this manual reminder was sent before the workspace was paused.`,
    ),
  ];

  const plans = clonePlans();
  const billing = buildSeedBilling(seededClients, plans, today);
  const tickets = buildSeedTickets(seededClients, today);

  return {
    schemaVersion: 10,
    clients: seededClients,
    caFirms,
    companyGroups: seedCompanyGroups(today),
    plans,
    trialDays: DEFAULT_TRIAL_DAYS,
    rules: DEFAULT_RULES.map((rule) => ({ ...rule })),
    template: { ...DEFAULT_TEMPLATE },
    settings: { ...DEFAULT_SETTINGS },
    reminderLogs,
    erpData,
    erpSession: null,
    adminSession: null,
    caFirmSession: null,
    impersonation: null,
    invoices: billing.invoices,
    paymentMethods: billing.paymentMethods,
    billingEvents: billing.billingEvents,
    tickets,
  };
}
