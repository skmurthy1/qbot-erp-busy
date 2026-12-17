import { describe, expect, it } from 'vitest';
import type { StockItem, Voucher } from '@/types/erp';
import { serviceSuggestionsFromVouchers } from './serviceSuggestions';

function voucher(partial: Partial<Voucher>): Voucher {
  return {
    id: 'v1',
    clientId: 'cl1',
    number: 'SAL/1',
    type: 'sales',
    date: '2026-12-01',
    partyName: 'Party',
    lines: [],
    subtotal: 0,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: 0,
    createdAt: '2026-12-01T10:00:00.000Z',
    ...partial,
  } as Voucher;
}

const stockItem = { id: 'item_1', name: 'Service charge', sku: 'SERVIC', hsn: '9983', unit: 'Nos', gstRate: 18, openingQty: 0, openingRate: 0, reorderLevel: 0, godown: 'Main godown' } as StockItem;

describe('serviceSuggestionsFromVouchers', () => {
  it('offers free-text service lines as pickable services', () => {
    const rows = serviceSuggestionsFromVouchers(
      [
        voucher({
          lines: [
            { ledgerName: 'Digital Marketing Services', taxable: 1660606, gstRate: 18, rate: 1660606, quantity: 1, hsn: '9983' },
          ],
        }),
      ],
      [],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: 'Digital Marketing Services',
      hsn: '9983',
      rate: 1660606,
      gstRate: 18,
    });
  });

  it('skips lines that are stock items and names that duplicate a stock item', () => {
    const rows = serviceSuggestionsFromVouchers(
      [
        voucher({
          lines: [
            { ledgerName: 'service charge', taxable: 20000, gstRate: 18, stockItemId: 'item_1' },
            { ledgerName: 'Service Charge', taxable: 5000, gstRate: 18 },
          ],
        }),
      ],
      [stockItem],
    );
    expect(rows).toEqual([]);
  });

  it('keeps the latest use and dedupes case-insensitively', () => {
    const rows = serviceSuggestionsFromVouchers(
      [
        voucher({
          createdAt: '2026-12-01T10:00:00.000Z',
          lines: [{ ledgerName: 'Maintenance Contract', taxable: 1000, gstRate: 18, rate: 1000 }],
        }),
        voucher({
          id: 'v2',
          createdAt: '2026-12-05T10:00:00.000Z',
          lines: [
            {
              ledgerName: 'maintenance contract',
              taxable: 2500,
              gstRate: 18,
              rate: 2500,
              description: 'AMC — December quarter',
            },
          ],
        }),
      ],
      [],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: 'maintenance contract',
      rate: 2500,
      description: 'AMC — December quarter',
    });
  });

  it('ignores ledger-only vouchers such as journals and payments', () => {
    const rows = serviceSuggestionsFromVouchers(
      [
        voucher({ type: 'journal', lines: [{ ledgerName: 'Capital account', taxable: 5000, gstRate: 0 }] }),
        voucher({ type: 'payment', lines: [{ ledgerName: 'Office rent', taxable: 9000, gstRate: 0 }] }),
      ],
      [],
    );
    expect(rows).toEqual([]);
  });
});
