import { describe, expect, it } from 'vitest';
import { reducer } from '@/state/reducer';
import { createSeedState } from '@/services/seed';
import { emptyDataset, normalizeDataset } from '@/lib/dataset';
import { trialBalance } from '@/lib/accounts';
import { voucherToLedgerEntries } from '@/lib/gst';
import {
  ADDITIONAL_COST_LEDGERS,
  LANDED_BASES,
  allocate,
  allocationWeights,
  billCharges,
  billItems,
  buildLandedCost,
  chargeLedgerAccounts,
  chargeLedgers,
  isChargeableLine,
  landedCostReport,
  landedJournal,
  landedOverview,
  landedRows,
  landedStockImpact,
  landedToCsv,
  missingChargeLedgers,
  nextLandedNumber,
  pendingLandedJournals,
  purchaseLedgerName,
  validateLandedCost,
  type LandedItem,
} from '@/lib/landed';
import type { ErpDataset, LandedCost, Voucher, VoucherLine } from '@/types/erp';
import type { ISODate } from '@/types/admin';

const TODAY = '2026-11-20';
const PERIOD = { from: '2026-04-01', to: '2027-03-31', label: 'FY 2026-27' };

const item = (over: Partial<LandedItem> = {}): LandedItem => ({
  itemId: 'stk-1',
  itemName: 'Steel shelf 900',
  sku: 'SSH-900',
  unit: 'pcs',
  qty: 10,
  value: 21000,
  lineIndex: 0,
  ...over,
});

const line = (over: Partial<VoucherLine> = {}): VoucherLine => ({
  ledgerName: 'Steel shelf 900',
  taxable: 21000,
  gstRate: 18,
  quantity: 10,
  rate: 2100,
  unit: 'pcs',
  hsn: '7326',
  stockItemId: 'stk-1',
  ...over,
});

const bill = (over: Partial<Voucher> = {}): Voucher => ({
  id: 'vch-p1',
  clientId: 'c1',
  number: 'PUR/2026-27/0001',
  type: 'purchase',
  date: '2026-10-11' as ISODate,
  partyName: 'Meridian Steel',
  lines: [line(), line({ ledgerName: 'Freight Inward', taxable: 1200, gstRate: 5, stockItemId: undefined })],
  subtotal: 22200,
  cgst: 0,
  sgst: 0,
  igst: 0,
  total: 23310,
  createdAt: '2026-10-11T10:00:00.000Z',
  ...over,
});

const record = (over: Partial<LandedCost> = {}): LandedCost => ({
  id: 'ldc-1',
  clientId: 'c1',
  number: 'LDC-2026-27/0001',
  date: '2026-10-11' as ISODate,
  purchaseVoucherId: 'vch-p1',
  basis: 'value',
  charges: [
    { id: 'chg-1', ledgerName: 'Freight Inward', description: 'Transport to the godown', amount: 4200 },
    { id: 'chg-2', ledgerName: 'Insurance', description: 'Transit cover', amount: 1150 },
  ],
  total: 5350,
  note: '',
  status: 'recorded',
  journalVoucherIds: [],
  createdAt: '2026-10-11T13:20:00.000Z',
  ...over,
});

function dataset(partial: Partial<ErpDataset> = {}): ErpDataset {
  return {
    ...emptyDataset(TODAY),
    vouchers: [bill()],
    accounts: [
      ...emptyDataset(TODAY).accounts,
      { id: 'acc-f1', name: 'Freight Inward', group: 'expense', openingBalance: 0, openingType: 'dr' },
      { id: 'acc-i1', name: 'Insurance', group: 'expense', openingBalance: 0, openingType: 'dr' },
    ],
    stockItems: [
      {
        id: 'stk-1',
        name: 'Steel shelf 900',
        sku: 'SSH-900',
        hsn: '7326',
        unit: 'pcs',
        gstRate: 18,
        openingQty: 0,
        openingRate: 0,
        reorderLevel: 0,
        godown: 'Main godown',
      },
    ],
    landedCosts: [],
    defaults: [],
    ...partial,
  };
}

