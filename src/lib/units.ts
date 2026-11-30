import type {
  AttributeDimension,
  StockItem,
  UnitOfMeasure,
  Voucher,
  VoucherLine,
} from '@/types/erp';
import { uid } from './id';

/**
 * P-025 / P-158 / P-166 — the unit and attribute seam.
 *
 * Until now a stock item carried one free-text word for its unit and that word was used for
 * three different jobs: what the bill line says, what the GST return's UQC column says, and
 * how many decimals the operator may type. Tally keeps them apart in a unit master, and the
 * difference is not cosmetic — a return that reports `Kg` where the portal expects `KGS`, or
 * a unit of `Box` billed as one when the shelf counts twelve, is a filing and stock error.
 *
 * The seam is deliberately additive: `StockItem.unit` stays the string a line carries, and
 * every resolver here falls back to the old behaviour when a company has no master, so a firm
 * already on the app keeps its figures exactly and only gains the columns it fills in.
 */

/**
 * The statutory Unit Quantity Codes, taken from the GSTN master code list the e-invoice and
 * e-way-bill portals validate against (einvoice1.gst.gov.in → Master Codes → UQC Codes). The
 * spelling is the portal's, not ours, which is the whole point of keeping the list: kilogram is
 * `KGS`, gramme is `GMS`, metric ton is `MTS`, centimetre is `CMS`, square foot is `SQF`, yard is
 * `YDS` — and a code that is not on this table (a "RUN" for running metres, a "BBL" for barrels,
 * a bare "KG") is rejected by the return, not by us. Labels are ours, so the dropdown reads
 * normally; `OTH` covers a unit genuinely outside the table.
 */
export const GST_UNIT_CODES: { code: string; label: string }[] = [
  { code: 'BAG', label: 'Bags' },
  { code: 'BAL', label: 'Bales' },
  { code: 'BDL', label: 'Bundles' },
  { code: 'BKL', label: 'Buckles' },
  { code: 'BOU', label: 'Billion units' },
  { code: 'BOX', label: 'Box' },
  { code: 'BTL', label: 'Bottles' },
  { code: 'BUN', label: 'Bunches' },
  { code: 'CAN', label: 'Cans' },
  { code: 'CBM', label: 'Cubic metres' },
  { code: 'CCM', label: 'Cubic centimetres' },
  { code: 'CMS', label: 'Centimetres' },
  { code: 'CTN', label: 'Cartons' },
  { code: 'DOZ', label: 'Dozens' },
  { code: 'DRM', label: 'Drums' },
  { code: 'GGK', label: 'Great gross' },
  { code: 'GMS', label: 'Grammes' },
  { code: 'GRS', label: 'Gross' },
  { code: 'GYD', label: 'Gross yards' },
  { code: 'KGS', label: 'Kilograms' },
  { code: 'KLR', label: 'Kilolitres' },
  { code: 'KME', label: 'Kilometres' },
  { code: 'LTR', label: 'Litres' },
  { code: 'MLT', label: 'Millilitres' },
  { code: 'MTR', label: 'Metres' },
  { code: 'MTS', label: 'Metric tonnes' },
  { code: 'NOS', label: 'Numbers' },
  { code: 'OTH', label: 'Others' },
  { code: 'PAC', label: 'Packs' },
  { code: 'PCS', label: 'Pieces' },
  { code: 'PRS', label: 'Pairs' },
  { code: 'QTL', label: 'Quintal' },
  { code: 'ROL', label: 'Rolls' },
  { code: 'SET', label: 'Sets' },
  { code: 'SQF', label: 'Square feet' },
  { code: 'SQM', label: 'Square metres' },
  { code: 'SQY', label: 'Square yards' },
  { code: 'TBS', label: 'Tablets' },
  { code: 'TGM', label: 'Ten gross' },
  { code: 'THD', label: 'Thousands' },
  { code: 'TON', label: 'Tonnes' },
  { code: 'TUB', label: 'Tubes' },
  { code: 'UGS', label: 'US gallons' },
  { code: 'UNT', label: 'Units' },
  { code: 'YDS', label: 'Yards' },
];

const UQC_BY_CODE = new Map(GST_UNIT_CODES.map((entry) => [entry.code, entry.label]));

export function isKnownUqc(code: string): boolean {
  return UQC_BY_CODE.has(code.trim().toUpperCase());
}

export function uqcLabel(code: string): string {
  return UQC_BY_CODE.get(code.trim().toUpperCase()) ?? '';
}

/**
 * The units a company gets without being asked to define them. The names match the list the
 * item screen has always offered, so switching on the master changes nothing until a firm
 * edits a row; the conversions are the ones a trading firm actually keeps (a dozen is twelve,
 * a roll of wire is a hundred metres).
 */
