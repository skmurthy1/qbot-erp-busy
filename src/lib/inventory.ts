import type { ErpDataset, StockItem, Voucher } from '@/types/erp';
import { activeVouchers } from './dataset';
import { round2 } from './money';

export interface StockMovement {
  id: string;
  date: string;
  voucherNumber: string;
  type: Voucher['type'];
  partyName: string;
  direction: 'in' | 'out';
  qty: number;
  rate: number;
  value: number;
  godown: string;
  batchNumber?: string;
  serialNumbers?: string[];
}

export interface StockSummaryRow {
  item: StockItem;
  openingQty: number;
  openingValue: number;
  inQty: number;
  outQty: number;
  closingQty: number;
  closingValue: number;
  avgRate: number;
  lowStock: boolean;
  movements: StockMovement[];
}

export interface GodownRow {
  godown: string;
  openingQty: number;
  inQty: number;
  outQty: number;
  closingQty: number;
  closingValue: number;
  items: number;
}

export interface BatchRow {
  itemId: string;
  itemName: string;
  batchNumber: string;
  expDate?: string;
  inQty: number;
  outQty: number;
  closingQty: number;
}

export interface SerialRow {
  serial: string;
  itemId: string;
  itemName: string;
  status: 'in-stock' | 'sold';
  voucherNumber: string;
  date: string;
  direction: 'in' | 'out';
}

const INCOMING: Voucher['type'][] = ['purchase', 'credit_note'];
const OUTGOING: Voucher['type'][] = ['sales', 'debit_note'];
function lineQty(line: { quantity?: number; taxable: number; rate?: number }): number {
  if (typeof line.quantity === 'number' && line.quantity > 0) return line.quantity;
  if (line.rate && line.rate > 0) return round2(line.taxable / line.rate);
  return 0;
}

function isInternalStockVoucher(type: Voucher['type']): boolean {
  return type === 'stock_journal' || type === 'physical_stock';
}

export function stockSummary(dataset: ErpDataset, asOf?: string): StockSummaryRow[] {
  const rows = new Map<string, StockSummaryRow>();
  const byName = new Map<string, string>();

  for (const item of dataset.stockItems) {
    const openingValue = round2(item.openingQty * item.openingRate);
    rows.set(item.id, {
      item,
      openingQty: item.openingQty,
      openingValue,
      inQty: 0,
      outQty: 0,
      closingQty: item.openingQty,
      closingValue: openingValue,
      avgRate: item.openingRate,
      lowStock: false,
      movements: [],
    });
    byName.set(item.name.trim().toLowerCase(), item.id);
  }

  const vouchers = activeVouchers(dataset)
    .filter((voucher) => {
      if (isInternalStockVoucher(voucher.type)) return !asOf || voucher.date <= asOf;
      if (!INCOMING.includes(voucher.type) && !OUTGOING.includes(voucher.type)) return false;
      return !asOf || voucher.date <= asOf;
    })
    .slice()
    .sort(
      (left, right) =>
        left.date.localeCompare(right.date) || left.createdAt.localeCompare(right.createdAt),
    );

  for (const voucher of vouchers) {
    const internal = isInternalStockVoucher(voucher.type);
    const movements: {
      line: (typeof voucher)['lines'][number];
      index: number;
      direction: 'in' | 'out';
      idSuffix: string;
    }[] = internal
      ? [
          ...(voucher.consumption ?? []).map((line, index) => ({
            line,
            index,
            direction: 'out' as const,
            idSuffix: `c${index}`,
          })),
          ...voucher.lines.map((line, index) => ({
            line,
            index,
            direction: 'in' as const,
            idSuffix: `p${index}`,
          })),
        ]
      : voucher.lines.map((line, index) => ({
          line,
          index,
          direction: INCOMING.includes(voucher.type) ? ('in' as const) : ('out' as const),
          idSuffix: String(index),
        }));

    for (const { line, direction, idSuffix } of movements) {
      const itemId =
        line.stockItemId ?? byName.get(line.ledgerName.trim().toLowerCase()) ?? null;
      if (!itemId) continue;
      const row = rows.get(itemId);
      if (!row) continue;
      const qty = lineQty(line);
      if (qty <= 0) continue;
      const rate = line.rate && line.rate > 0 ? line.rate : qty > 0 ? line.taxable / qty : 0;

      if (direction === 'in') {
        row.inQty = round2(row.inQty + qty);
        row.closingQty = round2(row.closingQty + qty);
        row.closingValue = round2(row.closingValue + qty * rate);
      } else {
        const costRate = row.closingQty > 0 ? row.closingValue / row.closingQty : rate;
        row.outQty = round2(row.outQty + qty);
        row.closingQty = round2(row.closingQty - qty);
        row.closingValue = round2(Math.max(0, row.closingValue - qty * costRate));
      }
      row.avgRate =
        row.closingQty > 0 ? round2(row.closingValue / row.closingQty) : row.item.openingRate;

      row.movements.push({
        id: `${voucher.id}-${idSuffix}`,
        date: voucher.date,
        voucherNumber: voucher.number,
        type: voucher.type,
        partyName: voucher.partyName,
        direction,
        qty,
        rate: round2(rate),
        value: round2(qty * rate),
        godown: line.godown ?? row.item.godown,
        batchNumber: line.batchNumber,
        serialNumbers: line.serialNumbers,
      });
    }
  }

  for (const row of rows.values()) {
    row.lowStock = row.closingQty <= row.item.reorderLevel;
  }

  return Array.from(rows.values()).sort((left, right) =>
    left.item.name.localeCompare(right.item.name),
  );
}