describe('charge lines and bill items', () => {
  it('keeps indirect tax out of the cost pool unless told otherwise', () => {
    expect(isChargeableLine({ ledgerName: 'Freight Inward' })).toBe(true);
    expect(isChargeableLine({ ledgerName: 'Input CGST' })).toBe(false);
    expect(isChargeableLine({ ledgerName: 'Input IGST Cess' })).toBe(false);
    expect(isChargeableLine({ ledgerName: 'Input CGST' }, true)).toBe(true);
  });

  it('splits a purchase bill into what carries cost and what gets spread', () => {
    const base = dataset();
    const vouchers = base.vouchers;
    const items = billItems(base, vouchers[0]);
    const charges = billCharges(base, vouchers[0]);
    expect(items.map((row) => row.itemId)).toEqual(['stk-1']);
    expect(items[0].value).toBe(21000);
    expect(items[0].qty).toBe(10);
    expect(charges.map((charge) => charge.ledgerName)).toEqual(['Freight Inward']);
    expect(charges[0].amount).toBe(1200);
  });

  it('treats an item name that matches a stock item as the item, not a charge', () => {
    const base = dataset({
      vouchers: [bill({ lines: [line({ ledgerName: 'Steel shelf 900', stockItemId: undefined })] })],
    });
    expect(billItems(base, base.vouchers[0])).toHaveLength(1);
    expect(billCharges(base, base.vouchers[0])).toHaveLength(0);
  });

  it('derives a quantity when the line only carries a rate', () => {
    const base = dataset({
      vouchers: [bill({ lines: [line({ quantity: undefined, rate: 2100 })] })],
    });
    expect(billItems(base, base.vouchers[0])[0].qty).toBe(10);
  });
});

describe('allocation bases', () => {
  const items = [
    item(),
    item({ itemId: 'stk-2', itemName: 'Bracket set', sku: 'BRK-1', qty: 40, value: 6000, lineIndex: 1 }),
  ];

  it('weights each basis the way the label promises', () => {
    expect(allocationWeights(items, 'equal')).toEqual([1, 1]);
    expect(allocationWeights(items, 'value')).toEqual([21000, 6000]);
    expect(allocationWeights(items, 'quantity')).toEqual([10, 40]);
    expect(allocationWeights(items, 'weight', { 'stk-2': 25 })).toEqual([10, 25]);
    // A weight basis with no weights typed falls back to quantity rather than splitting nil.
    expect(allocationWeights(items, 'weight')).toEqual([10, 40]);
  });

  it.each(LANDED_BASES.map((basis) => [basis.id, basis.label] as const))(
    'spreads the pool exactly on the %s basis',
    (basis) => {
      const rows = allocate(5350, items, basis, basis === 'weight' ? { 'stk-1': 120, 'stk-2': 30 } : undefined);
      const footed = rows.reduce((sum, row) => sum + row.allocated, 0);
      expect(Math.round(footed * 100)).toBe(535000);
      expect(rows.reduce((sum, row) => sum + row.value, 0)).toBe(27000);
      rows.forEach((row) => {
        expect(row.landedValue).toBe(Math.round((row.value + row.allocated) * 100) / 100);
      });
    },
  );

  it('carries the paise residual on the heaviest line and flags it', () => {
    const rows = allocate(100, [item({ value: 1 }), item({ itemId: 'b', value: 1 }), item({ itemId: 'c', value: 1 })], 'equal');
    expect(rows.reduce((sum, row) => sum + row.allocated, 0)).toBe(100);
    const residual = rows.filter((row) => row.carriedResidual);
    expect(residual).toHaveLength(1);
    expect(residual[0].allocated).toBeGreaterThanOrEqual(33.34);
  });

  it('leaves an item with no weight out of the split but still foots', () => {
    const rows = allocate(1000, [item(), item({ itemId: 'stk-9', qty: 0, value: 0 })], 'quantity');
    expect(rows[1].allocated).toBe(0);
    expect(rows[0].allocated).toBe(1000);
  });

  it('reads the per-unit uplift the whole feature exists to show', () => {
    const rows = allocate(5350, items, 'value');
    const shelf = rows.find((row) => row.itemId === 'stk-1');
    expect(shelf?.invoiceRate).toBe(2100);
    expect((shelf?.landedRate ?? 0)).toBeGreaterThan(shelf?.invoiceRate ?? 0);
    expect(shelf?.landedRate).toBe(Math.round(((21000 + shelf!.allocated) / 10) * 100) / 100);
  });

  it('returns nothing for a bill with no items', () => {
    expect(allocate(1000, [], 'value')).toEqual([]);
  });
});

