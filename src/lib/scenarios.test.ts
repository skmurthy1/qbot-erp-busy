import { describe, expect, it } from 'vitest';
import type { ErpDataset, ScenarioView, Voucher, VoucherLine } from '@/types/erp';
import { datasetLedgersFor, emptyDataset } from './dataset';
import { buildBills } from './bills';
import {
  BASE_SCENARIO_ID,
  DEFAULT_CASH_ASSUMPTIONS,
  findScenario,
  mergeCashAssumptions,
  readScenario,
  scenarioBasis,
  scenarioDelta,
  scenarioInclusion,
  scenarioIsRedundant,
  scenarioProblem,
} from './scenarios';

/**
 * P-101 is a seam, not a screen. These tests exist to keep the seam honest: the statutory
 * reading must be *the dataset*, an optional or draft document must reach every engine as a
 * real document, and the two things a basis may never do — walk around an approval queue and
 * invent a posting for a memorandum — must stay impossible.
 */

const TODAY = '2026-11-25';

function line(patch: Partial<VoucherLine> = {}): VoucherLine {
  return { ledgerName: 'Cotton shirts', taxable: 1000, gstRate: 18, hsn: '6109', ...patch };
}

function sales(patch: Partial<Voucher> = {}): Voucher {
  return {
    id: 'v-1',
    clientId: 'cl-1',
    number: 'SAL/2026-27/0001',
    type: 'sales',
    date: '2026-10-10',
    partyName: 'Mehta Garments',
    partyGstin: '27AABCM1234K1Z5',
    lines: [line()],
    subtotal: 1000,
    cgst: 90,
    sgst: 90,
    igst: 0,
    total: 1180,
    createdAt: '2026-10-10T10:00:00.000Z',
    status: 'posted',
    ...patch,
  };
}

function books(vouchers: Voucher[], scenarios: ScenarioView[] = []): ErpDataset {
  const base = emptyDataset(TODAY);
  const dataset: ErpDataset = { ...base, vouchers, scenarios };
  // The reducer materialises the ledger on every write (reducer.ts:762). A fixture that skipped
  // this step would make the statutory reading look wrong in exactly the way the module's whole
  // argument says it must not be.
  return { ...dataset, ledgers: datasetLedgersFor(dataset) };
}

const MANAGEMENT: ScenarioView = {
  id: 'sc-mgmt',
  name: 'Management reading',
  note: '',
  includeDrafts: true,
  includeOptional: true,
  includeMemorandum: false,
  createdBy: 'Meena',
  createdAt: '2026-11-01T10:00:00.000Z',
};

