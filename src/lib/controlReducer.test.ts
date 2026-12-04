import { describe, expect, it } from 'vitest';
import { reducer } from '@/state/reducer';
import { createSeedState } from '@/services/seed';
import { emptyDataset } from '@/lib/dataset';
import { budgetGate, pendingBudgetRequests } from '@/lib/budgets';
import { conductSummary } from '@/lib/conduct';
import { requisitionValue } from '@/lib/requisitions';
import type {
  Budget,
  BudgetControl,
  ErpDataset,
  ErpOrder,
  PurchaseRequisition,
  Voucher,
} from '@/types/erp';
import type { ISODate } from '@/types/admin';

const TODAY = '2026-11-25';
const FY_FROM = '2026-04-01';
const FY_TO = '2027-03-31';
const RENT = 'Office rent';

/**
 * These cases go through `reducer()` rather than the library because the store is where the control
 * actually lives: a screen can be patched out, but an entry that crosses a released limit still has
 * to be held, and an indent still cannot approve itself.
 */
function studio(budgets: Budget[] = [], vouchers: Voucher[] = []): { state: ReturnType<typeof createSeedState>; clientId: string } {
  const seed = createSeedState(TODAY);
  const client = seed.clients[0];
  const dataset: ErpDataset = {
    ...emptyDataset(TODAY),
    accounts: [
      { id: 'acc-rent', name: RENT, group: 'expense', openingBalance: 0, openingType: 'dr' },
      { id: 'acc-bank', name: 'Bank', group: 'bank', openingBalance: 0, openingType: 'dr' },
    ],
    costCentres: [{ id: 'cc-admin', name: 'Admin' }],
    budgets,
    vouchers,
    ledgers: [],
    requisitions: [],
    orders: [],
  };
  return {
    state: { ...seed, erpData: { ...seed.erpData, [client.id]: dataset } },
    clientId: client.id,
  };
}

const dataOf = (state: ReturnType<typeof createSeedState>, clientId: string) => state.erpData[clientId];

function bill(id: string, amount: number, over: Partial<Voucher> = {}): Voucher {
  return {
    id,
    clientId: 'cl-1',
    number: `JV/2026-27/${id}`,
    type: 'journal',
    date: '2026-11-10' as ISODate,
    partyName: 'Landlord',
    lines: [
      { ledgerName: RENT, taxable: amount, gstRate: 0 },
      { ledgerName: 'Bank', taxable: amount, gstRate: 0 },
    ],
    subtotal: amount,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: amount,
    createdAt: '2026-11-10T09:00:00.000Z',
    status: 'posted',
    ...over,
  };
}

function rentBudget(limit: number, control: BudgetControl = 'warn', over: Partial<Budget> = {}): Budget {
  return {
    id: `bud-rent-${control}-${limit}`,
    name: 'Office rent FY27',
    from: FY_FROM,
    to: FY_TO,
    ledgerName: RENT,
    limit,
    alertPercent: 80,
    control,
    status: 'approved',
    ...over,
  };
}

function indent(over: Partial<PurchaseRequisition> = {}): PurchaseRequisition {
  const lines = [
    { description: 'Denim jeans', quantity: 12, estRate: 1450 },
    { description: 'Cotton shirts', quantity: 24, estRate: 430 },
  ];
  return {
    id: 'req-1',
    clientId: 'cl-1',
    number: '',
    date: '2026-11-20' as ISODate,
    raisedBy: 'Ravi Kumar',
    reason: 'Wholesale commitment to Saanvi Stationers.',
    lines,
    estimatedValue: requisitionValue(lines),
    status: 'draft',
    createdAt: '2026-11-20T10:00:00.000Z',
    ...over,
  };
}

function order(over: Partial<ErpOrder> = {}): ErpOrder {
  return {
    id: 'ord-1',
    clientId: 'cl-1',
    kind: 'purchase_order',
    number: 'PO/2026-27/0009',
    date: '2026-11-24' as ISODate,
    partyName: 'Rajesh Fabric Mills',
    lines: [{ ledgerName: 'Cotton shirts', taxable: 10320, gstRate: 5 }],
    total: 10836,
    status: 'open',
    createdAt: '2026-11-24T09:00:00.000Z',
    ...over,
  };
}

const postRent = (amount: number) => bill(`v-${amount}`, amount);