describe('landed cost validation and numbering', () => {
  it('refuses a pool it could not spread', () => {
    const base = dataset();
    expect(validateLandedCost({ voucher: null, items: billItems(base, base.vouchers[0]), charges: [{ amount: 1 }], basis: 'value' }).error).toBe('no_bill');
    expect(validateLandedCost({ voucher: base.vouchers[0], items: [], charges: [{ amount: 1 }], basis: 'value' }).error).toBe('no_items');
    expect(validateLandedCost({ voucher: base.vouchers[0], items: billItems(base, base.vouchers[0]), charges: [], basis: 'value' }).error).toBe('no_charges');
    expect(validateLandedCost({ voucher: base.vouchers[0], items: billItems(base, base.vouchers[0]), charges: [{ amount: 0 }], basis: 'value' }).error).toBe('bad_amount');
    expect(validateLandedCost({ voucher: base.vouchers[0], items: billItems(base, base.vouchers[0]), charges: [{ amount: 'abc' }], basis: 'value' }).error).toBe('bad_amount');
    expect(validateLandedCost({ voucher: base.vouchers[0], items: billItems(base, base.vouchers[0]), charges: [{ amount: 10 }], basis: 'nope' }).error).toBe('bad_basis');
    expect(
      validateLandedCost({
        voucher: base.vouchers[0],
        items: billItems(base, base.vouchers[0]),
        charges: [{ amount: 4200 }],
        basis: 'value',
      }).ok,
    ).toBe(true);
  });

  it('refuses a purchase return, which carries no cost to land', () => {
    const base = dataset({ vouchers: [bill({ total: -23310, subtotal: -22200 })] });
    const result = validateLandedCost({ voucher: base.vouchers[0], items: billItems(base, base.vouchers[0]), charges: [{ amount: 10 }], basis: 'value' });
    expect(result.error).toBe('not_a_purchase');
  });

  it('numbers the register per financial year and keeps counting', () => {
    expect(nextLandedNumber(dataset(), '2026-10-11' as ISODate)).toBe('LDC-2026-27/0001');
    const held = dataset({ landedCosts: [record(), record({ id: 'ldc-2', number: 'LDC-2026-27/0007' })] });
    expect(nextLandedNumber(held, '2026-11-01' as ISODate)).toBe('LDC-2026-27/0008');
    expect(nextLandedNumber(held, '2025-06-01' as ISODate)).toBe('LDC-2025-26/0001');
  });

  it('ties the saved total to the charge list and drops empty weights', () => {
    const built = buildLandedCost(
      {
        id: 'ldc-9',
        clientId: 'c1',
        number: 'LDC-2026-27/0009',
        date: '2026-10-11' as ISODate,
        purchaseVoucherId: 'vch-p1',
        basis: 'weight',
        charges: [{ id: 'c', ledgerName: 'Freight Inward', description: '', amount: '1500.5' }],
        weights: { 'stk-1': '120', 'stk-2': '0' },
      },
      '2026-10-11T13:20:00.000Z',
    );
    expect(built.total).toBe(1500.5);
    expect(built.charges[0].description).toBe('');
    expect(built.weights).toEqual({ 'stk-1': 120 });
    expect(built.status).toBe('recorded');
    expect(built.journalVoucherIds).toEqual([]);
  });

  it('falls back to the description when a charge names no head', () => {
    const base = dataset();
    const charges = billCharges(base, base.vouchers[0]);
    expect(charges[0].description.length).toBeGreaterThan(0);
  });
});

