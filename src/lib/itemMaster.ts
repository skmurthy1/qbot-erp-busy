import { round2, toNumber } from './money';
import type { StockItem } from '@/types/erp';

/** A request from another screen to open this item (or a blank one) in the master. */
export const PENDING_ITEM_KEY = 'nexora.pending.item';

export function requestItemMaster(target: {
  id?: string;
  create?: boolean;
  draft?: Partial<ItemDraft>;
}): void {
  try {
    window.sessionStorage.setItem(PENDING_ITEM_KEY, JSON.stringify(target));
  } catch {
    // A browser with storage disabled still opens the list; only the pre-selection is lost.
  }
}

/**
 * "Add Item Master" — the item fields BUSY shows across its tabs, as one editable draft.
 *
 * Numeric inputs are strings because they are typed into boxes; an empty box means "not
 * set", not zero. `itemFromDraft` is the one place that turns those boxes into the stored
 * `StockItem`, so the screen, the quick-add path and the voucher autofill all agree.
 */
export interface ItemDraft {
  id?: string;
  name: string;
  alias: string;
  printName: string;
  sku: string;
  itemGroup: string;
  description: string;
  unit: string;
  openingQty: string;
  openingRate: string;
  openingValue: string;
  reorderLevel: string;
  godown: string;
  taxCategory: string;
  /** HSN = goods, SAC = services; decides what the code box under it collects. */
  gstCategory: 'HSN' | 'SAC';
  hsn: string;
  gstRate: string;
  salesPriceList: string;
  salesPrice: string;
  purchasePrice: string;
  mrp: string;
  minSalesPrice: string;
  selfValuePrice: string;
  packagingUnit: string;
  conversionFactor: string;
  packagingSalesPrice: string;
  packagingPurchasePrice: string;
  defaultSalesUnit: boolean;
  defaultPurchaseUnit: boolean;
  taxInclusiveSale: boolean;
  taxInclusivePurchase: boolean;
  salesAccount: string;
  purchaseAccount: string;
  saleDiscount: string;
  purchaseDiscount: string;
  saleDiscountCompound: boolean;
  purchaseDiscountCompound: boolean;
  specifySaleDiscountStructure: boolean;
  specifyPurchaseDiscountStructure: boolean;
  saleMarkup: string;
  purchaseMarkup: string;
  saleMarkupCompound: boolean;
  purchaseMarkupCompound: boolean;
  specifySaleMarkupStructure: boolean;
  specifyPurchaseMarkupStructure: boolean;
  setCriticalLevel: boolean;
  serialNoWise: boolean;
  parameterized: boolean;
  mrpWise: boolean;
  expMfgDateRequired: boolean;
  maintainBcn: boolean;
  batchWise: boolean;
  expiryDays: string;
  defaultMc: string;
  freezeMc: boolean;
  skipInGstReports: boolean;
  authorCount: string;
  maintainStockBalance: boolean;
  pickSizingFromDescription: boolean;
  defaultVendor: string;
  extraInfo: string;
  notes: string;
  aliasesText: string;
  image: string;
  optionalFields: { label: string; value: string }[];
}

export const EMPTY_ITEM_DRAFT: ItemDraft = {
  name: '',
  alias: '',
  printName: '',
  sku: '',
  itemGroup: '',
  description: '',
  unit: 'Nos',
  openingQty: '',
  openingRate: '',
  openingValue: '',
  reorderLevel: '',
  godown: 'Main godown',
  taxCategory: '',
  gstCategory: 'HSN',
  hsn: '',
  gstRate: '18',
  salesPriceList: '',
  salesPrice: '',
  purchasePrice: '',
  mrp: '',
  minSalesPrice: '',
  selfValuePrice: '',
  packagingUnit: '',
  conversionFactor: '',
  packagingSalesPrice: '',
  packagingPurchasePrice: '',
  defaultSalesUnit: false,
  defaultPurchaseUnit: false,
  taxInclusiveSale: false,
  taxInclusivePurchase: false,
  salesAccount: 'Not reqd.',
  purchaseAccount: 'Not reqd.',
  saleDiscount: '',
  purchaseDiscount: '',
  saleDiscountCompound: false,
  purchaseDiscountCompound: false,
  specifySaleDiscountStructure: false,
  specifyPurchaseDiscountStructure: false,
  saleMarkup: '',
  purchaseMarkup: '',
  saleMarkupCompound: false,
  purchaseMarkupCompound: false,
  specifySaleMarkupStructure: false,
  specifyPurchaseMarkupStructure: false,
  setCriticalLevel: false,
  serialNoWise: false,
  parameterized: false,
  mrpWise: false,
  expMfgDateRequired: false,
  maintainBcn: false,
  batchWise: false,
  expiryDays: '',
  defaultMc: '',
  freezeMc: false,
  skipInGstReports: false,
  authorCount: '',
  maintainStockBalance: true,
  pickSizingFromDescription: false,
  defaultVendor: '',
  extraInfo: '',
  notes: '',
  aliasesText: '',
  image: '',
  optionalFields: [],
};