export function godownSummary(dataset: ErpDataset, asOf?: string): GodownRow[] {
  const rows = new Map<string, GodownRow>();
  const qtyByGodown = new Map<string, number>();
  const ensure = (godown: string): GodownRow => {
    const key = godown || 'Main godown';
    if (!rows.has(key)) {
      rows.set(key, {
        godown: key,
        openingQty: 0,
        inQty: 0,
        outQty: 0,
        closingQty: 0,
        closingValue: 0,
        items: 0,
      });
    }
    return rows.get(key) as GodownRow;
  };

  const summary = stockSummary(dataset, asOf);
  for (const row of summary) {
    const godown = ensure(row.item.godown);
    godown.openingQty = round2(godown.openingQty + row.openingQty);
    if (row.openingQty !== 0 || row.closingQty !== 0) godown.items += 1;
    const openingKey = `${row.item.id}::${godown.godown}`;
    qtyByGodown.set(openingKey, row.openingQty);
    for (const movement of row.movements) {
      const target = ensure(movement.godown);
      const delta = movement.direction === 'in' ? movement.qty : -movement.qty;
      if (movement.direction === 'in') {
        target.inQty = round2(target.inQty + movement.qty);
      } else {
        target.outQty = round2(target.outQty + movement.qty);
      }
      const key = `${row.item.id}::${target.godown}`;
      qtyByGodown.set(key, round2((qtyByGodown.get(key) ?? 0) + delta));
    }
  }

  for (const godown of dataset.godowns) {
    ensure(godown.name);
  }

  for (const godownRow of rows.values()) {
    godownRow.closingQty = round2(godownRow.openingQty + godownRow.inQty - godownRow.outQty);
    godownRow.closingValue = round2(
      summary.reduce(
        (sum, row) =>
          sum + (qtyByGodown.get(`${row.item.id}::${godownRow.godown}`) ?? 0) * row.avgRate,
        0,
      ),
    );
  }

  return Array.from(rows.values()).sort((left, right) => left.godown.localeCompare(right.godown));
}

