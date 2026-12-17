import type {
  CompanyConfig,
  CompanyFeatures,
  ErpDataset,
  ErpPeriod,
  Godown,
  LedgerAccount,
  LedgerEntry,
  PeriodLock,
  Voucher,
  VoucherStatus,
  VoucherType,
} from '@/types/erp';
import { todayLocal } from './date';
import { VOUCHER_META } from './constants';
import { voucherToLedgerEntries } from './gst';
import { defaultCurrencies, defaultFxRates, isKnownCurrency } from './fx';
import { round2 } from './money';
import { defaultPrintTemplates, normalizePrintTemplate } from './printTemplates';
import { defaultInvoicePrintSettings, normalizeInvoicePrintSettings } from './printSettings';
import { defaultUnits } from './units';
import { normalizeMasterLists } from './masterLists';
import { normalizeProject } from './projects';
import { normalizeVoucherClass } from './voucherClasses';

export function financialYearPeriod(today: string): ErpPeriod {
  const [yearString, monthString] = today.split('-');
  const year = Number(yearString);
  const month = Number(monthString);
  const startYear = month >= 4 ? year : year - 1;
  return {
    from: `${startYear}-04-01`,
    to: `${startYear + 1}-03-31`,
    label: `FY ${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`,
  };
}

export function systemAccounts(): LedgerAccount[] {
  const make = (
    name: string,
    group: LedgerAccount['group'],
    id: string,
  ): LedgerAccount => ({
    id,
    name,
    group,
    openingBalance: 0,
    openingType: 'dr',
    isSystem: true,
  });

  return [
    make('Sales', 'sales', 'acc-system-sales'),
    make('Sales Returns', 'sales', 'acc-system-sales-returns'),
    make('Purchases', 'purchase', 'acc-system-purchases'),
    make('Purchase Returns', 'purchase', 'acc-system-purchase-returns'),
    make('Output CGST', 'gst', 'acc-system-output-cgst'),
    make('Output SGST', 'gst', 'acc-system-output-sgst'),
    make('Output IGST', 'gst', 'acc-system-output-igst'),
    make('Input CGST', 'gst', 'acc-system-input-cgst'),
    make('Input SGST', 'gst', 'acc-system-input-sgst'),
    make('Input IGST', 'gst', 'acc-system-input-igst'),
    make('Bank', 'bank', 'acc-system-bank'),
    make('Cash', 'cash', 'acc-system-cash'),
    make('Suspense', 'liability', 'acc-system-suspense'),
    // P-189 — the two sides of an exchange difference. Separate accounts, so the
    // profit and loss statement reads a gain as income and a loss as an expense
    // instead of netting them into one untraceable figure.
    make('Foreign Exchange Gain', 'income', 'acc-system-fx-gain'),
    make('Foreign Exchange Loss', 'expense', 'acc-system-fx-loss'),
  ];
}

export function defaultGodowns(stockItems: { godown?: string }[] = []): Godown[] {
  const names = Array.from(
    new Set(
      stockItems
        .map((item) => (item.godown ?? '').trim())
        .filter((name) => name.length > 0),
    ),
  );
  if (names.length === 0) names.push('Main godown');
  return names.map((name, index) => ({
    id: `gdw-${index + 1}`,
    name,
    isPrimary: index === 0,
  }));
}

/**
 * F11 company features shipped enabled for the demo workspace.
 *
 * `accounting`, `inventory`, `gst`, `orders`, `payroll` and `multiCurrency` are all
 * exercised by the seeded books, so they stay on — the demo carries one USD export
 * invoice and its part-settlement, which is what the currency screen reads.
 * The two exceptions are deliberately off so the demo never advertises a capability it
 * cannot show:
 * - `eInvoice` is off because there is no IRN portal behind the demo (the
 *   e-invoice view renders an unsigned payload when it is switched on).
 * `budgets` is on because the control exists now: a budget is requested, released by someone
 * holding `budget.approve`, and the mode chosen on it decides whether a crossing entry warns,
 * waits in the approval queue, or is refused (P-185).
 * `eWayBill`, `costCentres`, `fixedAssets`, `tds`, `interest` and `billwise`
 * are on because the data model and the seed rows behind them exist now.
 */