export const GST_RATES = [0, 0.25, 3, 5, 12, 18, 28];

/** A small offline HSN/SAC shelf so the lookup action works without a network call. */
export const HSN_SUGGESTIONS: { code: string; label: string }[] = [
  { code: '1006', label: 'Rice' },
  { code: '1701', label: 'Cane or beet sugar' },
  { code: '2710', label: 'Petroleum oils and preparations' },
  { code: '3004', label: 'Medicaments in measured doses' },
  { code: '3917', label: 'Plastic tubes, pipes and fittings' },
  { code: '5208', label: 'Woven fabrics of cotton' },
  { code: '6109', label: 'T-shirts, singlets and vests' },
  { code: '7308', label: 'Structures of iron or steel' },
  { code: '8471', label: 'Automatic data-processing machines' },
  { code: '8517', label: 'Telephone sets and network equipment' },
  { code: '8703', label: 'Motor cars for the transport of persons' },
  { code: '9403', label: 'Other furniture and parts' },
  { code: '9983', label: 'Other professional, technical and business services' },
  { code: '9987', label: 'Maintenance and repair services' },
  { code: '9992', label: 'Education services' },
];

/**
 * The GST category of an item's code. Items saved before the category existed are read from
 * the code itself: SAC numbers are the 99xxxx service codes, everything else is goods.
 */
export function gstCategoryOf(item: Pick<StockItem, 'gstCategory' | 'hsn'>): 'HSN' | 'SAC' {
  return item.gstCategory ?? (item.hsn.startsWith('99') ? 'SAC' : 'HSN');
}

export function hsnError(value: string): string | null {
  const code = value.trim();
  if (!code) return null;
  if (!/^\d+$/.test(code)) return 'HSN / SAC is digits only.';
  if (![4, 6, 8].includes(code.length)) {
    return 'HSN / SAC is 4, 6 or 8 digits under GST.';
  }
  return null;
}

export function lookupHsn(query: string): { code: string; label: string }[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return HSN_SUGGESTIONS.slice(0, 6);
  return HSN_SUGGESTIONS.filter(
    (row) => row.code.includes(needle) || row.label.toLowerCase().includes(needle),
  ).slice(0, 6);
}

/** A number typed into a box: blank is zero, a bad value is refused by `itemErrors`. */
export function numberFrom(value: string, fallback = 0): number {
  const number = toNumber(value);
  return Number.isFinite(number) ? number : fallback;
}

function money(value: number): number {
  return round2(Math.max(0, value));
}