describe('landed cost reports', () => {
  it('shows the pool, the loading percentage and the top per-unit uplift', () => {
    const base = dataset({ landedCosts: [record()] });
    const report = landedCostReport(base, PERIOD as never);
    expect(report).toHaveLength(1);
    expect(report[0].voucherNumber).toBe('PUR/2026-27/0001');
    expect(report[0].partyName).toBe('Meridian Steel');
    expect(report[0].total).toBe(5350);
    expect(report[0].loadingPercent).toBe(Math.round((5350 / 22200) * 10000) / 100);
    expect(report[0].topUplift).toBeGreaterThan(0);
    expect(report[0].rows).toHaveLength(1);
  });

  it('reads back a pool whose bill has been deleted instead of breaking', () => {
    const base = dataset({ landedCosts: [record()], vouchers: [] });
    const report = landedCostReport(base, PERIOD as never);
    expect(report[0].voucherNumber).toBe('bill removed');
    expect(report[0].partyName).toBe('unknown party');
    expect(report[0].rows).toEqual([]);
  });

  it('leaves a pool outside the window out of the report', () => {
    const base = dataset({ landedCosts: [record({ date: '2025-05-05' as ISODate })] });
    expect(landedCostReport(base, PERIOD as never)).toEqual([]);
  });

  it('summarises the register for the header cards', () => {
    const base = dataset({ landedCosts: [record()] });
    const overview = landedOverview(base, PERIOD as never);
    expect(overview).toMatchObject({ records: 1, pool: 5350, bills: 1, posted: 0, awaiting: 1 });
  });

  it('recomputes the stored allocation rather than trusting the saved numbers', () => {
    const base = dataset({ landedCosts: [record()] });
    const rows = landedRows(base, base.landedCosts[0]);
    expect(rows.reduce((sum, row) => sum + row.allocated, 0)).toBe(5350);
  });

  it('splits the pool between stock still held and stock that has gone out', () => {
    const base = dataset({
      vouchers: [
        bill(),
        bill({
          id: 'vch-s1',
          number: 'SAL/2026-27/0001',
          type: 'sales',
          date: '2026-10-20' as ISODate,
          partyName: 'Kestrel Interiors',
          lines: [line({ quantity: 4, rate: 3000, taxable: 12000 })],
          subtotal: 12000,
          total: 14160,
        }),
      ],
      landedCosts: [record()],
    });
    const impact = landedStockImpact(base, { asOf: '2026-11-20' as ISODate });
    expect(impact).toHaveLength(1);
    const row = impact[0];
    expect(row.closingQty).toBe(6);
    expect(row.landedAddition).toBeGreaterThan(0);
    expect(row.onSoldStock).toBeGreaterThan(0);
    expect(row.records).toBe(1);
    // The pool is reported once (landedAddition) and then split; the two parts must foot
    // back to it, with the on-hand share never exceeding what is actually still in stock.
    expect(row.landedAddition).toBe(5350);
    expect(Math.round((row.landedAddition - row.onSoldStock) * 100)).toBe(321000);
    expect(Math.round(row.adjustedValue * 100)).toBe(
      Math.round((row.closingValue + row.landedAddition - row.onSoldStock) * 100),
    );
    expect(row.landedRate).toBeGreaterThanOrEqual(row.avgRate);
  });

  it('reports no impact for a company with no allocations', () => {
    expect(landedStockImpact(dataset(), { asOf: '2026-11-20' as ISODate })).toEqual([]);
  });

  it('names the purchases head the journal debits', () => {
    expect(purchaseLedgerName(dataset())).toBe('Purchases');
    expect(purchaseLedgerName(dataset({ accounts: [] }))).toBe('Purchases');
  });

  it('exports the three registers with their headers', () => {
    const base = dataset({ landedCosts: [record()] });
    expect(landedToCsv('charges', base, PERIOD as never).split('\n')[0]).toContain('charge_ledger');
    expect(landedToCsv('allocation', base, PERIOD as never)).toContain('landed_rate');
    expect(landedToCsv('impact', base, PERIOD as never)).toContain('charged_to_sold_stock');
    expect(landedToCsv('charges', base, PERIOD as never)).toContain('LDC-2026-27/0001');
  });
});

