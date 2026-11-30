import type { ISODate } from '@/types/admin';
import type { ErpDataset, ErpPeriod, LandedBasis, LandedCharge, LandedCost, LedgerAccount, LedgerGroup, Voucher, VoucherLine } from '@/types/erp';
import { activeVouchers } from './dataset';
import { financialYearLabel } from './date';
import { round2 } from './money';

/**
 * P-073 — the additional costs of a purchase.
 *
 * A purchase bill already carries freight, cartage and insurance when the operator keys
 * them, but as plain expense lines: the item's cost stays at the invoice rate and the
 * sale margin is read against a cost that ignores what it took to get the goods in. This
 * module is BUSY's "Track additional costs": the charges are pooled and apportioned
 * across the items on that bill, which gives a landed rate per unit beside the invoice
 * rate, and a reclassification journal that moves the pool into the purchase cost.
 *
 * The rupee books stay authoritative. `computeVoucherTotals`, the GST split and the
 * weighted-average costing in `inventory.ts` are not touched. The reclassification is
 * deliberately Dr Purchases / Cr <charge ledger> — both profit-and-loss accounts, so the
 * trial balance is unaffected and the charges reach cost of goods sold through the
 * `opening + purchases − closing` formula the P&L already uses, instead of inventing a
 * stock asset the balance sheet does not read.
 */

/** §"Indirect taxes are excluded from the cost pool" — recovered tax is not a cost. */
export const INDIRECT_TAX_KEYWORDS = ['GST', 'CGST', 'SGST', 'UTGST', 'IGST', 'CESS'] as const;

/** BUSY's default expense heads for a purchase; the screen offers these first. */
export const ADDITIONAL_COST_LEDGERS: { name: string; group: LedgerGroup; note: string }[] = [
  { name: 'Freight Inward', group: 'expense', note: 'transport to the godown' },
  { name: 'Cartage', group: 'expense', note: 'local movement' },
  { name: 'Loading & Unloading', group: 'expense', note: 'handling at either end' },
  { name: 'Insurance', group: 'expense', note: 'transit cover on the consignment' },
  { name: 'Clearing Charges', group: 'expense', note: 'CHA and port handling' },
  { name: 'Customs Duty', group: 'expense', note: 'basic duty and its surcharges' },
  { name: 'Octroi / Local Levy', group: 'expense', note: 'state entry tax where still payable' },
];

export const LANDED_BASES: { id: LandedBasis; label: string; note: string }[] = [
  { id: 'value', label: 'Item value', note: 'the default — costlier lines absorb more' },
  { id: 'quantity', label: 'Quantity', note: 'per unit, so a cheap bulk item pays its share' },
  { id: 'weight', label: 'Weight', note: 'freight follows kg — needs a weight per line' },
  { id: 'equal', label: 'Equal split', note: 'the same amount on every item on the bill' },
];

const money = (value: number): number => round2(value);

/**
 * GST and cess lines are excluded from the cost pool by default. A bill whose tax
 * genuinely cannot be recovered (a composition dealer, an exempt line) is the operator's
 * call, so the exclusion can be switched off — but never by accident.
 */
export function isChargeableLine(line: Pick<VoucherLine, 'ledgerName'>, includeTax = false): boolean {
  if (includeTax) return true;
  const name = line.ledgerName.toUpperCase();
  return !INDIRECT_TAX_KEYWORDS.some((keyword) => name.includes(keyword));
}

/** The charge heads the company has created, catalogue order first, then look-alikes. */
export function chargeLedgers(dataset: ErpDataset): string[] {
  const present = new Set(dataset.accounts.map((account) => account.name.trim().toLowerCase()));
  const known = ADDITIONAL_COST_LEDGERS.filter((entry) => present.has(entry.name.toLowerCase())).map((entry) => entry.name);
  const extra = dataset.accounts
    .filter((account) => account.group === 'expense')
    .filter((account) => /freight|cartage|carriage|insurance|clearing|customs|loading|octroi|handling|logistic/i.test(account.name))
    .map((account) => account.name);
  return Array.from(new Set([...known, ...extra]));
}