/** The item as the dataset stores it, with every optional field kept only when used. */
export function itemFromDraft(draft: ItemDraft): StockItem {
  const name = draft.name.trim();
  const packagingUnit = draft.packagingUnit.trim();
  const conversion = numberFrom(draft.conversionFactor);
  const aliases = draft.aliasesText
    .split(',')
    .map((alias) => alias.trim())
    .filter(Boolean);
  const optionalFields = draft.optionalFields
    .map((row) => ({ label: row.label.trim(), value: row.value.trim() }))
    .filter((row) => row.label && row.value);
  return {
    id: draft.id ?? '',
    name,
    sku: draft.sku.trim().toUpperCase() || name.slice(0, 6).toUpperCase(),
    description: draft.description.trim() || undefined,
    hsn: draft.hsn.trim() || '0000',
    unit: draft.unit.trim() || 'Nos',
    gstRate: numberFrom(draft.gstRate),
    openingQty: money(numberFrom(draft.openingQty)),
    openingRate: money(numberFrom(draft.openingRate)),
    openingValue: money(numberFrom(draft.openingValue)),
    reorderLevel: money(numberFrom(draft.reorderLevel)),
    godown: draft.godown.trim() || 'Main godown',
    batchTracking: draft.batchWise || undefined,
    serialTracking: draft.serialNoWise || undefined,
    orderUnit: packagingUnit || undefined,
    orderFactor: packagingUnit && conversion > 0 ? conversion : undefined,
    alias: draft.alias.trim() || undefined,
    printName: draft.printName.trim() || undefined,
    itemGroup: draft.itemGroup.trim() || undefined,
    taxCategory: draft.taxCategory.trim() || undefined,
    gstCategory: draft.gstCategory,
    salesPriceList: draft.salesPriceList.trim() || undefined,
    salesPrice: draft.salesPrice.trim() ? money(numberFrom(draft.salesPrice)) : undefined,
    purchasePrice: draft.purchasePrice.trim()
      ? money(numberFrom(draft.purchasePrice))
      : undefined,
    mrp: draft.mrp.trim() ? money(numberFrom(draft.mrp)) : undefined,
    minSalesPrice: draft.minSalesPrice.trim()
      ? money(numberFrom(draft.minSalesPrice))
      : undefined,
    selfValuePrice: draft.selfValuePrice.trim()
      ? money(numberFrom(draft.selfValuePrice))
      : undefined,
    packagingUnit: packagingUnit || undefined,
    conversionFactor: packagingUnit && conversion > 0 ? conversion : undefined,
    packagingSalesPrice: draft.packagingSalesPrice.trim()
      ? money(numberFrom(draft.packagingSalesPrice))
      : undefined,
    packagingPurchasePrice: draft.packagingPurchasePrice.trim()
      ? money(numberFrom(draft.packagingPurchasePrice))
      : undefined,
    defaultSalesUnit: draft.defaultSalesUnit || undefined,
    defaultPurchaseUnit: draft.defaultPurchaseUnit || undefined,
    taxInclusiveSale: draft.taxInclusiveSale || undefined,
    taxInclusivePurchase: draft.taxInclusivePurchase || undefined,
    salesAccount: draft.salesAccount.trim() || 'Not reqd.',
    purchaseAccount: draft.purchaseAccount.trim() || 'Not reqd.',
    saleDiscount: numberFrom(draft.saleDiscount) || undefined,
    purchaseDiscount: numberFrom(draft.purchaseDiscount) || undefined,
    saleDiscountCompound: draft.saleDiscountCompound || undefined,
    purchaseDiscountCompound: draft.purchaseDiscountCompound || undefined,
    specifySaleDiscountStructure: draft.specifySaleDiscountStructure || undefined,
    specifyPurchaseDiscountStructure: draft.specifyPurchaseDiscountStructure || undefined,
    saleMarkup: numberFrom(draft.saleMarkup) || undefined,
    purchaseMarkup: numberFrom(draft.purchaseMarkup) || undefined,
    saleMarkupCompound: draft.saleMarkupCompound || undefined,
    purchaseMarkupCompound: draft.purchaseMarkupCompound || undefined,
    specifySaleMarkupStructure: draft.specifySaleMarkupStructure || undefined,
    specifyPurchaseMarkupStructure: draft.specifyPurchaseMarkupStructure || undefined,
    setCriticalLevel: draft.setCriticalLevel || undefined,
    serialNoWise: draft.serialNoWise || undefined,
    parameterized: draft.parameterized || undefined,
    mrpWise: draft.mrpWise || undefined,
    expMfgDateRequired: draft.expMfgDateRequired || undefined,
    maintainBcn: draft.maintainBcn || undefined,
    batchWise: draft.batchWise || undefined,
    expiryDays: draft.expiryDays.trim() ? Math.floor(numberFrom(draft.expiryDays)) : undefined,
    defaultMc: draft.defaultMc.trim() || undefined,
    freezeMc: draft.freezeMc || undefined,
    skipInGstReports: draft.skipInGstReports || undefined,
    authorCount: draft.authorCount.trim()
      ? Math.floor(numberFrom(draft.authorCount))
      : undefined,
    maintainStockBalance: draft.maintainStockBalance || undefined,
    pickSizingFromDescription: draft.pickSizingFromDescription || undefined,
    defaultVendor: draft.defaultVendor.trim() || undefined,
    extraInfo: draft.extraInfo.trim() || undefined,
    notes: draft.notes.trim() || undefined,
    aliases: aliases.length ? aliases : undefined,
    image: draft.image || undefined,
    optionalFields: optionalFields.length ? optionalFields : undefined,
  };
}