export function defaultFeatures(): CompanyFeatures {
  return {
    accounting: true,
    inventory: true,
    gst: true,
    orders: true,
    payroll: true,
    eInvoice: false,
    eWayBill: true,
    multiCurrency: true,
    costCentres: true,
    budgets: true,
    fixedAssets: true,
    tds: true,
    interest: true,
    billwise: true,
  };
}

/**
 * F12 voucher-entry configuration. Accounting mode keeps the money columns
 * authoritative for every voucher type, which matches how the day book and the
 * GST views read the books today; inventory-mode vouchers stamp their own
 * `entryMode` as they are captured.
 */
export function defaultConfig(): CompanyConfig {
  return {
    entryMode: 'accounting',
    numbering: 'automatic',
    warnDuplicate: true,
    blockNegativeStock: true,
    blockExpiryStock: true,
    showBalancesUnderCursor: true,
    printCopies: 1,
    defaultNarration: '',
    // P-007 — INR is the base and amounts carry paise. Both are stored rather than
    // assumed so a second base currency is a configuration change, not a code change.
    baseCurrency: 'INR',
    amountDecimals: 2,
  };
}

/**
 * P-007 — the base currency is whatever the company chose, so it is trusted only after checking
 * it against the catalogue: an unknown code falls back to the rupee, and the decimals are held
 * between none and three, because a formatter cannot print a negative or fractional place.
 */
function normalizeConfig(raw: Partial<CompanyConfig> | undefined): CompanyConfig {
  const merged = { ...defaultConfig(), ...raw };
  const base = (merged.baseCurrency ?? '').trim().toUpperCase() || 'INR';
  merged.baseCurrency = isKnownCurrency(base) ? base : 'INR';
  merged.amountDecimals = Math.max(0, Math.min(3, Math.floor(Number(merged.amountDecimals) || 0)));
  return merged;
}

export function defaultPeriodLock(): PeriodLock {
  return { mode: 'none' };
}

/**
 * Every voucher that still counts towards the books. Deleted vouchers are kept
 * as tombstones for the audit trail, and an optional voucher (P-061) is written
 * for the record only — so any read path doing book maths must go through this
 * instead of touching `dataset.vouchers` directly.
 */
export function activeVouchers(dataset: ErpDataset): Voucher[] {
  return dataset.vouchers.filter(
    (voucher) =>
      !voucher.deleted &&
      !voucher.optional &&
      (voucher.status === undefined || voucher.status === 'posted'),
  );
}

/**
 * What the operator may still see: tombstones apart, including the optional
 * entries that carry a number but move nothing. The day book and the number
 * series read this; the accounts read `activeVouchers`, which is narrower still:
 * a draft, an approval-pending or a reversed document moves no money or stock.
 */
export function visibleVouchers(dataset: ErpDataset): Voucher[] {
  return dataset.vouchers.filter((voucher) => !voucher.deleted);
}

/**
 * Rebuild the ledger posting rows from the live vouchers. Tombstoned vouchers,
 * non-posting document types and drafts/unposted vouchers contribute nothing,
 * which is why post/unpost/delete all funnel through here instead of keeping
 * their own copy of the maths.
 */
export function datasetLedgersFor(dataset: ErpDataset): LedgerEntry[] {
  return activeVouchers(dataset).flatMap((voucher) =>
    voucherToLedgerEntries(voucher, dataset.accounts),
  );
}

export function emptyDataset(today: string = todayLocal()): ErpDataset {
  return {
    vouchers: [],
    ledgers: [],
    accounts: systemAccounts(),
    stockItems: [],
    masterLists: normalizeMasterLists(),
    // P-025 — a company starts with the units the item screen has always offered, already
    // carrying their GST codes, so the master opens on something editable rather than empty.
    units: defaultUnits(),
    attributes: [],
    godowns: defaultGodowns(),
    orders: [],
    // P-054 — indents start empty; the numbering series opens on REQ/xxxx.
    requisitions: [],
    audit: [],
    period: financialYearPeriod(today),
    gstr2b: [],
    gstFilings: [],
    gstFrequency: 'monthly',
    brs: { lines: [], matches: [] },
    employees: [],
    salaryRuns: [],
    attendance: [],
    costCentres: [],
    budgets: [],
    projects: [],
    fixedAssets: [],
    tdsChallans: [],
    interestSchemes: [],
    features: defaultFeatures(),
    config: defaultConfig(),
    periodLock: defaultPeriodLock(),
    operators: [],
    currencies: defaultCurrencies(),
    fxRates: defaultFxRates(today),
    landedCosts: [],
    defaults: [],
    voucherClasses: [],
    ewaySets: [],
    printTemplates: defaultPrintTemplates(),
    invoicePrint: defaultInvoicePrintSettings(),
    itcDecisions: [],
    imsDecisions: [],
    // P-096 / P-101 / P-106 — three registers a company builds up itself. Nothing is invented
    // into them: a new firm projects on the dues its vouchers already carry, reads the books
    // exactly as posted, and saves its first view when somebody asks it to.
    cashPlans: [],
    scenarios: [],
    reportViews: [],
  };
}