/** Standard charge heads the company does not have yet, for the one-click add. */
export function missingChargeLedgers(dataset: ErpDataset): { name: string; group: LedgerGroup }[] {
  const present = new Set(dataset.accounts.map((account) => account.name.trim().toLowerCase()));
  return ADDITIONAL_COST_LEDGERS.filter((entry) => !present.has(entry.name.toLowerCase())).map(({ name, group }) => ({ name, group }));
}

/** A fresh chart still needs the charge heads before a record can credit them out. */
export function chargeLedgerAccounts(existing: LedgerAccount[] = []): LedgerAccount[] {
  const present = new Set(existing.map((account) => account.name.trim().toLowerCase()));
  return ADDITIONAL_COST_LEDGERS.filter((entry) => !present.has(entry.name.toLowerCase())).map((entry, index) => ({
    id: `acc-additional-${entry.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${index}`,
    name: entry.name,
    group: entry.group,
    openingBalance: 0,
    openingType: 'dr' as const,
    isSystem: false,
  }));
}

/** One item line of a purchase bill, valued the way the books value it. */
export interface LandedItem {
  itemId: string;
  itemName: string;
  sku: string;
  unit: string;
  qty: number;
  /** The invoice value of this line, rupees, excluding tax. */
  value: number;
  lineIndex: number;
}

function itemIdFor(dataset: ErpDataset, line: VoucherLine): string | null {
  if (line.stockItemId) return line.stockItemId;
  const wanted = line.ledgerName.trim().toLowerCase();
  return dataset.stockItems.find((item) => item.name.trim().toLowerCase() === wanted)?.id ?? null;
}

function lineQty(line: Pick<VoucherLine, 'quantity' | 'rate' | 'taxable'>): number {
  if (line.quantity && line.quantity > 0) return line.quantity;
  if (line.rate && line.rate > 0) return round2(line.taxable / line.rate);
  return 0;
}

/**
 * The stock items a bill brought in. A line that names no item — freight, a service, a
 * round-off — is not a cost object, so it is left out and offered as a charge instead.
 */
export function billItems(dataset: ErpDataset, voucher: Voucher): LandedItem[] {
  const rows: LandedItem[] = [];
  voucher.lines.forEach((line, lineIndex) => {
    const itemId = itemIdFor(dataset, line);
    if (!itemId) return;
    const item = dataset.stockItems.find((candidate) => candidate.id === itemId);
    if (!item) return;
    rows.push({
      itemId,
      itemName: item.name,
      sku: item.sku,
      unit: line.unit ?? item.unit,
      qty: lineQty(line),
      value: money(Math.abs(line.taxable)),
      lineIndex,
    });
  });
  return rows;
}

/**
 * The charge-type expense lines already keyed on the bill, so an operator who has typed
 * the freight can allocate it without typing it twice. Item lines and indirect-tax lines
 * are never returned.
 */
export function billCharges(dataset: ErpDataset, voucher: Voucher): LandedCharge[] {
  const charges: LandedCharge[] = [];
  voucher.lines.forEach((line, lineIndex) => {
    if (itemIdFor(dataset, line)) return;
    if (!isChargeableLine(line)) return;
    const amount = money(Math.abs(line.taxable));
    if (amount <= 0) return;
    charges.push({
      id: `lc-${voucher.id}-${lineIndex}`,
      ledgerName: line.ledgerName,
      description: line.narration || line.ledgerName,
      amount,
      fromVoucherLine: lineIndex,
    });
  });
  return charges;
}

/**
 * The number each line is weighed against. `weight` falls back to quantity where no
 * weight was entered, because a half-filled weight column should dilute that line rather
 * than drop it out of the pool without saying so.
 */
export function allocationWeights(items: LandedItem[], basis: LandedBasis, weights?: Record<string, number>): number[] {
  return items.map((item) => {
    if (basis === 'equal') return 1;
    if (basis === 'quantity') return item.qty > 0 ? item.qty : 0;
    if (basis === 'weight') {
      const typed = weights?.[item.itemId];
      if (typeof typed === 'number' && typed > 0) return typed;
      return item.qty > 0 ? item.qty : 0;
    }
    return item.value > 0 ? item.value : 0;
  });
}