describe('the statutory reading', () => {
  it('hands back the dataset itself, not a rebuild that merely happens to match', () => {
    const dataset = books([sales()]);
    const reading = readScenario(dataset, null);
    expect(reading.dataset).toBe(dataset);
    expect(reading.changed).toBe(false);
    expect(reading.basis).toBe('Books as posted');
    expect(scenarioIsRedundant(reading)).toBe(true);
  });

  it('is what a base id resolves to whatever else the company has saved', () => {
    const dataset = books([sales()], [MANAGEMENT]);
    expect(findScenario(dataset, BASE_SCENARIO_ID)).toBeNull();
    expect(findScenario(dataset, undefined)).toBeNull();
    expect(findScenario(dataset, 'sc-mgmt')?.name).toBe('Management reading');
    expect(readScenario(dataset, findScenario(dataset, 'sc-mgmt')).basis).toContain('Management reading');
  });

  it('posts nothing for a draft and counts it the moment a basis asks', () => {
    const dataset = books([sales({ id: 'v-draft', status: 'draft' })]);
    const draft = dataset.vouchers[0];
    expect(scenarioInclusion(draft, null)).toBe('excluded');
    expect(scenarioInclusion(draft, MANAGEMENT)).toBe('draft');

    const reading = readScenario(dataset, MANAGEMENT);
    expect(reading.added.drafts).toEqual({ count: 1, value: 1180 });
    expect(reading.changed).toBe(true);
    // The sales ledger was credited with the subtotal, so that is what the basis adds to turnover.
    expect(scenarioDelta(dataset, MANAGEMENT).turnover).toBe(1000);
    // …and the copy that reaches the engines is a posted document, not a row with a badge removed.
    expect(reading.dataset.vouchers[0].status).toBe('posted');
    expect(dataset.vouchers[0].status).toBe('draft');
  });

  it('lifts the optional flag so every engine sees one consistent document', () => {
    const dataset = books([
      sales({ id: 'v-opt', number: 'SAL/2026-27/0009', date: '2026-11-02', optional: true }),
    ]);
    // On the books an optional invoice is a record: it must not be collectable.
    expect(buildBills(dataset, { asOf: TODAY }).bills).toHaveLength(0);
    const reading = readScenario(dataset, MANAGEMENT);
    const bills = buildBills(reading.dataset, { asOf: TODAY }).bills;
    expect(bills).toHaveLength(1);
    expect(bills[0].outstanding).toBeCloseTo(1180, 2);
    expect(reading.added.optional).toEqual({ count: 1, value: 1180 });
    // The original keeps its flag; only the scenario's copy is lifted.
    expect(dataset.vouchers[0].optional).toBe(true);
    expect(reading.dataset.vouchers[0].optional).toBe(false);
  });

  it('never counts an approval-pending document, whatever the basis switches on', () => {
    const dataset = books([sales({ id: 'v-appr', status: 'approval' })]);
    const reading = readScenario(dataset, MANAGEMENT);
    expect(scenarioInclusion(dataset.vouchers[0], MANAGEMENT)).toBe('excluded');
    expect(reading.dataset.vouchers).toHaveLength(0);
    expect(reading.heldForApproval).toBe(1);
    expect(reading.changed).toBe(false);
    expect(readScenario(dataset, null).heldForApproval).toBe(1);
  });

  it('values a memorandum without ever posting it', () => {
    const dataset = books([
      sales({ id: 'v-qtn', type: 'quotation', number: 'QTN/2026-27/0001', total: 5000, subtotal: 5000, cgst: 0, sgst: 0, status: 'draft' }),
    ]);
    expect(scenarioInclusion(dataset.vouchers[0], null)).toBe('excluded');
    const reading = readScenario(dataset, { ...MANAGEMENT, includeMemorandum: true });
    expect(reading.memorandum).toEqual({ count: 1, value: 5000 });
    // A quotation has no debit and credit to invent: the statement figures do not move.
    expect(reading.dataset.ledgers).toHaveLength(0);
    expect(scenarioDelta(dataset, { ...MANAGEMENT, includeMemorandum: true }).turnover).toBe(0);
    expect(reading.changed).toBe(true);
  });

  it('ignores a tombstone in both readings', () => {
    const dataset = books([sales({ id: 'v-gone', deleted: true, deleteReason: 'Duplicate entry' })]);
    expect(readScenario(dataset, MANAGEMENT).dataset.vouchers).toHaveLength(0);
    expect(readScenario(dataset, MANAGEMENT).added.drafts.count).toBe(0);
  });
});

describe('a basis with a cut-off date', () => {
  it('stops the documents, not only the ledger rows', () => {
    const dataset = books(
      [
        sales({ id: 'v-oct', date: '2026-10-10', status: 'draft' }),
        sales({ id: 'v-nov', number: 'SAL/2026-27/0002', date: '2026-11-20', status: 'draft' }),
      ],
    );
    const cut: ScenarioView = { ...MANAGEMENT, asOf: '2026-10-31' };
    const reading = readScenario(dataset, cut);
    expect(reading.dataset.vouchers.map((row) => row.id)).toEqual(['v-oct']);
    expect(reading.added.drafts.count).toBe(1);
    // Receivables read `vouchers`, the P&L reads `ledgers`. Both must see one October.
    expect(buildBills(reading.dataset, { asOf: '2026-10-31' }).bills).toHaveLength(1);
    expect(reading.basis).toContain('up to 2026-10-31');
    expect(reading.changed).toBe(true);
  });
});