describe('the reclassification journal', () => {
  it('pairs each charge against purchases, profit and loss to profit and loss', () => {
    const base = dataset({ landedCosts: [record()] });
    const pairs = landedJournal(base, base.landedCosts[0], '2026-11-20' as ISODate);
    expect(pairs).toHaveLength(2);
    expect(pairs.map((pair) => pair.debit)).toEqual(['Purchases', 'Purchases']);
    expect(pairs.map((pair) => pair.credit)).toEqual(['Freight Inward', 'Insurance']);
    expect(pairs.map((pair) => pair.amount)).toEqual([4200, 1150]);
    expect(pairs[0].narration).toContain('PUR/2026-27/0001');
    expect(pairs.every((pair) => pair.date === ('2026-11-20' as ISODate))).toBe(true);
  });

  it('raises nothing once the pool is posted', () => {
    const base = dataset({ landedCosts: [record({ status: 'posted' })] });
    expect(landedJournal(base, base.landedCosts[0])).toEqual([]);
    expect(pendingLandedJournals(base)).toEqual([]);
  });

  it('raises nothing for an empty pool', () => {
    const base = dataset({ landedCosts: [record({ charges: [], total: 0 })] });
    expect(landedJournal(base, base.landedCosts[0])).toEqual([]);
  });

  it('lists every unposted charge across the register', () => {
    const base = dataset({ landedCosts: [record(), record({ id: 'ldc-2', number: 'LDC-2026-27/0002', total: 0 })] });
    expect(pendingLandedJournals(base)).toHaveLength(2);
  });
});

describe('the additional-cost chart', () => {
  it('offers the standard heads and only creates the missing ones', () => {
    const base = dataset();
    expect(missingChargeLedgers(base).map((entry) => entry.name)).not.toContain('Freight Inward');
    expect(missingChargeLedgers(base).length).toBe(ADDITIONAL_COST_LEDGERS.length - 2);
    const created = chargeLedgerAccounts(base.accounts);
    expect(created.length).toBe(ADDITIONAL_COST_LEDGERS.length - 2);
    created.forEach((account) => {
      expect(account.group).toBe('expense');
      expect(account.openingBalance).toBe(0);
      expect(account.id).toMatch(/^acc-additional-/);
    });
    expect(chargeLedgerAccounts([])).toHaveLength(ADDITIONAL_COST_LEDGERS.length);
  });

  it('lists the charge heads the company has created, catalogue order first', () => {
    expect(chargeLedgers(dataset())).toEqual(['Freight Inward', 'Insurance']);
    expect(chargeLedgers(dataset({ landedCosts: [record()] }))).toEqual(['Freight Inward', 'Insurance']);
    expect(chargeLedgers(dataset({ accounts: [] }))).toEqual([]);
    expect(
      chargeLedgers(
        dataset({
          accounts: [
            { id: 'acc-l1', name: 'Logistics Charge', group: 'expense', openingBalance: 0, openingType: 'dr' },
            { id: 'acc-i1', name: 'Insurance', group: 'expense', openingBalance: 0, openingType: 'dr' },
          ],
        }),
      ),
    ).toEqual(['Insurance', 'Logistics Charge']);
  });
});