export interface LandedAllocationRow {
  itemId: string;
  itemName: string;
  sku: string;
  unit: string;
  qty: number;
  value: number;
  weight: number;
  /** This line's share of the pool, 0 to 1. */
  share: number;
  allocated: number;
  landedValue: number;
  invoiceRate: number;
  /** Rupees per unit after the charges — the figure a margin should be read against. */
  landedRate: number;
  /** Set when the paisa residual was carried here so the allocation foots exactly. */
  carriedResidual: boolean;
}

/**
 * Split `total` across the items in proportion to their weights, then carry the rounding
 * residual on the heaviest line. Two things make a landed-cost report trustworthy: it
 * must add back to the pool to the paisa, and a line with no weight takes no share.
 */
export function allocate(
  total: number,
  items: LandedItem[],
  basis: LandedBasis,
  weights?: Record<string, number>,
): LandedAllocationRow[] {
  const pool = money(Math.abs(total));
  const lineWeights = allocationWeights(items, basis, weights);
  const weightSum = lineWeights.reduce((sum, value) => sum + value, 0);

  const rows: LandedAllocationRow[] = items.map((item, index) => {
    const share = weightSum > 0 ? lineWeights[index] / weightSum : 0;
    const allocated = money(pool * share);
    return {
      itemId: item.itemId,
      itemName: item.itemName,
      sku: item.sku,
      unit: item.unit,
      qty: item.qty,
      value: item.value,
      weight: lineWeights[index],
      share,
      allocated,
      landedValue: money(item.value + allocated),
      invoiceRate: item.qty > 0 ? round2(item.value / item.qty) : 0,
      landedRate: item.qty > 0 ? round2((item.value + allocated) / item.qty) : 0,
      carriedResidual: false,
    };
  });

  if (rows.length === 0) return rows;
  const residual = money(pool - money(rows.reduce((sum, row) => sum + row.allocated, 0)));
  if (residual !== 0) {
    let target = 0;
    rows.forEach((row, index) => {
      if (row.weight > rows[target].weight) target = index;
    });
    const row = rows[target];
    row.allocated = money(row.allocated + residual);
    row.landedValue = money(row.value + row.allocated);
    row.landedRate = row.qty > 0 ? round2(row.landedValue / row.qty) : 0;
    row.carriedResidual = true;
  }
  return rows;
}

/** The bill a record points at — deleted ones included, so history still reads back. */
export function landedVoucher(dataset: ErpDataset, record: LandedCost): Voucher | null {
  return dataset.vouchers.find((voucher) => voucher.id === record.purchaseVoucherId) ?? null;
}

/** Items on the bill today, so a corrected invoice moves the allocation with it. */
export function landedRows(dataset: ErpDataset, record: LandedCost): LandedAllocationRow[] {
  const voucher = landedVoucher(dataset, record);
  if (!voucher) return [];
  return allocate(record.total, billItems(dataset, voucher), record.basis, record.weights);
}

/** The debit side of a reclassification: the purchase cost account the P&L reads. */
export function purchaseLedgerName(dataset: ErpDataset): string {
  return dataset.accounts.find((account) => account.group === 'purchase' && account.name.trim().toLowerCase() === 'purchases')?.name
    ?? dataset.accounts.find((account) => account.group === 'purchase')?.name
    ?? 'Purchases';
}

export interface LandedReportRow {
  record: LandedCost;
  voucherNumber: string;
  voucherDate: ISODate;
  partyName: string;
  billValue: number;
  items: number;
  total: number;
  /** The pool as a percentage of the bill, the figure that explains a margin gap. */
  loadingPercent: number;
  /** Largest per-unit uplift on the bill. */
  topUplift: number;
  rows: LandedAllocationRow[];
}