export function batchSummary(dataset: ErpDataset, asOf?: string): BatchRow[] {
  const rows = new Map<string, BatchRow>();
  const itemNameById = new Map(dataset.stockItems.map((item) => [item.id, item.name]));

  const vouchers = activeVouchers(dataset)
    .filter(
      (voucher) =>
        (isInternalStockVoucher(voucher.type) ||
          INCOMING.includes(voucher.type) ||
          OUTGOING.includes(voucher.type)) &&
        (!asOf || voucher.date <= asOf),
    )
    .slice()
    .sort(
      (left, right) =>
        left.date.localeCompare(right.date) || left.createdAt.localeCompare(right.createdAt),
    );

  for (const voucher of vouchers) {
    const internal = isInternalStockVoucher(voucher.type);
    const pairs: { line: (typeof voucher)['lines'][number]; direction: 'in' | 'out' }[] = internal
      ? [
          ...(voucher.consumption ?? []).map((line) => ({ line, direction: 'out' as const })),
          ...voucher.lines.map((line) => ({ line, direction: 'in' as const })),
        ]
      : voucher.lines.map((line) => ({
          line,
          direction: (INCOMING.includes(voucher.type) ? 'in' : 'out') as 'in' | 'out',
        }));

    for (const { line, direction } of pairs) {
      const itemId = line.stockItemId ?? null;
      if (!itemId || !line.batchNumber?.trim()) continue;
      const qty = lineQty(line);
      if (qty <= 0) continue;
      const key = `${itemId}::${line.batchNumber.trim().toLowerCase()}`;
      if (!rows.has(key)) {
        rows.set(key, {
          itemId,
          itemName: itemNameById.get(itemId) ?? line.ledgerName,
          batchNumber: line.batchNumber.trim(),
          expDate: line.expDate,
          inQty: 0,
          outQty: 0,
          closingQty: 0,
        });
      }
      const row = rows.get(key) as BatchRow;
      if (direction === 'in') {
        row.inQty = round2(row.inQty + qty);
        row.closingQty = round2(row.closingQty + qty);
      } else {
        row.outQty = round2(row.outQty + qty);
        row.closingQty = round2(row.closingQty - qty);
      }
    }
  }

  return Array.from(rows.values())
    .filter((row) => row.inQty > 0 || row.outQty > 0)
    .sort(
      (left, right) =>
        left.itemName.localeCompare(right.itemName) ||
        left.batchNumber.localeCompare(right.batchNumber),
    );
}

export function serialRegister(dataset: ErpDataset): SerialRow[] {
  const serials = new Map<string, SerialRow>();
  const itemNameById = new Map(dataset.stockItems.map((item) => [item.id, item.name]));

  const vouchers = activeVouchers(dataset)
    .filter(
      (voucher) =>
        isInternalStockVoucher(voucher.type) ||
        INCOMING.includes(voucher.type) ||
        OUTGOING.includes(voucher.type) ||
        voucher.type === 'delivery_challan',
    )
    .slice()
    .sort(
      (left, right) =>
        left.date.localeCompare(right.date) || left.createdAt.localeCompare(right.createdAt),
    );

  for (const voucher of vouchers) {
    const internal = isInternalStockVoucher(voucher.type);
    const groups: { serials: string[]; direction: 'in' | 'out'; itemId: string | null }[] = internal
      ? [
          ...(voucher.consumption ?? []).map((line) => ({
            serials: line.serialNumbers ?? [],
            direction: 'out' as const,
            itemId: line.stockItemId ?? null,
          })),
          ...voucher.lines.map((line) => ({
            serials: line.serialNumbers ?? [],
            direction: 'in' as const,
            itemId: line.stockItemId ?? null,
          })),
        ]
      : voucher.lines.map((line) => ({
          serials: line.serialNumbers ?? [],
          direction: (INCOMING.includes(voucher.type) ? 'in' : 'out') as 'in' | 'out',
          itemId: line.stockItemId ?? null,
        }));

    for (const group of groups) {
      if (!group.itemId) continue;
      for (const serial of group.serials) {
        const key = serial.trim().toUpperCase();
        if (!key) continue;
        const row: SerialRow = {
          serial: serial.trim(),
          itemId: group.itemId,
          itemName: itemNameById.get(group.itemId) ?? '',
          status: group.direction === 'out' ? 'sold' : 'in-stock',
          voucherNumber: voucher.number,
          date: voucher.date,
          direction: group.direction,
        };
        if (group.direction === 'out') {
          serials.set(key, { ...row, status: 'sold' });
        } else {
          serials.set(key, { ...row, status: 'in-stock' });
        }
      }
    }
  }

  return Array.from(serials.values()).sort((left, right) => left.serial.localeCompare(right.serial));
}

export function closingStockValue(dataset: ErpDataset, asOf?: string): number {
  return round2(
    stockSummary(dataset, asOf).reduce((sum, row) => sum + row.closingValue, 0),
  );
}

export function openingStockValue(dataset: ErpDataset): number {
  return round2(
    dataset.stockItems.reduce((sum, item) => sum + item.openingQty * item.openingRate, 0),
  );
}

export function lowStockCount(dataset: ErpDataset): number {
  return stockSummary(dataset).filter((row) => row.lowStock).length;
}
