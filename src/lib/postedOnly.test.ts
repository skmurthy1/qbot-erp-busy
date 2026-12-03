import { describe, expect, it } from 'vitest';
import type { ErpDataset, Voucher } from '@/types/erp';
import { activeVouchers, emptyDataset } from './dataset';
import { stockSummary } from './inventory';
import { gstSummary, profitAndLoss, voucherRegister } from './reports';

const TODAY = '2026-11-25';

function sale(over: Partial<Voucher> = {}): Voucher {
  return {
    id: 'v-posted',
    clientId: 'cl-1',
    number: 'SAL/2026-27/0001',
    type: 'sales',
    date: '2026-11-10',
    partyName: 'Mehta Garments',
    lines: [{ ledgerName: 'Shirts', taxable: 1000, gstRate: 18, quantity: 2, unit: 'pcs' }],
    subtotal: 1000,
    cgst: 90,
    sgst: 90,
    igst: 0,
    total: 1180,
    createdAt: '2026-11-10T10:00:00.000Z',
    ...over,
  } as Voucher;
}

function books(vouchers: Voucher[]): ErpDataset {
  return {
    ...emptyDataset(TODAY),
    vouchers,
    stockItems: [
      {
        id: 'item-1',
        name: 'Shirts',
        unit: 'pcs',
        openingQty: 10,
        openingRate: 500,
        gstRate: 18,
      },
    ] as ErpDataset['stockItems'],
  };
}

/**
 * A draft, an approval-pending and a reversed voucher are documents, not postings.
 * They stay in the day book, but no money or stock report may count them. The
 * 03C browser flow proves a restricted operator can save such a draft; this pins
 * the accounting side so the draft cannot quietly inflate GST, P&L, registers or
 * stock.
 */
describe('only posted vouchers reach the books', () => {
  const draft = sale({ id: 'v-draft', number: 'SAL/2026-27/0002', status: 'draft', total: 5000, subtotal: 4000 });
  const approval = sale({ id: 'v-appr', number: 'SAL/2026-27/0003', status: 'approval', total: 9000, subtotal: 7000 });
  const reversed = sale({ id: 'v-unposted', number: 'SAL/2026-27/0004', status: 'unposted', total: 7000, subtotal: 6000 });
  const optional = sale({ id: 'v-optional', number: 'SAL/2026-27/0005', optional: true, total: 8000, subtotal: 6500 });
  const deleted = sale({ id: 'v-deleted', number: 'SAL/2026-27/0006', deleted: true, total: 11000, subtotal: 9000 });
  const dataset = books([sale(), draft, approval, reversed, optional, deleted]);

  it('keeps only live, settled vouchers in the book set', () => {
    expect(activeVouchers(dataset).map((voucher) => voucher.id)).toEqual(['v-posted']);
  });

  it('leaves GST and P&L on the posted value', () => {
    const gst = gstSummary(dataset, '2026-11-01', '2026-11-30');
    expect(gst.taxableSales).toBe(1000);
    expect(gst.salesCount).toBe(1);
    expect(gst.outputCgst).toBe(90);
    const pnl = profitAndLoss(dataset, '2026-11-01', '2026-11-30');
    expect(pnl.revenue).toBe(1000);
    expect(pnl.salesCount).toBe(1);
  });

  it('leaves drafts out of the sales register', () => {
    expect(voucherRegister(dataset, 'sales', '2026-11-01', '2026-11-30').map((voucher) => voucher.id)).toEqual([
      'v-posted',
    ]);
  });

  it('moves stock for the posted sale only', () => {
    const row = stockSummary(dataset).find((entry) => entry.item.id === 'item-1');
    expect(row?.outQty).toBe(2);
    expect(row?.closingQty).toBe(8);
  });
});
