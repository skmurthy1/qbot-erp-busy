import { describe, expect, it } from 'vitest';
import type { ErpDataset, Voucher } from '@/types/erp';
import { gstSummary, profitAndLoss, voucherRegister } from './reports';
import { defaultConfig, defaultFeatures, defaultPeriodLock } from '@/lib/dataset';
import { defaultCurrencies } from '@/lib/fx';

function voucher(patch: Partial<Voucher>): Voucher {
  return {
    id: 'v-1',
    clientId: 'cl-1',
    number: 'SAL/2026-27/0001',
    type: 'sales',
    date: '2026-11-10',
    partyName: 'Mehta Garments',
    lines: [{ ledgerName: 'Shirts', taxable: 1000, gstRate: 18 }],
    subtotal: 1000,
    cgst: 90,
    sgst: 90,
    igst: 0,
    total: 1180,
    createdAt: '2026-11-10T10:00:00.000Z',
    ...patch,
  };
}

const dataset: ErpDataset = {
  units: [],
  attributes: [],
  vouchers: [
    voucher({ id: 'v-sale-1' }),
    voucher({
      id: 'v-sale-2',
      number: 'SAL/2026-27/0002',
      date: '2026-10-05',
      subtotal: 2000,
      cgst: 0,
      sgst: 0,
      igst: 360,
      total: 2360,
    }),
    voucher({
      id: 'v-purchase-1',
      number: 'PUR/2026-27/0001',
      type: 'purchase',
      date: '2026-11-08',
      subtotal: 600,
      cgst: 54,
      sgst: 54,
      total: 708,
    }),
    voucher({
      id: 'v-receipt-1',
      number: 'RCP/2026-27/0001',
      type: 'receipt',
      date: '2026-11-12',
      subtotal: 0,
      cgst: 0,
      sgst: 0,
      total: 1180,
    }),
  ],
  ledgers: [],
  accounts: [],
  stockItems: [],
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

describe('gstSummary', () => {
  it('nets output tax against input tax for a period', () => {
    const summary = gstSummary(dataset, '2026-11-01', '2026-11-30');
    expect(summary.taxableSales).toBe(1000);
    expect(summary.outputCgst).toBe(90);
    expect(summary.outputSgst).toBe(90);
    expect(summary.taxablePurchases).toBe(600);
    expect(summary.inputCgst).toBe(54);
    expect(summary.inputSgst).toBe(54);
    expect(summary.netPayable).toBe(72);
    expect(summary.salesCount).toBe(1);
    expect(summary.purchaseCount).toBe(1);
  });

  it('includes IGST-only supply outside the current month', () => {
    const summary = gstSummary(dataset, '2026-10-01', '2026-10-31');
    expect(summary.outputIgst).toBe(360);
    expect(summary.netPayable).toBe(360);
  });
});

describe('profitAndLoss', () => {
  it('computes gross profit and margin from the voucher range', () => {
    const result = profitAndLoss(dataset, '2026-11-01', '2026-11-30');
    expect(result.revenue).toBe(1000);
    expect(result.purchases).toBe(600);
    expect(result.grossProfit).toBe(400);
    expect(result.marginPercent).toBe(40);
  });

  it('returns zero margin with no revenue', () => {
    const result = profitAndLoss(dataset, '2026-01-01', '2026-01-31');
    expect(result.grossProfit).toBe(0);
    expect(result.marginPercent).toBe(0);
  });
});

describe('voucherRegister', () => {
  it('filters by type and sorts by date', () => {
    const rows = voucherRegister(dataset, 'sales', '2026-10-01', '2026-11-30');
    expect(rows.map((row) => row.id)).toEqual(['v-sale-2', 'v-sale-1']);
  });
});