describe('what a basis is worth', () => {
  it('says which documents it counts and which it refuses', () => {
    const dataset = books([
      sales({ id: 'v-posted' }),
      sales({ id: 'v-draft', number: 'SAL/2026-27/0002', status: 'draft' }),
      sales({ id: 'v-opt', number: 'SAL/2026-27/0003', optional: true }),
      sales({ id: 'v-appr', number: 'SAL/2026-27/0004', status: 'approval' }),
      sales({ id: 'v-challan', number: 'DC/2026-27/0001', type: 'delivery_challan', status: 'draft' }),
    ]);
    expect(scenarioInclusion(dataset.vouchers[0], null)).toBe('books');
    expect(scenarioInclusion(dataset.vouchers[1], null)).toBe('excluded');
    expect(scenarioInclusion(dataset.vouchers[2], null)).toBe('excluded');
    expect(scenarioInclusion(dataset.vouchers[3], MANAGEMENT)).toBe('excluded');
    expect(scenarioInclusion(dataset.vouchers[4], MANAGEMENT)).toBe('excluded');
    expect(scenarioInclusion(dataset.vouchers[4], { ...MANAGEMENT, includeMemorandum: true })).toBe('memo');
    // A posting-class voucher the operator individually told not to post is treated as memorandum.
    expect(
      scenarioInclusion(sales({ id: 'v-np', posting: false }), { ...MANAGEMENT, includeMemorandum: true }),
    ).toBe('memo');
  });

  it('moves cash only when a document actually touches a money ledger', () => {
    const dataset = books([
      sales({ id: 'v-draft', status: 'draft' }),
      sales({
        id: 'v-rct',
        type: 'receipt',
        number: 'RCP/2026-27/0001',
        date: '2026-11-18',
        subtotal: 1180,
        cgst: 0,
        sgst: 0,
        total: 1180,
        paymentMode: 'bank',
        lines: [line({ taxable: 1180, gstRate: 0, ledgerName: 'Bank' })],
        status: 'unposted',
      }),
    ]);
    const delta = scenarioDelta(dataset, MANAGEMENT);
    // The draft sales invoice moves turnover and debtors; the unposted receipt is what moves cash.
    expect(delta.turnover).toBe(1000);
    expect(delta.cash).toBe(1180);
    expect(delta.documents).toBe(2);
  });

  it('names its own consequence', () => {
    expect(scenarioBasis(null)).toBe('Books as posted');
    expect(scenarioBasis({ ...MANAGEMENT, includeDrafts: false, includeOptional: false })).toContain(
      'same documents as the books',
    );
    expect(scenarioBasis(MANAGEMENT)).toBe('Management reading — drafts posted, optional records counted');
    expect(scenarioBasis({ ...MANAGEMENT, includeMemorandum: true, asOf: '2026-10-31' })).toContain(
      'memorandum value shown, up to 2026-10-31',
    );
  });
});

describe('the assumption set a basis carries', () => {
  it('falls back to the house defaults and clamps what a mistyped field produces', () => {
    expect(mergeCashAssumptions(null)).toEqual(DEFAULT_CASH_ASSUMPTIONS);
    expect(mergeCashAssumptions(undefined)).toEqual(DEFAULT_CASH_ASSUMPTIONS);
    expect(mergeCashAssumptions({})).toEqual(DEFAULT_CASH_ASSUMPTIONS);
    const merged = mergeCashAssumptions({
      cash: { receivableLagDays: -4, payableLagDays: 900, badDebtPercent: 150, includeUnbilledOrders: true },
    });
    expect(merged.receivableLagDays).toBe(0);
    expect(merged.payableLagDays).toBe(365);
    expect(merged.badDebtPercent).toBe(100);
    expect(merged.includeUnbilledOrders).toBe(true);
  });

  it('rounds the minimum balance and refuses a non-number', () => {
    expect(mergeCashAssumptions({ cash: { minCashBalance: 1234.567 } }).minCashBalance).toBe(1234.57);
    expect(mergeCashAssumptions({ cash: { minCashBalance: Number.NaN } }).minCashBalance).toBe(0);
  });
});

describe('a saved view whose basis has gone away', () => {
  it('says so instead of quietly re-basing the figures', () => {
    const dataset = books([], [MANAGEMENT]);
    expect(scenarioProblem(dataset, 'sc-mgmt')).toBeNull();
    expect(scenarioProblem(dataset, 'sc-deleted')).toContain('no longer exists');
    expect(scenarioProblem(dataset, BASE_SCENARIO_ID)).toBeNull();
  });
});