/**
 * A voucher written before the lifecycle existed has no `status`. Books that
 * already carry a posting are treated as posted; document types that never post
 * (and anything explicitly flagged `posting: false`) come back as drafts so the
 * ledger regeneration never invents entries for them.
 */
function inferredVoucherStatus(voucher: Voucher): VoucherStatus {
  if (!isPostingVoucher(voucher.type) || voucher.posting === false) return 'draft';
  return 'posted';
}

export function normalizeDataset(
  raw: Partial<ErpDataset> | null | undefined,
  today: string = todayLocal(),
): ErpDataset {
  const fallback = emptyDataset(today);
  const dataset: ErpDataset = {
    vouchers: Array.isArray(raw?.vouchers)
      ? raw.vouchers.map((voucher) => ({
          ...voucher,
          lines: Array.isArray(voucher.lines) ? voucher.lines : [],
          consumption: Array.isArray(voucher.consumption) ? voucher.consumption : undefined,
          allocations: Array.isArray(voucher.allocations) ? voucher.allocations : [],
          history: Array.isArray(voucher.history) ? voucher.history : [],
          attachments: Array.isArray(voucher.attachments) ? voucher.attachments : [],
          tds: Array.isArray(voucher.tds) ? voucher.tds : [],
          // P-142 — a bill saved before extensions existed has only four fields. Keep it
          // and make the new ones safe to read, rather than dropping the document.
          ewayBill: voucher.ewayBill
            ? {
                ...voucher.ewayBill,
                distanceKm: Number(voucher.ewayBill.distanceKm) || undefined,
                extensions: Array.isArray(voucher.ewayBill.extensions)
                  ? voucher.ewayBill.extensions
                  : undefined,
              }
            : undefined,
          deleted: voucher.deleted === true,
          status: voucher.status ?? inferredVoucherStatus(voucher),
        }))
      : [],
    ledgers: Array.isArray(raw?.ledgers) ? raw.ledgers : [],
    accounts:
      Array.isArray(raw?.accounts) && raw.accounts.length > 0
        ? raw.accounts.map((account) => ({
            ...account,
            openingBalance: Number(account.openingBalance) || 0,
            openingType: account.openingType === 'cr' ? 'cr' : 'dr',
            addresses: Array.isArray(account.addresses) ? account.addresses : [],
            creditLimit: Number(account.creditLimit) || 0,
            billwise: account.billwise ?? false,
            bank: account.bank ?? undefined,
          }))
        : fallback.accounts,
    stockItems: Array.isArray(raw?.stockItems)
      ? raw.stockItems.map((item) => ({
          ...item,
          gstRate: Number(item.gstRate) || 0,
          openingQty: Number(item.openingQty) || 0,
          openingRate: Number(item.openingRate) || 0,
          reorderLevel: Number(item.reorderLevel) || 0,
          // P-158 / P-166 — an item saved before these existed stays exactly as it was.
          orderFactor: item.orderFactor ? Number(item.orderFactor) || 0 : undefined,
          attributes:
            item.attributes && typeof item.attributes === 'object' ? item.attributes : undefined,
        }))
      : [],
    masterLists: normalizeMasterLists(raw?.masterLists),
    // P-025 — a workspace saved before the unit master gets the built-in list, so the item
    // dropdown and the HSN UQC column behave the same on an old file and a new one. A company
    // that deleted every unit is not a company, so the fallback costs nothing.
    units:
      Array.isArray(raw?.units) && raw.units.length > 0
        ? raw.units.map((unit, index) => ({
            id: unit.id ?? `unit-${index + 1}`,
            name: unit.name,
            formalName: unit.formalName || undefined,
            uqc: String(unit.uqc || 'NOS').trim().toUpperCase(),
            decimals: Number.isFinite(Number(unit.decimals))
              ? Math.max(0, Math.min(4, Math.round(Number(unit.decimals))))
              : 0,
            baseUnit: unit.baseUnit || undefined,
            factor: unit.baseUnit ? Number(unit.factor) || 0 : undefined,
          }))
        : fallback.units,
    attributes: Array.isArray(raw?.attributes)
      ? raw.attributes.map((dimension, index) => ({
          id: dimension.id ?? `att-${index + 1}`,
          name: dimension.name,
          values: Array.isArray(dimension.values)
            ? [...new Set(dimension.values.map((value) => String(value).trim()).filter(Boolean))]
            : [],
        }))
      : [],
    godowns:
      Array.isArray(raw?.godowns) && raw.godowns.length > 0
        ? raw.godowns.map((godown, index) => ({
            id: godown.id ?? `gdw-${index + 1}`,
            name: godown.name,
            isPrimary: godown.isPrimary ?? index === 0,
          }))
        : defaultGodowns(raw?.stockItems ?? []),
    orders: Array.isArray(raw?.orders)
      ? raw.orders.map((order) => ({ ...order, status: order.status ?? 'open' }))
      : [],
    // P-054 — an indent keeps its status; anything unreadable falls back to pending, because a
    // record that lost its state is still a request somebody raised, not a draft to ignore.
    requisitions: Array.isArray(raw?.requisitions)
      ? raw.requisitions.map((row, index) => ({
          ...row,
          id: row.id ?? `req-${index + 1}`,
          lines: Array.isArray(row.lines) ? row.lines : [],
          estimatedValue:
            Number(row.estimatedValue) ||
            (Array.isArray(row.lines)
              ? row.lines.reduce((sum, line) => sum + (Number(line.quantity) || 0) * (Number(line.estRate) || 0), 0)
              : 0),
          status: (['draft', 'pending', 'approved', 'rejected', 'ordered', 'cancelled'] as const).includes(
            row.status,
          )
            ? row.status
            : 'pending',
        }))
      : [],
    audit: Array.isArray(raw?.audit) ? raw.audit : [],
    period: raw?.period?.from && raw?.period?.to ? raw.period : fallback.period,
    gstr2b: Array.isArray(raw?.gstr2b) ? raw.gstr2b : [],
    gstFilings: Array.isArray(raw?.gstFilings) ? raw.gstFilings : [],
    gstFrequency: raw?.gstFrequency === 'quarterly' ? 'quarterly' : 'monthly',
    brs: {
      lines: Array.isArray(raw?.brs?.lines) ? raw.brs.lines : [],
      matches: Array.isArray(raw?.brs?.matches) ? raw.brs.matches : [],
      importedAt: raw?.brs?.importedAt,
      fileName: raw?.brs?.fileName,
    },
    employees: Array.isArray(raw?.employees)
      ? raw.employees.map((employee) => ({
          ...employee,
          monthlySalary: Number(employee.monthlySalary) || 0,
          tdsPercent: Number(employee.tdsPercent) || 0,
          active: employee.active ?? true,
        }))
      : [],
    salaryRuns: Array.isArray(raw?.salaryRuns) ? raw.salaryRuns : [],
    // P-057 — a workspace saved before the register existed simply has no rows, which
    // is the same answer as "everyone worked the full month".
    attendance: Array.isArray(raw?.attendance)
      ? raw.attendance.map((row) => ({
          ...row,
          workingDays: Number(row.workingDays) || 0,
          presentDays: Number(row.presentDays) || 0,
          lopDays: Number(row.lopDays) || 0,
        }))
      : [],
    costCentres: Array.isArray(raw?.costCentres)
      ? raw.costCentres.map((centre) => ({
          ...centre,
          name: centre.name ?? '',
        }))
      : [],
    // P-036 — a project with no id or name cannot be booked against or reported on, so it is
    // dropped on the way in rather than offered as a row that owns other people's money.
    projects: Array.isArray(raw?.projects)
      ? raw.projects
          .filter((row) => typeof row?.id === 'string' && typeof row.name === 'string')
          .map((row) => normalizeProject(row))
      : [],
    // P-185 — a budget written before the request flow existed is an approved one: its limit was
    // already binding spend, and re-opening it for approval would silently switch the control off.
    budgets: Array.isArray(raw?.budgets)
      ? raw.budgets.map((budget) => ({
          ...budget,
          limit: Number(budget.limit) || 0,
          alertPercent: Number(budget.alertPercent) || 80,
          control: budget.control && ['none', 'warn', 'approve', 'block'].includes(budget.control)
            ? budget.control
            : 'warn',
          status: budget.status && ['proposed', 'approved', 'rejected'].includes(budget.status)
            ? budget.status
            : 'approved',
          proposed:
            budget.proposed && Number(budget.proposed.limit) > 0
              ? { ...budget.proposed, limit: Number(budget.proposed.limit) }
              : undefined,
        }))
      : [],
    fixedAssets: Array.isArray(raw?.fixedAssets)
      ? raw.fixedAssets.map((asset) => ({
          ...asset,
          cost: Number(asset.cost) || 0,
          salvageValue: Number(asset.salvageValue) || 0,
          usefulYears: Number(asset.usefulYears) || 0,
          depreciation: Array.isArray(asset.depreciation) ? asset.depreciation : [],
        }))
      : [],
    tdsChallans: Array.isArray(raw?.tdsChallans)
      ? raw.tdsChallans.map((challan) => ({
          ...challan,
          amount: Number(challan.amount) || 0,
        }))
      : [],
    interestSchemes: Array.isArray(raw?.interestSchemes) ? raw.interestSchemes : [],
    features: { ...defaultFeatures(), ...raw?.features },
    config: normalizeConfig(raw?.config),
    periodLock: { ...defaultPeriodLock(), ...raw?.periodLock },
    // An empty roster is a real state, not a gap: with no operators recorded the
    // company stays unrestricted (security.ts `can`) instead of locking the owner out.
    operators: Array.isArray(raw?.operators)
      ? raw.operators.map((operator) => ({
          ...operator,
          allow: Array.isArray(operator.allow) ? operator.allow : [],
          deny: Array.isArray(operator.deny) ? operator.deny : [],
          active: operator.active !== false,
        }))
      : [],
    // P-188 — an existing company that predates the currency tables is given the full
    // catalogue and the opening rate curve. A rate list that was deliberately emptied
    // stays empty; only a missing one is seeded.
    currencies:
      Array.isArray(raw?.currencies) && raw.currencies.length > 0 ? raw.currencies : defaultCurrencies(),
    fxRates: Array.isArray(raw?.fxRates) ? raw.fxRates : defaultFxRates(today),
    // P-073 / P-072 — both are registers the company builds up, so an older payload
    // simply starts empty rather than being handed invented charges or defaults.
    landedCosts: Array.isArray(raw?.landedCosts) ? raw.landedCosts : [],
    defaults: Array.isArray(raw?.defaults) ? raw.defaults : [],
    // P-071 — a class whose id, name or line list did not survive the round trip cannot be
    // offered on the entry screen or enforced by the store, so it is dropped rather than
    // normalised into something that restricts the wrong desk.
    voucherClasses: Array.isArray(raw?.voucherClasses)
      ? raw.voucherClasses
          .filter(
            (row) =>
              typeof row?.id === 'string' &&
              typeof row.name === 'string' &&
              Array.isArray(row.lines),
          )
          .map((row) => normalizeVoucherClass(row))
      : [],
    ewaySets: Array.isArray(raw?.ewaySets)
      ? raw.ewaySets.map((set) => ({
          ...set,
          totalValue: Number(set.totalValue) || 0,
          voucherIds: Array.isArray(set.voucherIds) ? set.voucherIds : [],
        }))
      : [],
    // P-217 — a company that predates the designer is given the three sheets that ship with
    // every company, because the renderer needs an answer for a voucher type nobody has
    // configured. A list a firm edited is normalised field by field instead of replaced:
    // an older payload may be missing a flag that has since been added.
    printTemplates:
      Array.isArray(raw?.printTemplates) && raw.printTemplates.length > 0
        ? raw.printTemplates.map((template) => normalizePrintTemplate(template))
        : defaultPrintTemplates(),
    invoicePrint: normalizeInvoicePrintSettings(raw?.invoicePrint),
    // P-126 / P-128 — the ITC board's durable decisions. A workspace saved before the workbench
    // has no rows and is not invented into any: its decisions, if it has any, are still read out
    // of the change log by `readItcDecisions`, which is why these stay optional.
    itcDecisions: Array.isArray(raw?.itcDecisions)
      ? raw.itcDecisions.filter((row) => typeof row?.docRef === 'string' && typeof row.bucket === 'string')
      : [],
    imsDecisions: Array.isArray(raw?.imsDecisions)
      ? raw.imsDecisions.filter((row) => typeof row?.docRef === 'string' && typeof row.action === 'string')
      : [],
    // P-096 — an expected movement is only worth reading if its date and amount survived the
    // round trip, so a malformed row is dropped rather than defaulted into something the firm
    // will budget against. An absent list is the normal case for an older workspace.
    cashPlans: Array.isArray(raw?.cashPlans)
      ? raw.cashPlans
          .filter((row) => typeof row?.name === 'string' && Number.isFinite(Number(row?.amount)))
          .map((row) => ({
            ...row,
            amount: round2(Number(row.amount)),
            direction: row.direction === 'in' ? 'in' : 'out',
            cadence: row.cadence === 'monthly' || row.cadence === 'quarterly' ? row.cadence : 'once',
            anchor: typeof row.anchor === 'string' ? row.anchor : today,
            active: row.active !== false,
          }))
      : [],
    // P-101 — a scenario's whole value is that its switches are booleans and not undefined, so
    // the basis line can state each one. A row missing its name cannot be named on a report, so
    // it is dropped instead of rendering as "Unnamed basis".
    scenarios: Array.isArray(raw?.scenarios)
      ? raw.scenarios
          .filter((row) => typeof row?.name === 'string' && row.name.trim() !== '')
          .map((row) => ({
            ...row,
            includeOptional: row.includeOptional === true,
            includeDrafts: row.includeDrafts === true,
            includeMemorandum: row.includeMemorandum === true,
          }))
      : [],
    activeScenarioId:
      typeof raw?.activeScenarioId === 'string' && raw.activeScenarioId !== 'base'
        ? raw.activeScenarioId
        : undefined,
    // P-106 — the saved reading keeps its report and preset; a range it cannot honour is repaired
    // at resolve time (`resolveView`), not by silently rewriting what the person saved.
    reportViews: Array.isArray(raw?.reportViews)
      ? raw.reportViews.filter(
          (row) => typeof row?.name === 'string' && typeof row?.report === 'string',
        )
      : [],
  };
  // P-007 — the base currency is always on the company's own list, so the currency screen can
  // show it as the base row instead of the company appearing to trade in something it lacks.
  if (!dataset.currencies.some((entry) => entry.code === dataset.config.baseCurrency)) {
    dataset.currencies = [
      { code: dataset.config.baseCurrency, name: dataset.config.baseCurrency, symbol: dataset.config.baseCurrency },
      ...dataset.currencies,
    ];
  }
  return dataset;
}

/**
 * Whether a voucher type writes ledger entries. Driven by VOUCHER_META so the
 * constant stays the single source of truth: quotation, delivery challan,
 * receipt note, purchase order, both rejection notes and memorandum are
 * document-only, physical stock and the money vouchers post.
 */
export function isPostingVoucher(type: VoucherType): boolean {
  return VOUCHER_META[type].posting;
}

/**
 * Voucher types whose lines are itemised against stock. The original twelve keep
 * their existing answers here (notably stock journal and physical stock stay
 * out, because they adjust quantities rather than trade goods with a party); the
 * new order-class documents join the set.
 */
const INVENTORY_VOUCHER_TYPES: VoucherType[] = [
  'sales',
  'purchase',
  'credit_note',
  'debit_note',
  'quotation',
  'delivery_challan',
  'receipt_note',
  'purchase_order',
  'rejection_in',
  'rejection_out',
];

export function isInventoryVoucher(type: VoucherType): boolean {
  return INVENTORY_VOUCHER_TYPES.includes(type);
}

/** Order-class and goods-movement documents, i.e. everything with line items. */
export function isTradeVoucher(type: VoucherType): boolean {
  return isInventoryVoucher(type);
}
