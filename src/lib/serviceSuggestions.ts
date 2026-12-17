import type { StockItem, Voucher, VoucherType } from '@/types/erp';

/**
 * A service that has already been billed as a free-text ledger line. The voucher line picker
 * offers these beside stock items so "the service I used on invoice 88" is one search away
 * instead of being retyped — a service line never becomes master data on its own.
 */
export interface ServiceSuggestion {
  name: string;
  description: string;
  hsn: string;
  rate: number;
  gstRate: number;
  lastUsed: string;
}

const BILLING_TYPES = new Set<VoucherType>([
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
  'expense_report',
]);

/**
 * Collect the free-text service lines of every billing voucher, newest use winning the
 * description, HSN and rate. Names that duplicate a stock item are skipped — the item row
 * already covers those.
 */
export function serviceSuggestionsFromVouchers(
  vouchers: Voucher[],
  stockItems: StockItem[],
): ServiceSuggestion[] {
  const itemNames = new Set(stockItems.map((item) => item.name.trim().toLowerCase()));
  const byName = new Map<string, ServiceSuggestion>();
  for (const voucher of vouchers) {
    if (!BILLING_TYPES.has(voucher.type)) continue;
    const used = voucher.createdAt ?? voucher.date ?? '';
    for (const line of voucher.lines) {
      if (line.stockItemId) continue;
      const name = (line.ledgerName ?? '').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (itemNames.has(key)) continue;
      const previous = byName.get(key);
      if (previous && previous.lastUsed > used) continue;
      const qty = line.quantity && line.quantity > 0 ? line.quantity : 0;
      const fallbackRate = qty ? line.taxable / qty : line.taxable;
      const rate = line.rate ?? fallbackRate;
      byName.set(key, {
        name,
        description: (line.description ?? '').trim() || previous?.description || '',
        hsn: (line.hsn ?? '').trim() || previous?.hsn || '',
        rate: Number.isFinite(rate) ? Math.round(rate * 100) / 100 : 0,
        gstRate: line.gstRate ?? previous?.gstRate ?? 0,
        lastUsed: used,
      });
    }
  }
  return [...byName.values()].sort(
    (a, b) => b.lastUsed.localeCompare(a.lastUsed) || a.name.localeCompare(b.name),
  );
}