/** Every saved allocation inside the window, newest first, with its live allocation. */
export function landedCostReport(dataset: ErpDataset, period: ErpPeriod): LandedReportRow[] {
  return dataset.landedCosts
    .filter((record) => record.date >= period.from && record.date <= period.to)
    .sort((a, b) => (a.date === b.date ? b.number.localeCompare(a.number) : a.date < b.date ? 1 : -1))
    .map((record) => {
      const voucher = landedVoucher(dataset, record);
      const rows = landedRows(dataset, record);
      const billValue = money(Math.abs(voucher?.subtotal ?? voucher?.total ?? 0));
      return {
        record,
        voucherNumber: voucher?.number ?? 'bill removed',
        voucherDate: (voucher?.date ?? record.date) as ISODate,
        partyName: voucher?.partyName ?? 'unknown party',
        billValue,
        items: rows.length,
        total: record.total,
        loadingPercent: billValue > 0 ? round2((record.total / billValue) * 100) : 0,
        topUplift: money(Math.max(0, ...rows.map((row) => round2(row.landedRate - row.invoiceRate)))),
        rows,
      };
    });
}

export interface LandedStockImpactRow {
  itemId: string;
  itemName: string;
  sku: string;
  unit: string;
  closingQty: number;
  closingValue: number;
  landedAddition: number;
  /** Charges that rode out with stock already sold, so they belong in cost, not stock. */
  onSoldStock: number;
  adjustedValue: number;
  avgRate: number;
  landedRate: number;
  records: number;
}

/**
 * What the allocations do to the stock table. A charge is only a cost of the goods still
 * on the shelf, so an item that has partly sold shows the amount that went out with the
 * sale instead of pretending the closing value grew by the whole pool.
 */
export function landedStockImpact(dataset: ErpDataset, opts: { asOf?: ISODate } = {}): LandedStockImpactRow[] {
  const additions = new Map<string, number>();
  const counts = new Map<string, number>();

  for (const record of dataset.landedCosts) {
    if (opts.asOf && record.date > opts.asOf) continue;
    for (const row of landedRows(dataset, record)) {
      additions.set(row.itemId, money((additions.get(row.itemId) ?? 0) + row.allocated));
      counts.set(row.itemId, (counts.get(row.itemId) ?? 0) + 1);
    }
  }
  if (additions.size === 0) return [];

  const rows: LandedStockImpactRow[] = [];
  for (const item of dataset.stockItems) {
    const landedAddition = additions.get(item.id);
    if (!landedAddition || landedAddition <= 0) continue;
    const movement = stockPosition(dataset, item);
    const onHandShare = movement.inQty > 0 ? Math.min(1, Math.max(0, movement.closingQty / movement.inQty)) : 0;
    const stillInStock = money(landedAddition * onHandShare);
    const adjustedValue = money(movement.closingValue + stillInStock);
    rows.push({
      itemId: item.id,
      itemName: item.name,
      sku: item.sku,
      unit: item.unit,
      closingQty: movement.closingQty,
      closingValue: movement.closingValue,
      landedAddition,
      onSoldStock: money(landedAddition - stillInStock),
      adjustedValue,
      avgRate: movement.closingQty > 0 ? round2(movement.closingValue / movement.closingQty) : 0,
      landedRate: movement.closingQty > 0 ? round2(adjustedValue / movement.closingQty) : 0,
      records: counts.get(item.id) ?? 0,
    });
  }
  return rows.sort((a, b) => b.landedAddition - a.landedAddition || a.itemName.localeCompare(b.itemName));
}

/**
 * Weighted-average position for one item, read the way `inventory.ts` reads it but
 * without importing that module — landed cost is a view over the same vouchers, and a
 * cycle between the two would make either impossible to test alone.
 */
function stockPosition(
  dataset: ErpDataset,
  item: { id: string; name: string; sku: string; unit: string; openingQty: number; openingRate: number },
): { closingQty: number; closingValue: number; inQty: number } {
  const lower = item.name.trim().toLowerCase();
  let inQty = item.openingQty;
  let inValue = item.openingQty * item.openingRate;
  let outQty = 0;

  for (const voucher of activeVouchers(dataset)) {
    const incoming = voucher.type === 'purchase' || voucher.type === 'credit_note';
    const outgoing = voucher.type === 'sales' || voucher.type === 'debit_note';
    if (!incoming && !outgoing) continue;
    for (const line of voucher.lines) {
      if (line.stockItemId !== item.id && line.ledgerName.trim().toLowerCase() !== lower) continue;
      const qty = lineQty(line);
      if (incoming) {
        inQty += qty;
        inValue += Math.abs(line.taxable);
      } else {
        outQty += qty;
      }
    }
  }

  const closingQty = round2(inQty - outQty);
  const avg = inQty > 0 ? inValue / inQty : 0;
  return { closingQty, closingValue: money(closingQty * avg), inQty: round2(inQty) };
}

