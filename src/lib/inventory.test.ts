import { describe, expect, it } from 'vitest';
import type { ErpDataset, StockItem, Voucher } from '@/types/erp';
import { closingStockValue, lowStockCount, openingStockValue, stockSummary } from './inventory';
import { defaultConfig, defaultFeatures, defaultPeriodLock } from '@/lib/dataset';
import { defaultCurrencies } from '@/lib/fx';

function item(patch: Partial<StockItem>): StockItem {
  return {
    id: 'stk-1',
    name: 'Cotton shirts',
    sku: 'CS-001',
    hsn: '6205',
    unit: 'pcs',
    gstRate: 5,
    openingQty: 20,
    openingRate: 300,
    reorderLevel: 5,
    godown: 'Main godown',
    ...patch,
  };
}

function voucher(patch: Partial<Voucher>): Voucher {
  return {
    id: 'v-1',
    clientId: 'cl-1',
    number: 'SAL/2026-27/0001',
    type: 'sales',
    date: '2026-11-05',
    partyName: 'Mehta Garments',
    lines: [],
    subtotal: 0,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: 0,
    createdAt: '2026-11-05T10:00:00.000Z',
    ...patch,
  };
}

function dataset(vouchers: Voucher[], items: StockItem[]): ErpDataset {
  return {
    units: [],
    attributes: [],
    vouchers,
    ledgers: [],
    accounts: [],
    stockItems: items,
    godowns: [],
    employees: [],
    salaryRuns: [],
    attendance: [],
    orders: [],
    requisitions: [],
    audit: [],
    period: { from: '2026-04-01', to: '2027-03-31', label: 'FY 2026-27' },
    gstr2b: [],
    gstFilings: [],
    brs: { lines: [], matches: [] },
    costCentres: [],
    budgets: [],
    fixedAssets: [],
    tdsChallans: [],
    interestSchemes: [],
    features: defaultFeatures(),
    config: defaultConfig(),
    periodLock: defaultPeriodLock(),
    operators: [],
    currencies: defaultCurrencies(),
    fxRates: [],
    landedCosts: [],
    defaults: [],
    ewaySets: [],
    printTemplates: [],
  };
}

describe('stock summary', () => {
  const shirts = item({});
  const rolls = item({ id: 'stk-2', name: 'Fabric rolls', sku: 'FR-003', openingQty: 40, openingRate: 640 });

  it('starts from opening quantities and values', () => {
    const rows = stockSummary(dataset([], [shirts]));
    expect(rows[0].openingQty).toBe(20);
    expect(rows[0].openingValue).toBe(6000);
    expect(rows[0].closingQty).toBe(20);
    expect(rows[0].avgRate).toBe(300);
    expect(openingStockValue(dataset([], [shirts, rolls]))).toBe(6000 + 25600);
  });

  it('moves stock in on purchases and out on sales at weighted-average cost', () => {
    const vouchers = [
      voucher({
        id: 'v-buy',
        number: 'PUR/2026-27/0001',
        type: 'purchase',
        date: '2026-11-02',
        lines: [{ ledgerName: 'Cotton shirts', taxable: 5200, gstRate: 5, stockItemId: 'stk-1', quantity: 16, rate: 325, unit: 'pcs' }],
      }),
      voucher({
        id: 'v-sell',
        number: 'SAL/2026-27/0001',
        date: '2026-11-06',
        lines: [{ ledgerName: 'Cotton shirts', taxable: 6750, gstRate: 5, stockItemId: 'stk-1', quantity: 15, rate: 450, unit: 'pcs' }],
      }),
    ];
    const rows = stockSummary(dataset(vouchers, [shirts]));
    const row = rows[0];
    expect(row.inQty).toBe(16);
    expect(row.outQty).toBe(15);
    expect(row.closingQty).toBe(21);
    // 20 @ 300 + 16 @ 325 = 11200 across 36 → 311.11 avg; out at that cost = 4666.67
    expect(row.closingValue).toBe(6533.33);
    expect(row.avgRate).toBe(311.11);
    expect(row.movements.map((move) => move.direction)).toEqual(['in', 'out']);
    expect(closingStockValue(dataset(vouchers, [shirts]))).toBe(6533.33);
  });

  it('posts stock journal consumption out and production in', () => {
    const journal = voucher({
      id: 'v-stj',
      number: 'STJ/2026-27/0001',
      type: 'stock_journal',
      date: '2026-11-10',
      partyName: 'Internal',
      lines: [{ ledgerName: 'Cotton shirts', taxable: 3000, gstRate: 0, stockItemId: 'stk-1', quantity: 10, rate: 300, unit: 'pcs' }],
      consumption: [{ ledgerName: 'Fabric rolls', taxable: 3200, gstRate: 0, stockItemId: 'stk-2', quantity: 5, rate: 640, unit: 'rolls' }],
    });
    const rows = stockSummary(dataset([journal], [shirts, rolls]));
    const shirtsRow = rows.find((row) => row.item.id === 'stk-1');
    const rollsRow = rows.find((row) => row.item.id === 'stk-2');
    expect(shirtsRow).toBeDefined();
    expect(rollsRow).toBeDefined();
    if (!shirtsRow || !rollsRow) return;
    expect(shirtsRow.closingQty).toBe(30);
    expect(shirtsRow.closingValue).toBe(9000);
    expect(rollsRow.closingQty).toBe(35);
    expect(rollsRow.closingValue).toBe(22400);
    expect(shirtsRow.movements[0].id).toContain('p0');
    expect(rollsRow.movements[0].id).toContain('c0');
    expect(rollsRow.movements[0].direction).toBe('out');
  });

  it('ignores non-inventory vouchers and honours the asOf cutoff', () => {
    const vouchers = [
      voucher({
        id: 'v-rcp',
        number: 'RCP/2026-27/0001',
        type: 'receipt',
        date: '2026-11-03',
        lines: [],
      }),
      voucher({
        id: 'v-late',
        number: 'SAL/2026-27/0002',
        date: '2026-12-01',
        lines: [{ ledgerName: 'Cotton shirts', taxable: 1500, gstRate: 5, stockItemId: 'stk-1', quantity: 5, rate: 300, unit: 'pcs' }],
      }),
    ];
    const rows = stockSummary(dataset(vouchers, [shirts]), '2026-11-30');
    expect(rows[0].closingQty).toBe(20);
    expect(lowStockCount(dataset(vouchers, [item({ openingQty: 5, reorderLevel: 10 })]))).toBe(1);
  });
});