export function defaultUnits(): UnitOfMeasure[] {
  const rows: Omit<UnitOfMeasure, 'id'>[] = [
    { name: 'Nos', formalName: 'Numbers', uqc: 'NOS', decimals: 0 },
    { name: 'Pcs', formalName: 'Pieces', uqc: 'PCS', decimals: 0 },
    { name: 'Kg', formalName: 'Kilogram', uqc: 'KGS', decimals: 3 },
    { name: 'Metre', formalName: 'Metre', uqc: 'MTR', decimals: 2 },
    { name: 'Litre', formalName: 'Litre', uqc: 'LTR', decimals: 2 },
    { name: 'Box', formalName: 'Box', uqc: 'BOX', decimals: 0, baseUnit: 'Nos', factor: 12 },
    { name: 'Roll', formalName: 'Roll', uqc: 'ROL', decimals: 2, baseUnit: 'Metre', factor: 100 },
    { name: 'Dozen', formalName: 'Dozen', uqc: 'DOZ', decimals: 2, baseUnit: 'Nos', factor: 12 },
  ];
  return rows.map((row) => ({ ...row, id: uid('unit') }));
}

/**
 * What a unit dropdown offers. A company that has never opened the unit master gets the same
 * seven words the item screen has always listed, so turning the master on changes the menu only
 * when the firm actually adds a row — never by removing one a bill line is already using.
 */
export const FALLBACK_UNIT_NAMES = ['Nos', 'Pcs', 'Kg', 'Metre', 'Litre', 'Box', 'Roll'];

export function unitNameOptions(units: UnitOfMeasure[] | undefined): string[] {
  const names = (units ?? []).map((unit) => unit.name).filter((name) => name.trim());
  return names.length ? names : FALLBACK_UNIT_NAMES;
}

/** A unit's name is its key, matched the way every other master in this app matches a name. */
export function findUnit(units: UnitOfMeasure[] | undefined, name: string): UnitOfMeasure | undefined {
  const key = (name ?? '').trim().toLowerCase();
  if (!key) return undefined;
  return (units ?? []).find((unit) => unit.name.trim().toLowerCase() === key);
}

/**
 * The built-in list, built once. The resolvers below run per HSN row and per exported stock
 * item, and a company without a master should not pay for a new set of ids every time it asks
 * what code `Kg` carries.
 */
let builtInUnits: UnitOfMeasure[] | null = null;
function builtIn(): UnitOfMeasure[] {
  builtInUnits ??= defaultUnits();
  return builtInUnits;
}

/**
 * The statutory code a return prints for a unit. Falls back through the built-in list to the
 * old upper-casing so a workspace saved before the unit master exists reports the same
 * quantity it always did and not an empty UQC column.
 */
export function uqcFor(name: string, units?: UnitOfMeasure[]): string {
  const master = findUnit(units, name) ?? findUnit(builtIn(), name);
  if (master) return master.uqc.toUpperCase();
  return (name || 'NOS').trim().toUpperCase();
}

/** How many decimals this unit may be typed with; an unknown unit stays whole-numbered. */
export function decimalsFor(name: string, units?: UnitOfMeasure[]): number {
  const master = findUnit(units, name) ?? findUnit(builtIn(), name);
  const decimals = Number(master?.decimals ?? 0);
  return Number.isFinite(decimals) ? Math.max(0, Math.min(4, Math.round(decimals))) : 0;
}

/** A unit displays a tenth of a gram differently from a hundred numbers. */
export function formatQuantity(quantity: number, name: string, units?: UnitOfMeasure[]): string {
  const decimals = decimalsFor(name, units);
  const value = Number(quantity) || 0;
  return value.toFixed(decimals);
}

/**
 * Convert a quantity typed in `name` down to the unit at the bottom of the chain.
 *
 * A compound unit is a definition, not a multiplier someone remembers, so the chain is walked
 * (Box → Nos, Roll → Metre) with each hop multiplying its factor. Two things stop it being a
 * stack overflow: a unit that names itself, and a pair that points at each other — both return
 * the quantity unchanged rather than looping, because a firm with a circular definition wants
 * the number it typed until it fixes the master.
 */
export function toBase(name: string, quantity: number, units?: UnitOfMeasure[]): number {
  const value = Number(quantity) || 0;
  if (!Number.isFinite(value)) return 0;
  const seen = new Set<string>();
  let amount = value;
  let current = findUnit(units, name);
  let hops = 0;
  while (current?.baseUnit && current.factor && hops < 8) {
    const key = current.name.trim().toLowerCase();
    if (seen.has(key)) return value;
    // "1 Box = 12 Box" is a definition that would multiply forever; the screen refuses it, and
    // a workspace that already carries one keeps the number the operator typed.
    if (current.baseUnit.trim().toLowerCase() === key) return value;
    seen.add(key);
    const factor = Number(current.factor);
    if (!Number.isFinite(factor) || factor <= 0) return value;
    amount *= factor;
    hops += 1;
    const next = findUnit(units, current.baseUnit);
    if (!next || next.name.trim().toLowerCase() === key) break;
    current = next;
  }
  return Number(amount.toFixed(4));
}