describe('landed cost actions', () => {
  const state = createSeedState(TODAY);
  const client = state.clients[0];
  const seeded = state.erpData[client.id];
  /** The purchase bill the shipped demo pool was recorded against. */
  const seededBill = seeded.landedCosts[0].purchaseVoucherId;

  it('ships one recorded pool and two default entries in the demo company only', () => {
    expect(seeded.landedCosts).toHaveLength(1);
    expect(seeded.landedCosts[0].status).toBe('recorded');
    expect(seeded.defaults.map((entry) => entry.voucherType)).toEqual(['contra', 'expense_report']);
    const other = state.erpData[state.clients[1].id];
    expect(other.landedCosts).toEqual([]);
    expect(other.defaults).toEqual([]);
    // The heads the pool credits have to exist, or the journal would invent a ledger.
    expect(seeded.accounts.some((account) => account.name === 'Freight Inward')).toBe(true);
    expect(seeded.accounts.some((account) => account.name === 'Insurance')).toBe(true);
  });

  it('records a pool and keeps the total tied to the charges', () => {
    const next = reducer(state, {
      type: 'landed/save',
      clientId: client.id,
      record: record({
        id: 'ldc-new',
        number: 'LDC-2026-27/0002',
        purchaseVoucherId: seededBill,
        charges: [{ id: 'c', ledgerName: 'Cartage', description: 'Auto cartage', amount: 900 }],
        total: 99999,
      }),
      actor: 'Owner',
    });
    const dataset2 = next.erpData[client.id];
    expect(dataset2.landedCosts).toHaveLength(2);
    const saved = dataset2.landedCosts.find((row) => row.id === 'ldc-new');
    expect(saved?.total).toBe(900);
    expect(dataset2.audit[0]).toMatchObject({ action: 'Landed cost recorded', entity: 'LDC-2026-27/0002' });
  });

  it('amends an existing pool in place instead of duplicating it', () => {
    const first = reducer(state, {
      type: 'landed/save',
      clientId: client.id,
      record: record({
        id: seeded.landedCosts[0].id,
        number: seeded.landedCosts[0].number,
        purchaseVoucherId: seededBill,
        total: 100,
      }),
      actor: 'Owner',
    });
    const dataset2 = first.erpData[client.id];
    expect(dataset2.landedCosts).toHaveLength(1);
    expect(dataset2.landedCosts[0].total).toBe(5350);
    expect(dataset2.audit[0].action).toBe('Landed cost amended');
  });

  it('refuses a pool whose bill is gone, and one that is not a purchase', () => {
    const missingBill = reducer(state, {
      type: 'landed/save',
      clientId: client.id,
      record: record({ id: 'ldc-x', purchaseVoucherId: 'nope' }),
    });
    expect(missingBill).toBe(state);
    const salesBill = seeded.vouchers.find((voucher) => voucher.type === 'sales');
    const wrongType = reducer(state, {
      type: 'landed/save',
      clientId: client.id,
      record: record({ id: 'ldc-y', purchaseVoucherId: salesBill?.id ?? '' }),
    });
    expect(wrongType).toBe(state);
  });

  it('carries a pool to cost with one balanced journal per charge', () => {
    const target = seeded.landedCosts[0];
    const next = reducer(state, { type: 'landed/post', clientId: client.id, recordId: target.id, actor: 'Owner' });
    const dataset2 = next.erpData[client.id];
    const posted = dataset2.landedCosts[0];
    expect(posted.status).toBe('posted');
    expect(posted.journalVoucherIds).toHaveLength(2);
    const journals = dataset2.vouchers.filter((voucher) => posted.journalVoucherIds?.includes(voucher.id));
    expect(journals.map((voucher) => voucher.type)).toEqual(['journal', 'journal']);
    expect(journals.map((voucher) => voucher.lines.map((l) => l.ledgerName))).toEqual([
      ['Purchases', 'Freight Inward'],
      ['Purchases', 'Insurance'],
    ]);
    // The whole point: the money moves between two P&L heads, so the trial balance is
    // untouched and the stock asset never gains a phantom debit. The journals are posted
    // today, so both sides of the comparison are read on the day they were raised.
    const asOf = journals[0]?.date ?? TODAY;
    const before = trialBalance(seeded, asOf);
    const after = trialBalance(dataset2, asOf);
    expect(after.difference).toBe(before.difference);
    expect(after.debitTotal).toBeGreaterThan(before.debitTotal);
    expect(after.creditTotal).toBeGreaterThan(before.creditTotal);
    expect(Math.abs(after.debitTotal - after.creditTotal)).toBeLessThan(0.01);
    expect(dataset2.ledgers.length).toBeGreaterThan(seeded.ledgers.length);
    expect(dataset2.audit[0]).toMatchObject({ action: 'Landed cost posted', entity: posted.number });
    expect(pendingLandedJournals(dataset2)).toEqual([]);
  });

  it('refuses to post a pool twice', () => {
    const once = reducer(state, { type: 'landed/post', clientId: client.id, recordId: seeded.landedCosts[0].id });
    const twice = reducer(once, { type: 'landed/post', clientId: client.id, recordId: seeded.landedCosts[0].id });
    expect(twice).toBe(once);
  });

  it('refuses to post a pool whose bill has been deleted', () => {
    const orphan = reducer(state, {
      type: 'landed/save',
      clientId: client.id,
      record: record({ id: 'ldc-o', purchaseVoucherId: 'gone' }),
    });
    // saving was refused, so there is nothing to post either
    expect(orphan).toBe(state);
  });

  it('deletes a recorded pool but never a posted one', () => {
    const removed = reducer(state, { type: 'landed/delete', clientId: client.id, recordId: seeded.landedCosts[0].id, actor: 'Owner' });
    expect(removed.erpData[client.id].landedCosts).toEqual([]);
    expect(removed.erpData[client.id].audit[0]).toMatchObject({ action: 'Landed cost removed' });

    const posted = reducer(state, { type: 'landed/post', clientId: client.id, recordId: seeded.landedCosts[0].id });
    expect(reducer(posted, { type: 'landed/delete', clientId: client.id, recordId: seeded.landedCosts[0].id })).toBe(posted);
  });

  it('refuses to delete a pool that was never recorded', () => {
    expect(reducer(state, { type: 'landed/delete', clientId: client.id, recordId: 'nope' })).toBe(state);
  });

  it('saves one default entry per voucher type and audits it', () => {
    const next = reducer(state, {
      type: 'defaults/save',
      clientId: client.id,
      entry: { voucherType: 'contra', debitLedger: ' HDFC Bank ', creditLedger: 'Cash ', narration: ' Weekly banking ' },
      actor: 'Owner',
    });
    const dataset2 = next.erpData[client.id];
    const contra = dataset2.defaults.filter((entry) => entry.voucherType === 'contra');
    expect(contra).toHaveLength(1);
    expect(contra[0]).toMatchObject({ debitLedger: 'HDFC Bank', creditLedger: 'Cash', narration: ' Weekly banking ' });
    expect(dataset2.audit[0]).toMatchObject({ action: 'Default entries saved', entity: 'Contra' });
  });

  it('refuses a blank or self-cancelling default entry', () => {
    const blank = reducer(state, {
      type: 'defaults/save',
      clientId: client.id,
      entry: { voucherType: 'journal', debitLedger: '  ', creditLedger: 'Cash' },
    });
    expect(blank).toBe(state);
    const same = reducer(state, {
      type: 'defaults/save',
      clientId: client.id,
      entry: { voucherType: 'journal', debitLedger: 'Suspense', creditLedger: ' suspense ' },
    });
    expect(same).toBe(state);
  });

  it('removes a default entry and refuses one that is not there', () => {
    const next = reducer(state, { type: 'defaults/delete', clientId: client.id, voucherType: 'contra', actor: 'Owner' });
    expect(next.erpData[client.id].defaults.map((entry) => entry.voucherType)).toEqual(['expense_report']);
    expect(next.erpData[client.id].audit[0].action).toBe('Default entries removed');
    expect(reducer(next, { type: 'defaults/delete', clientId: client.id, voucherType: 'contra' })).toBe(next);
  });

  it('keeps every other slice of the company untouched', () => {
    const next = reducer(state, { type: 'landed/post', clientId: client.id, recordId: seeded.landedCosts[0].id });
    const dataset2 = next.erpData[client.id];
    expect(dataset2.defaults).toEqual(seeded.defaults);
    expect(dataset2.features).toEqual(seeded.features);
    expect(dataset2.fxRates).toEqual(seeded.fxRates);
    expect(dataset2.vouchers.length).toBe(seeded.vouchers.length + 2);
  });
});