describe('the budget control binds the store (P-185)', () => {
  it('saves a warn overrun and leaves it posted with the breach on the trail', () => {
    const { state, clientId } = studio([rentBudget(10000, 'warn')]);
    const next = reducer(state, {
      type: 'voucher/create',
      clientId,
      voucher: postRent(12000),
      entries: [],
      actor: 'Ravi Kumar',
    });
    const dataset = dataOf(next, clientId);
    expect(dataset.vouchers).toHaveLength(1);
    expect(dataset.vouchers[0].status).toBe('posted');
    expect(dataset.vouchers[0].approval).toBeUndefined();
    expect(dataset.audit[0].detail).toMatch(/Over budget: Office rent FY27 ₹12000 of ₹10000 \(\+₹2000\)/);
  });

  it('sends an approve overrun into the maker-checker queue instead of the books', () => {
    const { state, clientId } = studio([rentBudget(10000, 'approve')]);
    const dataset = dataOf(
      reducer(state, { type: 'voucher/create', clientId, voucher: postRent(12000), entries: [], actor: 'Ravi Kumar' }),
      clientId,
    );
    expect(dataset.vouchers).toHaveLength(1);
    expect(dataset.vouchers[0]).toMatchObject({ status: 'approval' });
    expect(dataset.vouchers[0].approval).toMatchObject({
      requestedBy: 'Ravi Kumar',
      comment: 'Over budget: Office rent FY27 ₹12000 of ₹10000 (+₹2000)',
    });
  });

  it('refuses to write a block overrun at all', () => {
    const { state, clientId } = studio([rentBudget(10000, 'block')]);
    const next = reducer(state, {
      type: 'voucher/create',
      clientId,
      voucher: postRent(12000),
      entries: [],
      actor: 'Ravi Kumar',
    });
    expect(dataOf(next, clientId).vouchers).toHaveLength(0);
    expect(dataOf(next, clientId).audit).toHaveLength(0);
  });

  it('leaves an entry inside the limit completely alone', () => {
    const { state, clientId } = studio([rentBudget(10000, 'block')]);
    const dataset = dataOf(
      reducer(state, { type: 'voucher/create', clientId, voucher: postRent(9000), entries: [], actor: 'Ravi Kumar' }),
      clientId,
    );
    expect(dataset.vouchers[0].status).toBe('posted');
    // The meter still reads the tightest binding budget, which is what the entry screen shows.
    expect(budgetGate(dataset, { date: '2026-11-11', amount: 500, ledgerName: RENT })).toMatchObject({
      verdict: 'ok',
      mode: 'block',
    });
  });

  it('binds nothing while a budget is still a request', () => {
    const { state, clientId } = studio([rentBudget(1000, 'block', { status: 'proposed' })]);
    const dataset = dataOf(
      reducer(state, { type: 'voucher/create', clientId, voucher: postRent(9000), entries: [], actor: 'Ravi Kumar' }),
      clientId,
    );
    expect(dataset.vouchers).toHaveLength(1);
    expect(budgetGate(dataset, { date: '2026-11-11', amount: 9000, ledgerName: RENT }).message).toBe(
      'No released budget covers this entry.',
    );
  });
});

describe('an alteration is re-tested, not double counted (P-185)', () => {
  const seededAlter = () => {
    const { state, clientId } = studio([rentBudget(10000, 'block')]);
    // Posted first, so the alteration is measured against a book that already holds it.
    const booked = reducer(state, {
      type: 'voucher/create',
      clientId,
      voucher: postRent(9000),
      entries: [],
      actor: 'Ravi Kumar',
    });
    return { state: booked, clientId };
  };

  it('lets a hard-block entry be re-saved at the same amount', () => {
    const { state, clientId } = seededAlter();
    const before = state.erpData[clientId].vouchers[0];
    const next = reducer(state, {
      type: 'voucher/alter',
      clientId,
      voucher: { ...before, partyName: 'Landlord Trust', status: 'posted' },
      actor: 'Ravi Kumar',
      reason: 'Party name misspelt on the bill.',
    });
    const altered = dataOf(next, clientId).vouchers[0];
    expect(altered).toMatchObject({
      partyName: 'Landlord Trust',
      status: 'posted',
      alterReason: 'Party name misspelt on the bill.',
    });
    // Without backing the entry's own postings out, this save would project 18,000 against 10,000.
    expect(altered.history?.slice(-1)[0]).toMatchObject({ action: 'altered' });
  });

  it('refuses to grow an entry past a block limit', () => {
    const { state, clientId } = seededAlter();
    const before = state.erpData[clientId].vouchers[0];
    const grown: Voucher = {
      ...before,
      lines: [
        { ledgerName: RENT, taxable: 11000, gstRate: 0 },
        { ledgerName: 'Bank', taxable: 11000, gstRate: 0 },
      ],
      subtotal: 11000,
      total: 11000,
    };
    const next = reducer(state, { type: 'voucher/alter', clientId, voucher: grown, actor: 'Ravi Kumar' });
    expect(next.erpData[clientId]).toBe(state.erpData[clientId]);
  });
});

