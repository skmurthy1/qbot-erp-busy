import { describe, expect, it } from 'vitest';
import { reducer } from '@/state/reducer';
import { createSeedState } from '@/services/seed';
import { emptyDataset } from '@/lib/dataset';
import { voucherToLedgerEntries } from '@/lib/gst';
import {
  classLineFor,
  classesFor,
  normalizeVoucherClass,
  voucherClassErrors,
  voucherClassRefusal,
  voucherClassUsage,
} from '@/lib/voucherClasses';
import type { ErpDataset, LedgerAccount, Voucher, VoucherClass } from '@/types/erp';
import type { ISODate } from '@/types/admin';

/**
 * P-071 — a desk with a name.
 *
 * A voucher class is only worth keeping if it actually restricts something: the entry screen
 * may offer the class's types, but the guarantee has to hold in the store, where a save cannot
 * be talked out of the rule by whichever screen dispatched it. These cases pin both halves.
 */

const TODAY = '2026-11-25' as ISODate;
const NOW = '2026-11-25T09:00:00.000Z';

const accounts: LedgerAccount[] = [
  { id: 'acc-cash', name: 'Cash', group: 'cash', openingBalance: 0, openingType: 'dr' },
  { id: 'acc-bank', name: 'Bank', group: 'bank', openingBalance: 0, openingType: 'dr' },
  { id: 'acc-rent', name: 'Office rent', group: 'expense', openingBalance: 0, openingType: 'dr' },
];

const deskClass: VoucherClass = {
  id: 'vcl-cash',
  name: 'Cash counter',
  note: 'Shop assistant',
  lines: [
    { voucherType: 'contra', debitLedger: 'Bank', creditLedger: 'Cash' },
    { voucherType: 'journal', debitLedger: 'Office rent', creditLedger: 'Cash' },
  ],
};

function journal(classId: string | undefined, dr = 'Office rent', cr = 'Cash', over: Partial<Voucher> = {}): Voucher {
  return {
    id: 'v-journal',
    clientId: 'cl-1',
    number: 'JV/2026-27/0001',
    type: 'journal',
    date: TODAY,
    partyName: dr,
    lines: [
      { ledgerName: dr, taxable: 5000, gstRate: 0 },
      { ledgerName: cr, taxable: 5000, gstRate: 0 },
    ],
    subtotal: 5000,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: 5000,
    createdAt: NOW,
    status: 'posted',
    ...(classId ? { voucherClass: classId } : {}),
    ...over,
  };
}

function books(vouchers: Voucher[] = [], voucherClasses: VoucherClass[] = []): ErpDataset {
  return {
    ...emptyDataset(TODAY),
    accounts,
    ledgers: [],
    vouchers,
    voucherClasses,
  };
}

function store(dataset: ErpDataset) {
  const seed = createSeedState(TODAY);
  const clientId = seed.clients[0]!.id;
  return {
    clientId,
    state: { ...seed, erpData: { ...seed.erpData, [clientId]: dataset } },
  };
}

const dataOf = (state: ReturnType<typeof createSeedState>, clientId: string) => state.erpData[clientId]!;