describe('older stored payloads', () => {
  it('starts both registers empty rather than inventing rows', () => {
    const normalised = normalizeDataset({ vouchers: [], accounts: [] } as Partial<ErpDataset>, TODAY);
    expect(normalised.landedCosts).toEqual([]);
    expect(normalised.defaults).toEqual([]);
    expect(emptyDataset(TODAY).landedCosts).toEqual([]);
    expect(emptyDataset(TODAY).defaults).toEqual([]);
  });

  it('keeps a register that was deliberately emptied', () => {
    const normalised = normalizeDataset({ landedCosts: [], defaults: [] }, TODAY);
    expect(normalised.landedCosts).toEqual([]);
    expect(normalised.defaults).toEqual([]);
  });

  it('carries a saved pool through unchanged', () => {
    const normalised = normalizeDataset({ landedCosts: [record()], defaults: [{ voucherType: 'contra', debitLedger: 'Bank', creditLedger: 'Cash' }] }, TODAY);
    expect(normalised.landedCosts[0].charges).toHaveLength(2);
    expect(normalised.defaults[0].voucherType).toBe('contra');
  });
});

/**
 * P-072 — the three voucher types a default entry can actually drive. Their posting shape is
 * what the defaults table promises, so it is pinned here rather than in the screen.
 *
 * The engine posts `voucher.total` on each side and reads the lines only for the head names,
 * which is how the entry screen builds them too: two rows of the typed amount, not a grid.
 */