/**
 * One balanced reclassification per charge: the purchase cost account takes the amount,
 * the expense head that carried it gives it back. `voucherToLedgerEntries` pairs a
 * journal's first line as the debit and its second as the credit, so a record with three
 * charges raises three journals rather than one voucher with six lines.
 */
export interface LandedJournalPair {
  date: ISODate;
  debit: string;
  credit: string;
  amount: number;
  narration: string;
  chargeId: string;
}

export function landedJournal(dataset: ErpDataset, record: LandedCost, asOf?: ISODate): LandedJournalPair[] {
  if (record.status === 'posted' || record.total <= 0) return [];
  const voucher = landedVoucher(dataset, record);
  const purchases = purchaseLedgerName(dataset);
  const label = voucher?.number ?? record.number;
  return record.charges
    .filter((charge) => money(charge.amount) > 0)
    .map((charge) => ({
      date: (asOf ?? record.date) as ISODate,
      debit: purchases,
      credit: charge.ledgerName,
      amount: money(charge.amount),
      narration: `Land ${charge.description || charge.ledgerName} on ${label}`,
      chargeId: charge.id,
    }));
}

/** Charges still waiting to be moved into cost, one per expense head. */
export function pendingLandedJournals(dataset: ErpDataset, asOf?: ISODate): LandedJournalPair[] {
  return dataset.landedCosts
    .filter((record) => record.status !== 'posted')
    .filter((record) => !asOf || record.date <= asOf)
    .flatMap((record) => landedJournal(dataset, record, asOf ?? record.date));
}

export interface LandedValidation {
  ok: boolean;
  error?: 'no_bill' | 'no_items' | 'no_charges' | 'bad_amount' | 'bad_basis' | 'not_a_purchase';
  message?: string;
}

/**
 * A record is only worth saving when there is something to spread and something to spread
 * it over. A return has no landed cost to carry, so a negative bill is refused rather than
 * allocating a negative pool across the items.
 */
export function validateLandedCost(input: {
  voucher?: Voucher | null;
  items: LandedItem[];
  charges: { amount: unknown }[];
  basis: string;
}): LandedValidation {
  if (!input.voucher) return { ok: false, error: 'no_bill', message: 'Choose the purchase bill these charges belong to.' };
  if (Number(input.voucher.total) <= 0) {
    return { ok: false, error: 'not_a_purchase', message: 'This bill is a return, so it carries no landed cost.' };
  }
  if (input.items.length === 0) return { ok: false, error: 'no_items', message: 'The bill has no stock items to carry the charges.' };
  if (input.charges.length === 0) return { ok: false, error: 'no_charges', message: 'Add at least one additional cost.' };
  if (input.charges.some((charge) => !Number.isFinite(Number(charge.amount)) || Number(charge.amount) <= 0)) {
    return { ok: false, error: 'bad_amount', message: 'Every charge needs a positive rupee amount.' };
  }
  if (!LANDED_BASES.some((basis) => basis.id === input.basis)) return { ok: false, error: 'bad_basis', message: 'Pick how the charges are split.' };
  return { ok: true };
}

/** LDC-2026-27/0001 style numbering, per company, from the highest number saved. */
export function nextLandedNumber(dataset: ErpDataset, date: ISODate): string {
  const prefix = `LDC-${financialYearLabel(date)}`;
  const used = dataset.landedCosts
    .filter((record) => record.number.startsWith(`${prefix}/`))
    .map((record) => Number(record.number.split('/')[1]))
    .filter((value) => Number.isFinite(value));
  const next = (used.length > 0 ? Math.max(...used) : 0) + 1;
  return `${prefix}/${String(next).padStart(4, '0')}`;
}