/** The draft an existing item opens on, every box filled with what the item carries. */
export function draftFromItem(item: StockItem): ItemDraft {
  const number = (value?: number) => (value === undefined || value === null ? '' : String(value));
  return {
    ...EMPTY_ITEM_DRAFT,
    id: item.id,
    name: item.name,
    alias: item.alias ?? '',
    printName: item.printName ?? '',
    sku: item.sku,
    itemGroup: item.itemGroup ?? '',
    description: item.description ?? '',
    unit: item.unit,
    openingQty: number(item.openingQty),
    openingRate: number(item.openingRate),
    openingValue: number(item.openingValue),
    reorderLevel: number(item.reorderLevel),
    godown: item.godown,
    taxCategory: item.taxCategory ?? '',
    gstCategory: gstCategoryOf(item),
    hsn: item.hsn,
    gstRate: String(item.gstRate),
    salesPriceList: item.salesPriceList ?? '',
    salesPrice: number(item.salesPrice),
    purchasePrice: number(item.purchasePrice),
    mrp: number(item.mrp),
    minSalesPrice: number(item.minSalesPrice),
    selfValuePrice: number(item.selfValuePrice),
    packagingUnit: item.packagingUnit ?? item.orderUnit ?? '',
    conversionFactor: number(item.conversionFactor ?? item.orderFactor),
    packagingSalesPrice: number(item.packagingSalesPrice),
    packagingPurchasePrice: number(item.packagingPurchasePrice),
    defaultSalesUnit: item.defaultSalesUnit ?? false,
    defaultPurchaseUnit: item.defaultPurchaseUnit ?? false,
    taxInclusiveSale: item.taxInclusiveSale ?? false,
    taxInclusivePurchase: item.taxInclusivePurchase ?? false,
    salesAccount: item.salesAccount ?? 'Not reqd.',
    purchaseAccount: item.purchaseAccount ?? 'Not reqd.',
    saleDiscount: number(item.saleDiscount),
    purchaseDiscount: number(item.purchaseDiscount),
    saleDiscountCompound: item.saleDiscountCompound ?? false,
    purchaseDiscountCompound: item.purchaseDiscountCompound ?? false,
    specifySaleDiscountStructure: item.specifySaleDiscountStructure ?? false,
    specifyPurchaseDiscountStructure: item.specifyPurchaseDiscountStructure ?? false,
    saleMarkup: number(item.saleMarkup),
    purchaseMarkup: number(item.purchaseMarkup),
    saleMarkupCompound: item.saleMarkupCompound ?? false,
    purchaseMarkupCompound: item.purchaseMarkupCompound ?? false,
    specifySaleMarkupStructure: item.specifySaleMarkupStructure ?? false,
    specifyPurchaseMarkupStructure: item.specifyPurchaseMarkupStructure ?? false,
    setCriticalLevel: item.setCriticalLevel ?? false,
    serialNoWise: item.serialNoWise ?? item.serialTracking ?? false,
    parameterized: item.parameterized ?? false,
    mrpWise: item.mrpWise ?? false,
    expMfgDateRequired: item.expMfgDateRequired ?? false,
    maintainBcn: item.maintainBcn ?? false,
    batchWise: item.batchWise ?? item.batchTracking ?? false,
    expiryDays: number(item.expiryDays),
    defaultMc: item.defaultMc ?? '',
    freezeMc: item.freezeMc ?? false,
    skipInGstReports: item.skipInGstReports ?? false,
    authorCount: number(item.authorCount),
    maintainStockBalance: item.maintainStockBalance ?? true,
    pickSizingFromDescription: item.pickSizingFromDescription ?? false,
    defaultVendor: item.defaultVendor ?? '',
    extraInfo: item.extraInfo ?? '',
    notes: item.notes ?? '',
    aliasesText: (item.aliases ?? []).join(', '),
    image: item.image ?? '',
    optionalFields: item.optionalFields ?? [],
  };
}