describe('what a class may hold', () => {
  it('trims the name, the note and every head before storing', () => {
    const normalized = normalizeVoucherClass({
      id: 'vcl-1',
      name: '  Cash counter  ',
      note: '  Shop assistant  ',
      lines: [
        { voucherType: 'contra', debitLedger: ' Bank ', creditLedger: ' Cash ', narration: ' Night deposit ' },
      ],
    });
    expect(normalized.name).toBe('Cash counter');
    expect(normalized.note).toBe('Shop assistant');
    expect(normalized.lines[0]).toEqual({
      voucherType: 'contra',
      debitLedger: 'Bank',
      creditLedger: 'Cash',
      narration: 'Night deposit',
    });
  });

  it('refuses a class with no name, no types, or a name another class already holds', () => {
    const unnamed: VoucherClass = { ...deskClass, name: '   ' };
    expect(voucherClassErrors(unnamed, { accounts, classes: [] })).toContain(
      'Give the class a name — a voucher keyed under it is stamped with that name.',
    );
    const empty: VoucherClass = { ...deskClass, id: 'vcl-2', name: 'Empty', lines: [] };
    expect(voucherClassErrors(empty, { accounts, classes: [deskClass] })).toContain(
      'A class needs at least one voucher type, or it restricts nothing.',
    );
    const twin: VoucherClass = { ...deskClass, id: 'vcl-3', name: ' cash COUNTER ' };
    expect(voucherClassErrors(twin, { accounts, classes: [deskClass] })[0]).toContain(
      'already exists',
    );
  });

  it('refuses the types whose entry the engine computes rather than the operator', () => {
    const sales: VoucherClass = {
      id: 'vcl-4',
      name: 'Billing',
      lines: [{ voucherType: 'sales', debitLedger: 'Cash', creditLedger: 'Cash' }],
    };
    const errors = voucherClassErrors(sales, { accounts, classes: [] });
    expect(errors[0]).toContain('Classes cover contra, journal and the expense report');
    expect(errors.some((message) => message.includes('cannot debit and credit'))).toBe(true);
  });

  it('refuses a repeated type, one head on both sides, and a head the company does not own', () => {
    const messy: VoucherClass = {
      id: 'vcl-5',
      name: 'Messy',
      lines: [
        { voucherType: 'journal', debitLedger: 'Office rent', creditLedger: 'Office rent' },
        { voucherType: 'journal', debitLedger: 'Ghost ledger', creditLedger: 'Cash' },
      ],
    };
    const errors = voucherClassErrors(messy, { accounts, classes: [] });
    expect(errors.some((message) => message.includes('cannot debit and credit Office rent'))).toBe(true);
    expect(errors.some((message) => message.includes('Journal is listed twice'))).toBe(true);
    expect(errors.some((message) => message.includes('Ghost ledger'))).toBe(true);
  });

  it('offers only the classes that cover the type being keyed', () => {
    const contraOnly: VoucherClass = {
      id: 'vcl-6',
      name: 'Deposits',
      lines: [{ voucherType: 'contra', debitLedger: 'Bank', creditLedger: 'Cash' }],
    };
    expect(classesFor([deskClass, contraOnly], 'contra').map((klass) => klass.id)).toEqual([
      'vcl-cash',
      'vcl-6',
    ]);
    expect(classesFor([deskClass, contraOnly], 'expense_report')).toEqual([]);
    expect(classLineFor(deskClass, 'journal')?.debitLedger).toBe('Office rent');
  });
});

describe('the store holds a voucher to its class', () => {
  it('accepts a journal inside the class, posting on the heads it locks', () => {
    const voucher = journal('vcl-cash');
    expect(voucherClassRefusal(deskClass, voucher, voucherToLedgerEntries(voucher))).toBeNull();
  });

  it('reads the contra the right way round — Credit is “From”, Debit is “To”', () => {
    const contra: Voucher = {
      ...journal('vcl-cash'),
      id: 'v-contra',
      type: 'contra',
      lines: [
        { ledgerName: 'Cash', taxable: 2000, gstRate: 0 },
        { ledgerName: 'Bank', taxable: 2000, gstRate: 0 },
      ],
    };
    expect(voucherClassRefusal(deskClass, contra, voucherToLedgerEntries(contra))).toBeNull();
  });

  it('refuses the type, the debit head and the credit head when they fall outside', () => {
    const sales: Voucher = { ...journal('vcl-cash'), id: 'v-sale', type: 'sales' };
    expect(voucherClassRefusal(deskClass, sales, [])).toBe('class-type');

    const offDebit = journal('vcl-cash', 'Bank', 'Cash');
    expect(voucherClassRefusal(deskClass, offDebit, voucherToLedgerEntries(offDebit))).toBe(
      'class-debit',
    );

    const offCredit = journal('vcl-cash', 'Office rent', 'Bank');
    expect(voucherClassRefusal(deskClass, offCredit, voucherToLedgerEntries(offCredit))).toBe(
      'class-credit',
    );

    expect(voucherClassRefusal(undefined, journal('vcl-cash'), [])).toBe('class-missing');
  });

  it('lets a draft or an optional voucher through, because it posts no heads to check', () => {
    const draft = journal('vcl-cash', 'Bank', 'Cash', { posting: false });
    expect(voucherClassRefusal(deskClass, draft, [])).toBeNull();
    const optional = journal('vcl-cash', 'Bank', 'Cash', { optional: true });
    expect(voucherClassRefusal(deskClass, optional, [])).toBeNull();
  });
});