export interface LandedCostDraft {
  id: string;
  clientId: string;
  number: string;
  date: ISODate;
  purchaseVoucherId: string;
  basis: LandedBasis;
  /**
   * Amounts arrive as text straight from the charge rows, and older stored payloads kept them
   * that way, so the draft accepts either and `buildLandedCost` is the single place that turns
   * them into money. Everything downstream of a saved record sees numbers.
   */
  charges: Array<Omit<LandedCharge, 'amount'> & { amount: number | string }>;
  weights?: Record<string, number | string>;
  note?: string;
}

/** Build a saveable record, with `total` kept tied to the charge list. */
export function buildLandedCost(draft: LandedCostDraft, now: string): LandedCost {
  const charges = draft.charges.map((charge) => ({ ...charge, amount: money(Number(charge.amount) || 0) }));
  const weights = Object.fromEntries(
    Object.entries(draft.weights ?? {})
      .map(([key, value]) => [key, Number(value)] as const)
      .filter(([, value]) => Number.isFinite(value) && value > 0),
  );
  return {
    id: draft.id,
    clientId: draft.clientId,
    number: draft.number,
    date: draft.date,
    purchaseVoucherId: draft.purchaseVoucherId,
    basis: draft.basis,
    charges,
    total: money(charges.reduce((sum, charge) => sum + charge.amount, 0)),
    weights: Object.keys(weights).length > 0 ? weights : undefined,
    note: draft.note,
    status: 'recorded',
    journalVoucherIds: [],
    createdAt: now as LandedCost['createdAt'],
  };
}

const CSV_COLUMNS = {
  allocation: ['allocation', 'date', 'bill', 'party', 'basis', 'item', 'sku', 'qty', 'invoice_value', 'allocated', 'landed_value', 'invoice_rate', 'landed_rate'],
  impact: ['item', 'unit', 'closing_qty', 'closing_value', 'landed_addition', 'charged_to_sold_stock', 'adjusted_value', 'avg_rate', 'landed_rate', 'allocations'],
  charges: ['allocation', 'date', 'bill', 'charge_ledger', 'description', 'amount', 'status'],
} as const;

export function landedToCsv(scope: keyof typeof CSV_COLUMNS, dataset: ErpDataset, period: ErpPeriod): string {
  const escape = (value: string | number) => {
    const text = String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [CSV_COLUMNS[scope].join(',')];
  const report = landedCostReport(dataset, period);

  if (scope === 'allocation') {
    for (const row of report) {
      for (const item of row.rows) {
        lines.push(
          [
            row.record.number, row.record.date, row.voucherNumber, row.partyName, row.record.basis, item.itemName,
            item.sku, item.qty, item.value, item.allocated, item.landedValue, item.invoiceRate, item.landedRate,
          ]
            .map(escape)
            .join(','),
        );
      }
    }
  } else if (scope === 'charges') {
    for (const row of report) {
      for (const charge of row.record.charges) {
        lines.push(
          [row.record.number, row.record.date, row.voucherNumber, charge.ledgerName, charge.description, charge.amount, row.record.status]
            .map(escape)
            .join(','),
        );
      }
    }
  } else {
    for (const row of landedStockImpact(dataset, { asOf: period.to })) {
      lines.push(
        [row.itemName, row.unit, row.closingQty, row.closingValue, row.landedAddition, row.onSoldStock, row.adjustedValue, row.avgRate, row.landedRate, row.records]
          .map(escape)
          .join(','),
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Headline figures for the screen header. */
export function landedOverview(dataset: ErpDataset, period: ErpPeriod) {
  const report = landedCostReport(dataset, period);
  const impact = landedStockImpact(dataset, { asOf: period.to });
  return {
    records: report.length,
    pool: money(report.reduce((sum, row) => sum + row.total, 0)),
    bills: new Set(report.map((row) => row.record.purchaseVoucherId)).size,
    allocations: impact.reduce((sum, row) => sum + row.records, 0),
    carriedInStock: money(impact.reduce((sum, row) => sum + (row.adjustedValue - row.closingValue), 0)),
    chargedToSales: money(impact.reduce((sum, row) => sum + row.onSoldStock, 0)),
    posted: report.filter((row) => row.record.status === 'posted').length,
    awaiting: report.filter((row) => row.record.status !== 'posted').length,
  };
}