describe('the alteration reason is on the record (UI-353 / P-105)', () => {
  const alterTo = (reason?: string) => {
    const { state, clientId } = studio();
    const posted = reducer(state, {
      type: 'voucher/create',
      clientId,
      voucher: postRent(5000),
      entries: [],
      actor: 'Ravi Kumar',
    });
    const before = posted.erpData[clientId].vouchers[0];
    const altered = reducer(posted, {
      type: 'voucher/alter',
      clientId,
      voucher: { ...before, total: 5400, status: 'posted' },
      actor: 'Ravi Kumar',
      ...(reason ? { reason } : {}),
    });
    return { altered, clientId, voucher: altered.erpData[clientId].vouchers[0] };
  };
  it('stores the sentence and repeats it in the trail', () => {
    const { voucher, altered, clientId } = alterTo('Price typed as 1,200 instead of 2,100.');
    expect(voucher.alterReason).toBe('Price typed as 1,200 instead of 2,100.');
    expect(voucher.history?.slice(-1)[0].detail).toContain('reason: Price typed as 1,200');
    expect(altered.erpData[clientId].audit[0]).toMatchObject({
      action: 'Voucher altered',
      detail: expect.stringContaining('Price typed as 1,200'),
    });
    const row = conductSummary(altered.erpData[clientId], { from: FY_FROM, to: FY_TO })[0];
    expect(row).toMatchObject({ actor: 'Ravi Kumar', alterations: 1, reasonsRecorded: 1, reasonGaps: 0 });
    // The after-hours flag depends on when the suite runs; it is not a conduct finding here.
    expect(row.flags.filter((flag) => !flag.includes('outside working hours'))).toEqual([]);
  });

  it('counts an unexplained change against the operator instead of hiding it', () => {
    const { altered, clientId, voucher } = alterTo();
    expect(voucher.alterReason).toBeUndefined();
    const row = conductSummary(altered.erpData[clientId], { from: FY_FROM, to: FY_TO })[0];
    expect(row).toMatchObject({ alterations: 1, reasonGaps: 1 });
    expect(row.flags).toContain('1 change with no reason on file (UI-353)');
  });

  it('keeps the reason a submission does not touch the money', () => {
    const { state, clientId } = studio();
    const posted = reducer(state, {
      type: 'voucher/create',
      clientId,
      voucher: { ...postRent(5000), status: 'draft' },
      entries: [],
      actor: 'Ravi Kumar',
    });
    const first = reducer(posted, {
      type: 'voucher/alter',
      clientId,
      voucher: { ...posted.erpData[clientId].vouchers[0], total: 5400, status: 'draft' },
      actor: 'Ravi Kumar',
      reason: 'Freight was left out.',
    });
    const held = reducer(first, {
      type: 'voucher/alter',
      clientId,
      voucher: { ...first.erpData[clientId].vouchers[0], status: 'approval' },
      actor: 'Ravi Kumar',
      submission: true,
    });
    const voucher = held.erpData[clientId].vouchers[0];
    expect(voucher.alterReason).toBe('Freight was left out.');
    expect(voucher.history?.slice(-1)[0]).toMatchObject({ action: 'submitted' });
    const row = conductSummary(held.erpData[clientId], { from: FY_FROM, to: FY_TO })[0];
    // Submitting is a queue move: it must not read as a second edit of the books.
    expect(row).toMatchObject({ submissions: 1, alterations: 1, netChanges: 1 });
    expect(held.erpData[clientId].audit[0].action).toBe('Voucher submitted');
  });
});

