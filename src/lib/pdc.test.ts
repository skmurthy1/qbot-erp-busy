import { describe, expect, it } from 'vitest';
import type { ErpDataset, Voucher } from '@/types/erp';
import {
  LEGAL_TRANSITIONS,
  STALE_AFTER_DAYS,
  canMove,
  dishonourReversal,
  effectiveDateOf,
  isInstrumentPostDated,
  outstandingInstruments,
  pdcRegister,
  pdcSummary,
  stopPayCharge,
  storedStatus,
  transitionProblem,
  withStatus,
} from './pdc';
import { defaultConfig, defaultFeatures, defaultPeriodLock } from '@/lib/dataset';
import { defaultCurrencies } from '@/lib/fx';

function chequeVoucher(patch: Partial<Voucher>): Voucher {
  return {
    id: 'v-1',
    clientId: 'cl-1',
    number: 'RCP/2026-27/0001',
    type: 'receipt',
    date: '2026-11-01',
    partyName: 'Mehta Garments',
    narration: 'Receipt from Mehta Garments',
    lines: [],
    subtotal: 0,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: 24000,
    createdAt: '2026-11-01T10:00:00.000Z',
    paymentMode: 'bank',
    cheque: { number: '004512', date: '2026-12-05' },
    ...patch,
  };
}

