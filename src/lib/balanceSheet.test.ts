import { describe, expect, it } from 'vitest';
import { balanceSheet } from '@/lib/accounts';
import { emptyDataset } from '@/lib/dataset';
import type { ErpDataset, LedgerAccount, LedgerEntry, LedgerGroup, StockItem, Voucher } from '@/types/erp';
import type { ISODate } from '@/types/admin';

/**
 * The balance sheet against a stock-keeping company.
 *
 * Goods are valued on the inventory screens rather than in a ledger, so the value a business
 * opens the year with has no account to sit in. Tally and BUSY carry it on the liabilities side
 * as Stock Adjustment A/c; these tests pin that behaviour, because without it every trading
 * company's sheet is out by exactly its opening stock however carefully its ledgers were entered.
 */

const TODAY = '2026-11-17';
const NOW = '2026-11-17T09:00:00.000Z';

function dataset(overrides: Partial<ErpDataset> = {}): ErpDataset {
  return {
    ...emptyDataset(TODAY),
    accounts: [],
    ledgers: [],
    vouchers: [],
    stockItems: [],
    ...overrides,
  };
}

/** Debit-positive, credit-negative, the way `accountBalances` signs an opening. */
function acc(name: string, group: LedgerGroup, signed: number): LedgerAccount {
  return {
    id: `acc-${name.toLowerCase().replace(/\W+/g, '-')}`,
    name,
    group,
    openingBalance: Math.abs(signed),
    openingType: signed < 0 ? 'cr' : 'dr',
  };
}

function entry(date: ISODate, ledgerName: string, group: LedgerGroup, debit: number, credit: number): LedgerEntry {
  return {
    id: `${ledgerName}-${date}`,
    clientId: 'any',
    date,
    voucherId: 'v-sale',
    voucherNumber: 'SAL/2026-27/0001',
    ledgerName,
    group,
    debit,
    credit,
    narration: '',
  };
}

function item(name: string, openingQty: number, openingRate: number): StockItem {
  return {
    id: `si-${name.toLowerCase()}`,
    name,
    sku: name.slice(0, 3).toUpperCase(),
    hsn: '8471',
    unit: 'pcs',
    gstRate: 0,
    openingQty,
    openingRate,
    reorderLevel: 0,
    godown: 'Main',
  };
}

function sale(itemId: string, date: ISODate, quantity: number, value: number): Voucher {
  return {
    id: `vch-sale-${date}`,
    clientId: 'any',
    number: 'SAL/2026-27/0001',
    type: 'sales',
    date,
    partyName: 'Bluepeak Logistics',
    lines: [
      { ledgerName: 'Sales', taxable: value, gstRate: 0, stockItemId: itemId, quantity, rate: value / quantity },
    ],
    subtotal: value,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: value,
    createdAt: NOW,
    status: 'posted',
    supplyType: 'intra',
  };
}

const line = (rows: { label: string; amount: number }[], label: string): number | undefined =>
  rows.find((row) => row.label === label)?.amount;

describe('the balance sheet of a company that keeps stock', () => {
  const opening = dataset({
    accounts: [acc('Cash', 'cash', 100000), acc('Furniture & fixtures', 'asset', 200000), acc("Owner's Capital", 'capital', -300000)],
    stockItems: [item('Widget', 100, 500)],
  });

  it('carries the opening stock as a stock adjustment so the sheet balances', () => {
    const sheet = balanceSheet(opening, TODAY);
    expect(line(sheet.assets, 'Closing stock')).toBe(50000);
    expect(line(sheet.liabilities, 'Stock adjustment')).toBe(50000);
    expect(sheet.difference).toBe(0);
    expect(sheet.totalAssets).toBe(350000);
    expect(sheet.totalLiabilities).toBe(350000);
  });

  it('says nothing about stock when the company keeps no inventory', () => {
    const plain = dataset({
      accounts: [acc('Cash', 'cash', 100000), acc('Furniture & fixtures', 'asset', 200000), acc("Owner's Capital", 'capital', -300000)],
    });
    const sheet = balanceSheet(plain, TODAY);
    expect(line(sheet.liabilities, 'Stock adjustment')).toBeUndefined();
    expect(sheet.difference).toBe(0);
  });

  it('keeps the brought-forward value steady while the year takes the stock movement', () => {
    const sold = dataset({
      accounts: [
        acc('Cash', 'cash', 100000),
        acc('Furniture & fixtures', 'asset', 200000),
        acc('Bluepeak Logistics', 'debtor', 0),
        acc('Sales', 'sales', 0),
        acc("Owner's Capital", 'capital', -300000),
      ],
      ledgers: [entry('2026-10-05', 'Bluepeak Logistics', 'debtor', 32000, 0), entry('2026-10-05', 'Sales', 'sales', 0, 32000)],
      vouchers: [sale('si-widget', '2026-10-05', 40, 32000)],
      stockItems: [item('Widget', 100, 500)],
    });
    const sheet = balanceSheet(sold, TODAY);
    // 40 of the 100 units left the store at ₹500, so the year is charged ₹20,000 of stock
    // and the sheet is left holding the ₹30,000 still on the shelf.
    expect(line(sheet.assets, 'Closing stock')).toBe(30000);
    expect(line(sheet.liabilities, 'Stock adjustment')).toBe(50000);
    expect(line(sheet.liabilities, 'Retained profit for the year')).toBe(12000);
    expect(sheet.difference).toBe(0);
    expect(sheet.totalAssets).toBe(362000);
    expect(sheet.totalLiabilities).toBe(362000);
  });

  it('stops adjusting once the stock has been sold out of', () => {
    const sheet = balanceSheet(
      dataset({
        accounts: [acc('Cash', 'cash', 100000), acc("Owner's Capital", 'capital', -100000)],
        stockItems: [item('Widget', 0, 500)],
      }),
      TODAY,
    );
    expect(line(sheet.liabilities, 'Stock adjustment')).toBeUndefined();
    expect(sheet.difference).toBe(0);
  });
});