describe('the class in the store', () => {
  it('saves a valid class and records who did it', () => {
    const { state, clientId } = store(books([], []));
    const next = reducer(state, {
      type: 'voucherClass/save',
      clientId,
      klass: deskClass,
      actor: 'Owner',
    });
    const data = dataOf(next, clientId);
    expect(data.voucherClasses?.map((klass) => klass.name)).toEqual(['Cash counter']);
    expect(data.audit[0]?.action).toBe('Voucher class created');
    expect(data.audit[0]?.detail).toContain('Contra Dr Bank · Cr Cash');
  });

  it('writes nothing when the dialog rules fail', () => {
    const { state, clientId } = store(books([], []));
    const broken: VoucherClass = {
      ...deskClass,
      lines: [{ voucherType: 'sales', debitLedger: 'Cash', creditLedger: 'Bank' }],
    };
    const next = reducer(state, { type: 'voucherClass/save', clientId, klass: broken });
    expect(next).toBe(state);
  });

  it('deletes a class nobody has used and keeps one that vouchers point at', () => {
    const unused = store(books([], [deskClass]));
    const removed = reducer(unused.state, {
      type: 'voucherClass/delete',
      clientId: unused.clientId,
      id: deskClass.id,
    });
    expect(dataOf(removed, unused.clientId).voucherClasses).toEqual([]);

    const used = store(books([journal('vcl-cash')], [deskClass]));
    expect(voucherClassUsage(dataOf(used.state, used.clientId), deskClass.id)).toBe(1);
    const kept = reducer(used.state, {
      type: 'voucherClass/delete',
      clientId: used.clientId,
      id: deskClass.id,
    });
    expect(kept).toBe(used.state);
  });

  it('posts a class voucher only when the type and the heads sit inside the class', () => {
    const { state, clientId } = store(books([], [deskClass]));
    const voucher = journal('vcl-cash');
    const inside = reducer(state, {
      type: 'voucher/create',
      clientId,
      voucher,
      entries: voucherToLedgerEntries(voucher),
      actor: 'Shop assistant',
    });
    expect(dataOf(inside, clientId).vouchers.map((row) => row.id)).toContain('v-journal');

    const outsideType = { ...journal('vcl-cash'), id: 'v-sale', type: 'sales' as const };
    const refusedType = reducer(state, {
      type: 'voucher/create',
      clientId,
      voucher: outsideType,
      entries: [],
      actor: 'Shop assistant',
    });
    expect(refusedType).toBe(state);

    const offHeads = journal('vcl-cash', 'Bank', 'Cash');
    const refusedHeads = reducer(state, {
      type: 'voucher/create',
      clientId,
      voucher: offHeads,
      entries: voucherToLedgerEntries(offHeads),
      actor: 'Shop assistant',
    });
    expect(refusedHeads).toBe(state);
  });

  it('keeps a class voucher with no class at all on the ordinary path', () => {
    const { state, clientId } = store(books([], []));
    const voucher = journal(undefined);
    const next = reducer(state, {
      type: 'voucher/create',
      clientId,
      voucher,
      entries: voucherToLedgerEntries(voucher),
      actor: 'Owner',
    });
    expect(dataOf(next, clientId).vouchers).toHaveLength(1);
  });

  it('counts only live vouchers as usage', () => {
    const deleted = { ...journal('vcl-cash'), id: 'v-gone', deleted: true };
    const dataset = books([deleted], [deskClass]);
    expect(voucherClassUsage(dataset, deskClass.id)).toBe(0);
  });
});