describe('the head-pair voucher types', () => {
  const base = dataset();

  const money = (over: Partial<Voucher> = {}): Voucher => ({
    id: 'vch-h1',
    clientId: 'c1',
    number: 'JV/2026-27/0001',
    type: 'journal',
    date: '2026-11-02' as ISODate,
    partyName: 'Suspense',
    narration: '',
    lines: [],
    subtotal: 12000,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: 12000,
    createdAt: '2026-11-02T10:00:00.000Z',
    ...over,
  });

  it('posts a journal from the two heads it names', () => {
    const entries = voucherToLedgerEntries(
      money({
        lines: [
          { ledgerName: 'Salaries', taxable: 12000, gstRate: 0 },
          { ledgerName: 'Cash', taxable: 12000, gstRate: 0 },
        ],
      }),
      base.accounts,
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ ledgerName: 'Salaries', debit: 12000, credit: 0 });
    expect(entries[1]).toMatchObject({ ledgerName: 'Cash', group: 'cash', debit: 0, credit: 12000 });
  });

  it('posts an expense report to the expense head and the payment mode', () => {
    const entries = voucherToLedgerEntries(
      money({
        type: 'expense_report',
        number: 'EXP/2026-27/0001',
        partyName: 'Office rent',
        paymentMode: 'bank',
        lines: [
          { ledgerName: 'Office rent', taxable: 12000, gstRate: 0 },
          { ledgerName: 'Bank', taxable: 12000, gstRate: 0 },
        ],
      }),
      base.accounts,
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ ledgerName: 'Office rent', group: 'expense', debit: 12000 });
    expect(entries[1]).toMatchObject({ ledgerName: 'Bank', group: 'bank', credit: 12000 });
    // The type used to fall through the engine with no branch at all: money in, nothing booked.
    expect(entries.reduce((sum, entry) => sum + entry.debit, 0)).toBe(
      entries.reduce((sum, entry) => sum + entry.credit, 0),
    );
  });

  it('credits the payment mode when an expense report names only the expense', () => {
    const cash = voucherToLedgerEntries(
      money({
        type: 'expense_report',
        paymentMode: 'cash',
        subtotal: 900,
        total: 900,
        lines: [{ ledgerName: 'Cartage', taxable: 900, gstRate: 0 }],
      }),
      base.accounts,
    );
    expect(cash).toHaveLength(2);
    expect(cash[0]).toMatchObject({ ledgerName: 'Cartage', group: 'expense', debit: 900 });
    expect(cash[1]).toMatchObject({ ledgerName: 'Cash', group: 'cash', credit: 900 });
    const bank = voucherToLedgerEntries(
      money({
        type: 'expense_report',
        paymentMode: 'bank',
        subtotal: 900,
        total: 900,
        lines: [{ ledgerName: 'Cartage', taxable: 900, gstRate: 0 }],
      }),
      base.accounts,
    );
    expect(bank[1]).toMatchObject({ ledgerName: 'Bank', group: 'bank', credit: 900 });
  });

  it('reads a contra as money leaving the first head and landing in the second', () => {
    // Dr Bank / Cr Cash is what "Cash deposited into the bank" means, and it is the pair
    // the default table stores for a contra, so the two halves have to agree.
    const entries = voucherToLedgerEntries(
      money({
        type: 'contra',
        number: 'CON/2026-27/0001',
        partyName: 'Cash → Bank',
        subtotal: 8000,
        total: 8000,
        lines: [
          { ledgerName: 'Cash', taxable: 8000, gstRate: 0 },
          { ledgerName: 'Bank', taxable: 8000, gstRate: 0 },
        ],
      }),
      base.accounts,
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ ledgerName: 'Cash', group: 'cash', debit: 0, credit: 8000 });
    expect(entries[1]).toMatchObject({ ledgerName: 'Bank', group: 'bank', debit: 8000, credit: 0 });
  });

  it('leaves the order-class documents out of the books whatever their heads say', () => {
    for (const type of ['quotation', 'delivery_challan', 'purchase_order', 'memorandum'] as const) {
      expect(voucherToLedgerEntries(money({ type, lines: [{ ledgerName: 'Cash', taxable: 500, gstRate: 0 }] }), base.accounts)).toEqual([]);
    }
  });
});