function dataset(vouchers: Voucher[]): ErpDataset {
  return {
    units: [],
    attributes: [],
    vouchers,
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
}

describe('pdc register', () => {
  it('collects receipt and payment vouchers carrying cheques with direction', () => {
    const ds = dataset([
      chequeVoucher({ id: 'v-in', cheque: { number: '111', date: '2026-12-05' } }),
      chequeVoucher({
        id: 'v-out',
        number: 'PAY/2026-27/0002',
        type: 'payment',
        partyName: 'Deccan Hardware',
        cheque: { number: '222', date: '2026-12-10' },
      }),
      chequeVoucher({ id: 'v-narrow', type: 'sales' }),
      chequeVoucher({ id: 'v-nocheque', cheque: undefined }),
    ]);
    const rows = pdcRegister(ds, '2026-11-23');
    expect(rows.map((row) => row.voucher.id)).toEqual(['v-in', 'v-out']);
    expect(rows.map((row) => row.direction)).toEqual(['in', 'out']);
    expect(rows[0].daysToDue).toBe(12);
  });

  it('sorts by cheque date and marks future cheques pending and due cheques due', () => {
    const ds = dataset([
      chequeVoucher({ id: 'v-far', cheque: { number: '1', date: '2026-12-20' } }),
      chequeVoucher({ id: 'v-near', cheque: { number: '2', date: '2026-11-20' } }),
    ]);
    const rows = pdcRegister(ds, '2026-11-23');
    expect(rows.map((row) => row.voucher.id)).toEqual(['v-near', 'v-far']);
    expect(rows.map((row) => row.status)).toEqual(['due', 'pending']);
    expect(rows[0].daysToDue).toBe(-3);
  });

  it('lets an explicit bounced or cleared cheque status override the date', () => {
    const ds = dataset([
      chequeVoucher({ id: 'v-bounce', cheque: { number: '3', date: '2026-10-01', status: 'bounced' } }),
      chequeVoucher({ id: 'v-clear', cheque: { number: '4', date: '2026-12-01', status: 'cleared' } }),
    ]);
    const rows = pdcRegister(ds, '2026-11-23');
    expect(rows.map((row) => row.status)).toEqual(['bounced', 'cleared']);
  });

  it('summarises counts and values per status', () => {
    const ds = dataset([
      chequeVoucher({ id: 'v-1', total: 24000, cheque: { number: '1', date: '2026-12-05' } }),
      chequeVoucher({ id: 'v-2', total: 8000, cheque: { number: '2', date: '2026-11-20' } }),
      chequeVoucher({
        id: 'v-3',
        total: 5000,
        cheque: { number: '3', date: '2026-11-01', status: 'bounced' },
      }),
    ]);
    const summary = pdcSummary(ds, '2026-11-23');
    expect(summary.pending).toEqual({ count: 1, value: 24000 });
    expect(summary.due).toEqual({ count: 1, value: 8000 });
    expect(summary.bounced).toEqual({ count: 1, value: 5000 });
    expect(summary.cleared).toEqual({ count: 0, value: 0 });
  });
});

describe('cheque state machine (P-179 / §21.2)', () => {
  it('walks an instrument forward and refuses to move a settled or retired one', () => {
    expect(canMove('pending', 'presented')).toBe(true);
    expect(canMove('presented', 'cleared')).toBe(true);
    expect(canMove('pending', 'cleared')).toBe(true);
    expect(canMove('bounced', 'presented')).toBe(true);
    expect(LEGAL_TRANSITIONS.cleared).toEqual([]);
    expect(LEGAL_TRANSITIONS.cancelled).toEqual([]);
    expect(canMove('cleared', 'bounced')).toBe(false);
    expect(canMove('cancelled', 'pending')).toBe(false);
  });

  it('says why a refused move was refused, in the words the register shows', () => {
    expect(transitionProblem('pending', 'cleared')).toBeNull();
    expect(transitionProblem('pending', 'pending')).toBe('The cheque is already pending.');
    expect(transitionProblem('cleared', 'bounced')).toContain('settled');
    expect(transitionProblem('cancelled', 'pending')).toContain('retired');
    expect(transitionProblem('presented', 'stopped')).toContain('already with the bank');
  });

  it('records who moved the instrument and when, without losing the number (TC-722)', () => {
    const stamped = withStatus(
      { number: '004512', date: '2026-12-05' },
      'bounced',
      '2026-12-06T09:30:00.000Z',
      'Meena',
      { reason: 'Funds insufficient', reasonCode: 'funds-insufficient', bankDate: '2026-12-06' },
    );
    expect(stamped).toMatchObject({
      number: '004512',
      date: '2026-12-05',
      status: 'bounced',
      actedAt: '2026-12-06T09:30:00.000Z',
      actedBy: 'Meena',
      reasonCode: 'funds-insufficient',
      bankDate: '2026-12-06',
    });
  });

  it('defaults an untouched record to pending and keeps an explicit status ahead of the calendar', () => {
    expect(storedStatus(undefined)).toBe('pending');
    expect(storedStatus({ number: '1', date: '2026-01-01' })).toBe('pending');
    expect(storedStatus({ number: '1', date: '2026-01-01', status: 'stopped' })).toBe('stopped');
  });

  it('turns an uncleared cheque stale at 91 days past its date and calls it due before that', () => {
    expect(STALE_AFTER_DAYS).toBe(91);
    const stale = dataset([chequeVoucher({ id: 'v-stale', cheque: { number: '9', date: '2026-08-24' } })]);
    expect(pdcRegister(stale, '2026-11-23')[0].status).toBe('stale');
    const due = dataset([chequeVoucher({ id: 'v-due', cheque: { number: '8', date: '2026-08-25' } })]);
    expect(pdcRegister(due, '2026-11-23')[0].status).toBe('due');
    expect(pdcRegister(due, '2026-11-23')[0].daysPastDate).toBe(90);
  });

  it('orders the printed register by cheque number so it ticks against the book (SPEC-132)', () => {
    const ds = dataset([
      chequeVoucher({ id: 'v-10', cheque: { number: '10', date: '2026-12-20' } }),
      chequeVoucher({ id: 'v-2', cheque: { number: '2', date: '2026-12-01' } }),
      chequeVoucher({ id: 'v-1', cheque: { number: '1', date: '2026-12-30' } }),
    ]);
    expect(pdcRegister(ds, '2026-11-23', { order: 'number' }).map((row) => row.chequeNumber)).toEqual([
      '1',
      '2',
      '10',
    ]);
    expect(pdcRegister(ds, '2026-11-23', { order: 'due' }).map((row) => row.chequeNumber)).toEqual([
      '2',
      '10',
      '1',
    ]);
  });

  it('counts every unsettled instrument as outstanding and only the settled ones as not', () => {
    const ds = dataset([
      chequeVoucher({ id: 'a', total: 1000, cheque: { number: '1', date: '2026-12-01' } }),
      chequeVoucher({ id: 'b', total: 2000, cheque: { number: '2', date: '2026-11-01' } }),
      chequeVoucher({ id: 'c', total: 400, cheque: { number: '3', date: '2026-06-01' } }),
      chequeVoucher({ id: 'd', total: 300, cheque: { number: '4', date: '2026-08-01', status: 'stopped' } }),
      chequeVoucher({ id: 'e', total: 9000, cheque: { number: '5', date: '2026-10-01', status: 'cleared' } }),
      chequeVoucher({ id: 'f', total: 700, cheque: { number: '6', date: '2026-09-01', status: 'bounced' } }),
    ]);
    const summary = pdcSummary(ds, '2026-11-23');
    expect(summary.stale).toEqual({ count: 1, value: 400 });
    expect(outstandingInstruments(summary)).toEqual({ count: 4, value: 3700 });
    expect(
      pdcRegister(ds, '2026-11-23', { outstandingOnly: true })
        .map((row) => row.voucher.id)
        .sort(),
    ).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('instrument journals (§21.4, P-062, P-063)', () => {
  it('restores the exact receivable when a customer cheque bounces', () => {
    const journal = dishonourReversal(
      chequeVoucher({ id: 'v-b', cheque: { number: '500', date: '2026-11-10', status: 'bounced' } }),
    );
    expect(journal).toEqual({
      debit: 'Mehta Garments',
      credit: 'Bank',
      amount: 24000,
      narration: 'Cheque 500 returned by Bank — receivable restored',
    });
  });

  it('puts a supplier cheque back on the payable when it is returned unpaid', () => {
    const journal = dishonourReversal(
      chequeVoucher({
        id: 'v-p',
        type: 'payment',
        partyName: 'Deccan Hardware',
        paymentMode: 'cash',
        cheque: { number: '777', date: '2026-11-10', status: 'bounced' },
      }),
    );
    expect(journal?.debit).toBe('Cash');
    expect(journal?.credit).toBe('Deccan Hardware');
  });

  it('raises nothing for an instrument that has not bounced or already carries its reversal', () => {
    expect(dishonourReversal(chequeVoucher({ cheque: { number: '1', date: '2026-12-01' } }))).toBeNull();
    expect(
      dishonourReversal(
        chequeVoucher({
          cheque: { number: '1', date: '2026-12-01', status: 'bounced', reversalVoucherId: 'v-x' },
        }),
      ),
    ).toBeNull();
  });

  it('posts only the bank fee for a stop-pay and leaves the instrument outstanding', () => {
    expect(stopPayCharge(150)).toMatchObject({ debit: 'Bank Charges', credit: 'Bank', amount: 150 });
    expect(stopPayCharge(0)).toBeNull();
  });

  it('reads the effective date only when it runs ahead of the entry date (P-063)', () => {
    expect(effectiveDateOf({ date: '2026-11-01' })).toBe('2026-11-01');
    expect(effectiveDateOf({ date: '2026-11-01', effectiveDate: '2026-11-20' })).toBe('2026-11-20');
    expect(effectiveDateOf({ date: '2026-11-01', effectiveDate: '2026-10-10' })).toBe('2026-11-01');
  });

  it('derives the post-dated flag from a future cheque or a future effective date (P-063)', () => {
    expect(isInstrumentPostDated({ date: '2026-11-01', cheque: { number: '1', date: '2026-12-05' } })).toBe(true);
    expect(isInstrumentPostDated({ date: '2026-11-01', effectiveDate: '2026-12-05' })).toBe(true);
    expect(isInstrumentPostDated({ date: '2026-11-01', cheque: { number: '1', date: '2026-10-05' } })).toBe(false);
    expect(isInstrumentPostDated({ date: '2026-11-01' })).toBe(false);
  });
});