function rangeError(label: string, value: string, options: { max?: number; integer?: boolean } = {}): string | null {
  if (!value.trim()) return null;
  if (!/^\d+(\.\d+)?$/.test(value.trim())) return `${label} must be a number.`;
  const number = Number(value);
  if (options.max !== undefined && number > options.max) {
    return `${label} cannot exceed ${options.max}.`;
  }
  if (options.integer && !Number.isInteger(number)) return `${label} must be a whole number.`;
  return null;
}

/** Every reason the item cannot be saved, in the order the screen shows them. */
export function itemErrors(draft: ItemDraft, existing: { id: string; name: string }[]): string[] {
  const errors: string[] = [];
  const name = draft.name.trim();
  if (!name) errors.push('Item name is required.');
  if (
    name &&
    existing.some(
      (item) => item.id !== draft.id && item.name.trim().toLowerCase() === name.toLowerCase(),
    )
  ) {
    errors.push('A stock item with this name already exists.');
  }
  const hsn = hsnError(draft.hsn);
  if (hsn) errors.push(hsn);
  if (numberFrom(draft.gstRate) < 0 || numberFrom(draft.gstRate) > 28) {
    errors.push('GST rate is between 0 and 28%.');
  }

  const numeric: [string, string, number?][] = [
    ['Opening stock qty', draft.openingQty],
    ['Opening stock value', draft.openingValue],
    ['Opening rate', draft.openingRate],
    ['Critical level', draft.reorderLevel],
    ['Sales price', draft.salesPrice],
    ['Purchase price', draft.purchasePrice],
    ['M.R.P.', draft.mrp],
    ['Minimum sales price', draft.minSalesPrice],
    ['Self-value price', draft.selfValuePrice],
    ['Packaging sales price', draft.packagingSalesPrice],
    ['Packaging purchase price', draft.packagingPurchasePrice],
  ];
  for (const [label, value] of numeric) {
    const problem = rangeError(label, value);
    if (problem) errors.push(problem);
  }

  for (const [label, value] of [
    ['Sale discount', draft.saleDiscount],
    ['Purchase discount', draft.purchaseDiscount],
  ] as const) {
    const problem = rangeError(label, value, { max: 100 });
    if (problem) errors.push(problem);
  }
  for (const [label, value] of [
    ['Sale markup', draft.saleMarkup],
    ['Purchase markup', draft.purchaseMarkup],
  ] as const) {
    const problem = rangeError(label, value);
    if (problem) errors.push(problem);
  }

  if (draft.packagingUnit.trim()) {
    const factor = numberFrom(draft.conversionFactor);
    if (!(factor > 0)) errors.push('Conversion factor must be greater than zero.');
  } else if (draft.conversionFactor.trim()) {
    errors.push('A conversion factor needs a packaging unit.');
  }

  const expiry = rangeError('Expiry days', draft.expiryDays, { integer: true, max: 3650 });
  if (expiry) errors.push(expiry);
  const authors = rangeError('Total no. of authors', draft.authorCount, { integer: true });
  if (authors) errors.push(authors);
  return errors;
}

/** The taxable rate a voucher line starts on when this item is picked. */
export function itemRateFor(item: StockItem, kind: 'sales' | 'purchase'): number {
  const inclusive = kind === 'sales' ? item.taxInclusiveSale : item.taxInclusivePurchase;
  const gross =
    kind === 'purchase'
      ? item.purchasePrice ?? item.openingRate
      : item.salesPrice ?? item.openingRate;
  if (!inclusive || !item.gstRate) return round2(gross);
  return round2(gross / (1 + item.gstRate / 100));
}

/** The item groups the picker offers: what this workspace already uses, sorted. */
export function itemGroups(items: StockItem[]): string[] {
  return Array.from(
    new Set(items.map((item) => (item.itemGroup ?? '').trim()).filter(Boolean)),
  ).sort((left, right) => left.localeCompare(right));
}

export function itemMatches(item: StockItem, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [
    item.name,
    item.sku,
    item.alias,
    ...(item.aliases ?? []),
    item.itemGroup,
    item.hsn,
    item.description,
  ]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(needle));
}