/** The same chain run backwards: how many `name` the stock figure is worth. */
export function fromBase(name: string, quantity: number, units?: UnitOfMeasure[]): number {
  const base = toBase(name, 1, units);
  if (!base || base === 1) return Number(quantity) || 0;
  return Number(((Number(quantity) || 0) / base).toFixed(4));
}

/**
 * P-158 — the order unit. A firm that buys in cartons and stocks in numbers records the
 * purchase order in the unit the supplier quotes and the stock in the unit the shelf counts;
 * `orderFactor` is what one of theirs holds of ours.
 */
export function orderToBase(item: StockItem, quantity: number): number {
  const factor = Number(item.orderFactor) || 1;
  return Number(((Number(quantity) || 0) * factor).toFixed(4));
}

export function baseToOrder(item: StockItem, quantity: number): number {
  const factor = Number(item.orderFactor) || 1;
  if (factor <= 0) return Number(quantity) || 0;
  return Number(((Number(quantity) || 0) / factor).toFixed(4));
}

/** What an order line is worth per stock unit when the supplier priced it per order unit. */
export function orderRateToBase(item: StockItem, rate: number): number {
  const factor = Number(item.orderFactor) || 1;
  if (factor <= 0) return Number(rate) || 0;
  return Number(((Number(rate) || 0) / factor).toFixed(4));
}

/**
 * P-158 — the order is written in the unit the supplier quotes; the voucher is the document that
 * moves stock, so it has to be written in the unit the shelf counts. This is the one hop where
 * that translation happens, and the amount is carried across untouched rather than recomputed
 * from a rounded rate.
 *
 * A line only converts when it was genuinely typed in the order unit: an item with no order
 * unit, a line already in the stock unit, or a firm whose order unit and stock unit are the same
 * word all pass through exactly as they were, so nothing that used to convert still does.
 */
export function orderLineToStock(items: StockItem[], line: VoucherLine): VoucherLine {
  const item = items.find(
    (candidate) =>
      (line.stockItemId ? candidate.id === line.stockItemId : false) ||
      candidate.name.trim().toLowerCase() === (line.ledgerName ?? '').trim().toLowerCase(),
  );
  const orderUnit = item?.orderUnit?.trim();
  const stockUnit = item?.unit?.trim() ?? '';
  if (!item || !orderUnit || !(Number(item.orderFactor) > 0)) return line;
  const key = (value: string | undefined) => (value ?? '').trim().toLowerCase();
  if (key(line.unit) !== key(orderUnit) || key(stockUnit) === key(orderUnit)) return line;
  const quantity = orderToBase(item, line.quantity ?? 0);
  if (!quantity) return line;
  const taxable = Number(line.taxable) || 0;
  return {
    ...line,
    quantity,
    rate: Number((taxable / quantity).toFixed(4)),
    unit: stockUnit || orderUnit,
  };
}

/**
 * Why a unit is not saveable yet. Names are identity, so a duplicate is refused rather than
 * merged; a conversion has to point at a unit that exists and cannot point at itself, because
 * "1 Box = 12 Box" would make every box multiply into infinity.
 */
export function unitErrors(
  unit: Partial<UnitOfMeasure>,
  units: UnitOfMeasure[],
  editingId?: string,
): string[] {
  const errors: string[] = [];
  const name = (unit.name ?? '').trim();
  if (!name) {
    errors.push('A unit needs the name an item or a bill line will show.');
    return errors;
  }
  if (units.some((row) => row.id !== editingId && row.name.trim().toLowerCase() === name.toLowerCase())) {
    errors.push(`Another unit is already called "${name}" — a name is how a bill line finds its unit.`);
  }
  const uqc = (unit.uqc ?? '').trim().toUpperCase();
  if (!uqc) {
    errors.push('Every unit needs the GST unit code a return prints, such as NOS or KGS.');
  } else if (!isKnownUqc(uqc)) {
    errors.push(`"${unit.uqc}" is not on the GST unit-code list; a return will reject it.`);
  }
  const decimals = Number(unit.decimals ?? 0);
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 4) {
    errors.push('Decimal places are a whole number between 0 and 4.');
  }
  if (unit.baseUnit) {
    const base = unit.baseUnit.trim();
    if (base.toLowerCase() === name.toLowerCase()) {
      errors.push(`"${name}" cannot be defined in itself.`);
    } else if (!findUnit(units, base) && base.toLowerCase() !== name.toLowerCase()) {
      errors.push(`There is no unit called "${base}" to convert ${name} into.`);
    }
    const factor = Number(unit.factor ?? 0);
    if (!Number.isFinite(factor) || factor <= 0) {
      errors.push('A compound unit needs how many of the base unit one of it holds.');
    }
  }
  return errors;
}