describe('the budget request and release flow (P-185)', () => {
  it('asks first and binds only after a release', () => {
    const { state, clientId } = studio();
    const requested = reducer(state, {
      type: 'budget/request',
      clientId,
      budget: { ...rentBudget(40000, 'approve'), id: 'bud-new', status: 'proposed' },
      limit: 40000,
      note: 'Rent rises with the new lease.',
      actor: 'Ravi Kumar',
    });
    const dataset = dataOf(requested, clientId);
    const budget = dataset.budgets[0];
    expect(budget).toMatchObject({
      status: 'proposed',
      limit: 40000,
      control: 'approve',
      requestedBy: 'Ravi Kumar',
    });
    const queue = pendingBudgetRequests(dataset, TODAY);
    expect(queue[0]).toMatchObject({ kind: 'new', askLimit: 40000, currentLimit: 0, requestedBy: 'Ravi Kumar' });

    const released = reducer(requested, {
      type: 'budget/decide',
      clientId,
      budgetId: budget.id,
      decision: 'approved',
      note: 'Agreed with the landlord revision.',
      actor: 'Owner',
    });
    const live = dataOf(released, clientId).budgets[0];
    expect(live).toMatchObject({ status: 'approved', decidedBy: 'Owner', decisionNote: 'Agreed with the landlord revision.' });
    expect(pendingBudgetRequests(dataOf(released, clientId), TODAY)).toEqual([]);
    expect(budgetGate(dataOf(released, clientId), { date: '2026-11-12', amount: 45000, ledgerName: RENT })).toMatchObject({
      verdict: 'approval',
      mode: 'approve',
    });
  });

  it('refuses a request with no scope, no limit or no name', () => {
    const base = studio();
    const refusals = [
      { limit: 40000, budget: { ...rentBudget(40000), ledgerName: undefined, id: 'bud-x' } },
      { limit: 0, budget: rentBudget(0) },
      { limit: 40000, budget: { ...rentBudget(40000), name: '  ', id: 'bud-y' } },
    ];
    for (const patch of refusals) {
      expect(reducer(base.state, { type: 'budget/request', clientId: base.clientId, actor: 'Ravi Kumar', ...patch }).erpData[base.clientId]).toBe(
        base.state.erpData[base.clientId],
      );
    }
  });

  it('keeps the old ceiling in force while a revision waits', () => {
    const live = rentBudget(10000, 'approve', { id: 'bud-live' });
    const { state, clientId } = studio([live]);
    const requested = reducer(state, {
      type: 'budget/request',
      clientId,
      budgetId: live.id,
      limit: 25000,
      control: 'warn',
      note: 'Two more floors added.',
      actor: 'Ravi Kumar',
    });
    const dataset = dataOf(requested, clientId);
    expect(dataset.budgets[0]).toMatchObject({ limit: 10000, status: 'approved', control: 'approve' });
    expect(dataset.budgets[0].proposed).toMatchObject({ limit: 25000, control: 'warn', requestedBy: 'Ravi Kumar' });
    // Still binding at the old number — a request is not a decision.
    expect(budgetGate(dataset, { date: '2026-11-13', amount: 12000, ledgerName: RENT })).toMatchObject({
      verdict: 'approval',
      mode: 'approve',
    });
    const row = pendingBudgetRequests(dataset, TODAY)[0];
    expect(row).toMatchObject({ kind: 'revision', askLimit: 25000, currentLimit: 10000, delta: 15000, askControl: 'warn' });

    const again = reducer(requested, {
      type: 'budget/request',
      clientId,
      budgetId: live.id,
      limit: 30000,
      actor: 'Meena Iyer',
    });
    // One revision at a time, or the approver releases the wrong number.
    expect(again.erpData[clientId]).toBe(dataset);
  });

  it('honours a rejection by leaving the live limit untouched', () => {
    const live = rentBudget(10000, 'approve', { id: 'bud-rej' });
    const { state, clientId } = studio([live]);
    const requested = reducer(state, {
      type: 'budget/request',
      clientId,
      budgetId: live.id,
      limit: 25000,
      actor: 'Ravi Kumar',
    });
    const rejected = reducer(requested, {
      type: 'budget/decide',
      clientId,
      budgetId: live.id,
      decision: 'rejected',
      note: 'No headroom this quarter.',
      actor: 'Owner',
    });
    expect(dataOf(rejected, clientId).budgets[0]).toMatchObject({
      limit: 10000,
      status: 'approved',
      control: 'approve',
      proposed: undefined,
      decidedBy: 'Owner',
    });
    expect(dataOf(rejected, clientId).audit[0].action).toBe('Budget request rejected');
  });

  it('has nothing to decide on a budget nobody asked about', () => {
    const live = rentBudget(10000, 'warn', { id: 'bud-calm' });
    const { state, clientId } = studio([live]);
    const next = reducer(state, {
      type: 'budget/decide',
      clientId,
      budgetId: live.id,
      decision: 'approved',
      actor: 'Owner',
    });
    expect(next.erpData[clientId]).toBe(state.erpData[clientId]);
  });
});