/**
 * J-6 — a figure on the balance sheet is only trustworthy if it can be walked back to the ledgers
 * that made it. Every group line therefore ships its `ledgers`, and every ledger carries where the
 * drill ends: an account, the inventory valuation, or the profit & loss.
 */
describe('the ledgers behind a balance-sheet figure', () => {
  const books = dataset({
    accounts: [
      acc('Cash', 'cash', 100000),
      acc('Furniture & fixtures', 'asset', 200000),
      acc('Bluepeak Logistics', 'debtor', 40000),
      acc('Harbour Traders', 'creditor', -25000),
      acc('GST payable (output)', 'gst', -18000),
      acc('GST input credit', 'gst', 6000),
      acc("Owner's Capital", 'capital', -300000),
    ],
    stockItems: [item('Widget', 100, 500)],
  });
  const sheet = balanceSheet(books, TODAY);
  const everyRow = [...sheet.assets, ...sheet.liabilities];

  it('adds its ledgers up to the figure it shows', () => {
    for (const row of everyRow) {
      const sum = row.ledgers.reduce((total, ledger) => total + ledger.amount, 0);
      expect(sum, row.label).toBeCloseTo(row.amount, 2);
    }
  });

  it('names the real accounts under a balance-sheet group', () => {
    const debtors = sheet.assets.find((row) => row.label === 'Debtors / receivables');
    expect(debtors?.ledgers.map((ledger) => ledger.name)).toEqual(['Bluepeak Logistics']);
    expect(debtors?.ledgers[0]?.source).toBe('ledger');
    const payables = sheet.liabilities.find((row) => row.label === 'Creditors / payables');
    expect(payables?.ledgers.map((ledger) => [ledger.name, ledger.amount])).toEqual([
      ['Harbour Traders', 25000],
    ]);
  });

  it('splits the GST account by side rather than netting it into one line', () => {
    const asset = sheet.assets.find((row) => row.label === 'GST input credit');
    const liability = sheet.liabilities.find((row) => row.label === 'GST payable');
    expect(asset?.ledgers.map((ledger) => [ledger.name, ledger.amount])).toEqual([
      ['GST input credit', 6000],
    ]);
    expect(liability?.ledgers.map((ledger) => [ledger.name, ledger.amount])).toEqual([
      ['GST payable (output)', 18000],
    ]);
  });

  it('marks synthetic lines with the screen their drill ends on', () => {
    expect(sheet.assets.find((row) => row.label === 'Closing stock')?.ledgers[0]?.source).toBe(
      'inventory',
    );
    expect(
      sheet.liabilities.find((row) => row.label === 'Stock adjustment')?.ledgers[0]?.source,
    ).toBe('profit');
  });

  it('carries the profit from the P&L rather than an invented capital account', () => {
    const retained = sheet.liabilities.find((row) => row.label === 'Retained profit for the year');
    if (retained) {
      expect(retained.ledgers.every((ledger) => ledger.source === 'profit')).toBe(true);
    }
    // The demo books hold opening balances only, so the year's profit is nil and the line drops.
    expect(sheet.netProfit).toBe(0);
  });
});