/**
 * How hard a unit is still in use: which item masters price themselves in it (as their stock
 * unit or their order unit) and how many live voucher lines were typed in it. The delete is
 * refused on this, and the master screen quotes the same numbers back, because a rule the
 * screen guesses at is a rule the operator cannot trust.
 */
export function unitUsage(
  items: StockItem[],
  vouchers: Voucher[],
  name: string,
): { items: number; vouchers: number } {
  const key = (name ?? '').trim().toLowerCase();
  const same = (value: string | undefined) => (value ?? '').trim().toLowerCase() === key;
  return {
    items: items.filter((item) => same(item.unit) || same(item.orderUnit)).length,
    vouchers: vouchers.filter(
      (voucher) => !voucher.deleted && voucher.lines.some((line) => same(line.unit)),
    ).length,
  };
}

/* ---------------------------------------------------------------- P-166 attributes */

export function findDimension(
  dimensions: AttributeDimension[] | undefined,
  name: string,
): AttributeDimension | undefined {
  const key = (name ?? '').trim().toLowerCase();
  return (dimensions ?? []).find((row) => row.name.trim().toLowerCase() === key);
}

/** The item's answer for one dimension, or an empty string when the firm has not set it. */
export function attributeValue(item: StockItem, dimension: string): string {
  return item.attributes?.[dimension] ?? '';
}

/** Reads across every spelling of the dimension name, because the map is keyed on the label. */
export function attributeValueFor(item: StockItem, dimension: AttributeDimension): string {
  if (!item.attributes) return '';
  const match = Object.keys(item.attributes).find(
    (key) => key.trim().toLowerCase() === dimension.name.trim().toLowerCase(),
  );
  return match ? (item.attributes[match] ?? '') : '';
}

/** "Arvind · M · Navy" — the string an item grid and a pick list show for one row. */
export function attributeSummary(item: StockItem, dimensions: AttributeDimension[]): string {
  return dimensions
    .map((dimension) => attributeValueFor(item, dimension))
    .filter((value) => value)
    .join(' · ');
}

/**
 * Filter an item list by chosen attribute values. A dimension with no choice applied lets
 * everything through, and a choice applies only to items that carry that exact value — this is
 * the pick-list filter Tally offers on Additional Item Details, and it is why the values are a
 * list the firm controls rather than free text.
 */
export function filterByAttributes(
  items: StockItem[],
  dimensions: AttributeDimension[],
  selected: Record<string, string>,
): StockItem[] {
  const active = dimensions.filter((dimension) => (selected[dimension.name] ?? '').trim());
  if (!active.length) return items;
  return items.filter((item) =>
    active.every(
      (dimension) =>
        attributeValueFor(item, dimension).trim().toLowerCase() ===
        (selected[dimension.name] ?? '').trim().toLowerCase(),
    ),
  );
}

/** Every value the firm has actually used on an item, so a report can list what exists. */
export function usedAttributeValues(
  items: StockItem[],
  dimension: AttributeDimension,
): { value: string; items: number }[] {
  const counts = new Map<string, { value: string; items: number }>();
  for (const item of items) {
    const value = attributeValueFor(item, dimension).trim();
    if (!value) continue;
    const row = counts.get(value.toLowerCase()) ?? { value, items: 0 };
    row.items += 1;
    counts.set(value.toLowerCase(), row);
  }
  return [...counts.values()].sort((a, b) => b.items - a.items || a.value.localeCompare(b.value));
}

export function dimensionErrors(
  dimension: Partial<AttributeDimension>,
  dimensions: AttributeDimension[],
  editingId?: string,
): string[] {
  const errors: string[] = [];
  const name = (dimension.name ?? '').trim();
  if (!name) {
    errors.push('An attribute group needs a name — Brand, Size, Colour, Gauge.');
    return errors;
  }
  if (
    dimensions.some(
      (row) => row.id !== editingId && row.name.trim().toLowerCase() === name.toLowerCase(),
    )
  ) {
    errors.push(`Another attribute group is already called "${name}".`);
  }
  const values = (dimension.values ?? []).map((value) => value.trim()).filter(Boolean);
  if (!values.length) {
    errors.push('Give the group at least one value, or the item screen has nothing to offer.');
  } else if (new Set(values.map((value) => value.toLowerCase())).size !== values.length) {
    errors.push('Two values in this group are the same word spelled twice.');
  }
  return errors;
}