describe('the requisition register (P-054)', () => {
  const saved = () => {
    const { state, clientId } = studio();
    const next = reducer(state, { type: 'requisition/save', clientId, requisition: indent(), actor: 'Ravi Kumar' });
    return { next, clientId, row: next.erpData[clientId].requisitions[0] };
  };

  it('numbers the indent and prices it from the estimates', () => {
    const { clientId, next, row } = saved();
    expect(row).toMatchObject({ number: 'REQ/2026-27/0001', status: 'draft', estimatedValue: 27720 });
    expect(dataOf(next, clientId).audit[0]).toMatchObject({
      action: 'Requisition created',
      entity: 'REQ/2026-27/0001 · Ravi Kumar',
    });
    const second = reducer(next, {
      type: 'requisition/save',
      clientId,
      requisition: indent({ id: 'req-2' }),
      actor: 'Meena Iyer',
    });
    expect(second.erpData[clientId].requisitions[1].number).toBe('REQ/2026-27/0002');
  });

  it('will not file an indent with nothing on it', () => {
    const { state, clientId } = studio();
    const next = reducer(state, {
      type: 'requisition/save',
      clientId,
      requisition: indent({ lines: [{ description: '   ', quantity: 4 }] }),
      actor: 'Ravi Kumar',
    });
    expect(next.erpData[clientId]).toBe(state.erpData[clientId]);
  });

  it('moves a draft to pending and keeps the raiser separate from the decider', () => {
    const { clientId, next } = saved();
    const submitted = reducer(next, {
      type: 'requisition/status',
      clientId,
      requisitionId: 'req-1',
      status: 'pending',
      actor: 'Ravi Kumar',
    });
    expect(submitted.erpData[clientId].requisitions[0]).toMatchObject({
      status: 'pending',
      approval: { requestedBy: 'Ravi Kumar' },
    });
    const self = reducer(submitted, {
      type: 'requisition/status',
      clientId,
      requisitionId: 'req-1',
      status: 'approved',
      actor: 'Ravi Kumar',
    });
    // §17.3 in the store, not just on the button.
    expect(self.erpData[clientId]).toBe(submitted.erpData[clientId]);
    const approved = reducer(submitted, {
      type: 'requisition/status',
      clientId,
      requisitionId: 'req-1',
      status: 'approved',
      comment: 'Prices check out against the rate card.',
      actor: 'Owner',
    });
    const row = approved.erpData[clientId].requisitions[0];
    expect(row.status).toBe('approved');
    expect(row.approval).toMatchObject({ decidedBy: 'Owner', decision: 'approved' });
    expect(approved.erpData[clientId].audit[0].action).toBe('Requisition approved');
  });

  it('refuses a jump from draft straight to approved', () => {
    const { clientId, next } = saved();
    const jumped = reducer(next, {
      type: 'requisition/status',
      clientId,
      requisitionId: 'req-1',
      status: 'approved',
      actor: 'Owner',
    });
    expect(jumped.erpData[clientId]).toBe(next.erpData[clientId]);
  });

  it('raises the order only against an approved indent and links both documents', () => {
    const { clientId, next } = saved();
    const pending = reducer(next, {
      type: 'requisition/status',
      clientId,
      requisitionId: 'req-1',
      status: 'pending',
      actor: 'Ravi Kumar',
    });
    const early = reducer(pending, {
      type: 'requisition/convert',
      clientId,
      requisitionId: 'req-1',
      order: order(),
      actor: 'Owner',
    });
    expect(early.erpData[clientId]).toBe(pending.erpData[clientId]);
    const approved = reducer(pending, {
      type: 'requisition/status',
      clientId,
      requisitionId: 'req-1',
      status: 'approved',
      actor: 'Owner',
    });
    const converted = reducer(approved, {
      type: 'requisition/convert',
      clientId,
      requisitionId: 'req-1',
      order: order(),
      actor: 'Owner',
    });
    const dataset = converted.erpData[clientId];
    expect(dataset.orders[0]).toMatchObject({ id: 'ord-1', number: 'PO/2026-27/0009', clientId });
    expect(dataset.requisitions[0]).toMatchObject({
      status: 'ordered',
      orderId: 'ord-1',
      orderNumber: 'PO/2026-27/0009',
    });
    expect(dataset.audit[0].action).toBe('Requisition converted');
  });

  it('throws away a draft but never an answered request', () => {
    const { clientId, next } = saved();
    const other = reducer(next, {
      type: 'requisition/status',
      clientId,
      requisitionId: 'req-1',
      status: 'pending',
      actor: 'Ravi Kumar',
    });
    expect(reducer(other, { type: 'requisition/delete', clientId, requisitionId: 'req-1' }).erpData[clientId]).toBe(
      other.erpData[clientId],
    );
    const dropped = reducer(next, { type: 'requisition/delete', clientId, requisitionId: 'req-1' });
    expect(dropped.erpData[clientId].requisitions).toEqual([]);
    expect(dropped.erpData[clientId].audit[0].action).toBe('Requisition deleted');
  });
});
