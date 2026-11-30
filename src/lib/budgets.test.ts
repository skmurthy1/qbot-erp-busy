import { describe, expect, it } from 'vitest';
import type { Budget, CostCentre, ErpDataset, LedgerAccount, Voucher } from '@/types/erp';
import {
  applyBudgetDecision,
  budgetApprovalStamp,
  budgetControl,
  budgetGate,
  budgetRequestErrors,
  isBindingBudget,
  pendingBudgetRequests,
  voucherBudgetGate,
  withBudgetProposal,
} from './budgets';
import { CENTRE_SEPARATOR } from './cost';
import { emptyDataset } from './dataset';
import { voucherToLedgerEntries } from './gst';

/**
 * P-185 — the budget gate. These run against a book built the same way the utilisation report
 * builds it, because the whole argument of the feature is that the entry screen and the report
 * cannot disagree about a figure.
 */

const TODAY = '2026-11-30';
const FROM = '2026-04-01';
const TO = '2027-03-31';

const centres: CostCentre[] = [
  { id: 'cc-works', name: 'Works', category: 'Fixed' },
  { id: 'cc-u1', name: `Works${CENTRE_SEPARATOR}Unit 1`, category: 'Direct' },
  { id: 'cc-admin', name: 'Admin', category: 'Overhead' },
];

const accounts: LedgerAccount[] = [
  ...['Rent', 'Repairs', 'Salaries', 'Electricity'].map((name, index) => ({
    id: `acc-exp-${index}`,
    name,
    group: 'expense' as const,
    openingBalance: 0,
    openingType: 'dr' as const,
  })),
  { id: 'acc-bank', name: 'Bank', group: 'bank', openingBalance: 0, openingType: 'dr' },
];

function journal(id: string, date: string, ledgerName: string, amount: number, centre?: string): Voucher {
  return {
    id,
    clientId: 'cl-1',
    number: `JV/${id}`,
    type: 'journal',
    date,
    partyName: ledgerName,
    lines: [
      { ledgerName, taxable: amount, gstRate: 0, costCentreId: centre },
      { ledgerName: 'Bank', taxable: amount, gstRate: 0 },
    ],
    subtotal: amount,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: amount,
    createdAt: `${date}T09:00:00.000Z`,
    status: 'posted',
  };
}

function book(budgets: Budget[], vouchers: Voucher[]): ErpDataset {
  const base = emptyDataset(TODAY);
  return {
    ...base,
    accounts,
    costCentres: centres,
    budgets,
    vouchers,
    ledgers: vouchers.flatMap((voucher) => voucherToLedgerEntries(voucher, accounts)),
    period: { from: FROM, to: TO, label: 'FY 2026-27' },
  };
}

const rentBudget: Budget = {
  id: 'bud-rent',
  name: 'Rent FY27',
  from: FROM,
  to: TO,
  ledgerName: 'Rent',
  limit: 40000,
  alertPercent: 80,
};

describe('isBindingBudget / budgetControl (P-185)', () => {
  it('treats a row written before the flow existed as already agreed', () => {
    expect(isBindingBudget(rentBudget)).toBe(true);
    expect(budgetControl(rentBudget)).toBe('warn');
  });

  it('refuses to bind spend for a budget nobody has released yet', () => {
    expect(isBindingBudget({ ...rentBudget, status: 'proposed' })).toBe(false);
    expect(isBindingBudget({ ...rentBudget, status: 'rejected' })).toBe(false);
    expect(isBindingBudget({ ...rentBudget, status: 'approved', control: 'block' })).toBe(true);
    expect(budgetControl({ ...rentBudget, control: 'approve' })).toBe('approve');
  });
});

describe('budgetGate (P-185)', () => {
  const spent = book([rentBudget], [journal('rent-1', '2026-04-10', 'Rent', 30000)]);

  it('lets an entry that stays inside the limit through, and says how full the budget is', () => {
    const result = budgetGate(spent, { date: '2026-05-10', amount: 5000, ledgerName: 'Rent' });
    expect(result.verdict).toBe('ok');
    expect(result.breaches).toEqual([]);
    expect(result.nearest?.projected).toBe(35000);
    expect(result.message).toContain('87.5% used');
  });

  it('warns by default — the save goes through and the overrun stays on the record', () => {
    const result = budgetGate(spent, { date: '2026-05-10', amount: 20000, ledgerName: 'Rent' });
    expect(result.verdict).toBe('warn');
    expect(result.mode).toBe('warn');
    expect(result.breaches[0].overBy).toBe(10000);
    expect(result.message).toContain('warns only');
  });

  it('routes a crossing entry into the approval queue when the budget says approve', () => {
    const gated = book([{ ...rentBudget, control: 'approve' }], [journal('rent-1', '2026-04-10', 'Rent', 30000)]);
    const result = budgetGate(gated, { date: '2026-05-10', amount: 20000, ledgerName: 'Rent' });
    expect(result.verdict).toBe('approval');
    expect(result.message).toContain('maker-checker queue');
  });

  it('refuses outright under a hard block', () => {
    const gated = book([{ ...rentBudget, control: 'block' }], [journal('rent-1', '2026-04-10', 'Rent', 30000)]);
    const result = budgetGate(gated, { date: '2026-05-10', amount: 20000, ledgerName: 'Rent' });
    expect(result.verdict).toBe('block');
    expect(result.message).toContain('cannot be saved');
  });

  it('applies the strictest control among the budgets an entry crosses', () => {
    const dataset = book(
      [
        { ...rentBudget, control: 'warn' },
        { ...rentBudget, id: 'bud-rent-2', name: 'Rent (hard cap)', control: 'block', limit: 35000 },
      ],
      [journal('rent-1', '2026-04-10', 'Rent', 30000)],
    );
    const result = budgetGate(dataset, { date: '2026-05-10', amount: 10000, ledgerName: 'Rent' });
    expect(result.mode).toBe('block');
    expect(result.verdict).toBe('block');
    // The tightest breach is reported first, which is the one the operator has to answer for.
    expect(result.breaches[0].name).toBe('Rent (hard cap)');
  });

  it('binds nothing while a budget is still a request', () => {
    const dataset = book(
      [{ ...rentBudget, status: 'proposed' }],
      [journal('rent-1', '2026-04-10', 'Rent', 30000)],
    );
    const result = budgetGate(dataset, { date: '2026-05-10', amount: 999999, ledgerName: 'Rent' });
    expect(result.verdict).toBe('ok');
    expect(result.message).toBe('No released budget covers this entry.');
  });

  it('ignores an entry dated outside the budget period', () => {
    const result = budgetGate(spent, { date: '2025-05-10', amount: 999999, ledgerName: 'Rent' });
    expect(result.verdict).toBe('ok');
    expect(result.message).toContain('No released budget covers this entry');
  });

  it('cannot be breached by an entry that reduces spend', () => {
    const result = budgetGate(spent, { date: '2026-05-10', amount: -50000, ledgerName: 'Rent' });
    expect(result.verdict).toBe('ok');
  });

  it('matches a group budget through the ledger’s own group', () => {
    const dataset = book(
      [{ id: 'bud-exp', name: 'All expenses', from: FROM, to: TO, groupName: 'Expenses', limit: 35000, alertPercent: 80 }],
      [journal('rep-1', '2026-04-10', 'Repairs', 30000)],
    );
    const inside = budgetGate(dataset, { date: '2026-05-10', amount: 4000, ledgerName: 'Salaries', groupName: 'Expenses' });
    expect(inside.verdict).toBe('ok');
    const crossing = budgetGate(dataset, { date: '2026-05-10', amount: 9000, ledgerName: 'Salaries', groupName: 'Expenses' });
    expect(crossing.verdict).toBe('warn');
    expect(crossing.breaches[0].name).toBe('All expenses');
  });

  it('rolls a cost-centre budget down to the units below it', () => {
    const dataset = book(
      [{ id: 'bud-works', name: 'Works ceiling', from: FROM, to: TO, costCentreId: 'cc-works', limit: 30000, alertPercent: 80 }],
      [journal('u1-1', '2026-04-10', 'Rent', 28000, 'cc-u1')],
    );
    const result = budgetGate(dataset, {
      date: '2026-05-10',
      amount: 5000,
      ledgerName: 'Rent',
      costCentreId: 'cc-u1',
    });
    expect(result.breaches[0].name).toBe('Works ceiling');
    expect(result.verdict).toBe('warn');
    // The same entry against an unrelated centre is nobody’s business.
    const elsewhere = budgetGate(dataset, {
      date: '2026-05-10',
      amount: 5000,
      ledgerName: 'Rent',
      costCentreId: 'cc-admin',
    });
    expect(elsewhere.verdict).toBe('ok');
  });

  it('backs the entry’s own postings out on an alteration', () => {
    const rent = journal('rent-1', '2026-04-10', 'Rent', 30000);
    const dataset = book([rentBudget], [rent]);
    // Straight read: ₹30,000 already booked, so +₹20,000 is ₹10,000 over.
    expect(
      budgetGate(dataset, { date: '2026-04-10', amount: 20000, ledgerName: 'Rent' }).breaches[0].overBy,
    ).toBe(10000);
    // Re-saving the same voucher at a bigger figure counts the entry once, not twice.
    const grown = { ...rent, lines: rent.lines.map((line) => ({ ...line, taxable: 55000 })), total: 55000 };
    expect(
      budgetGate(dataset, {
        date: '2026-04-10',
        amount: grown.total,
        ledgerName: 'Rent',
        excludeVoucherId: rent.id,
      }).breaches[0].overBy,
    ).toBe(15000);
  });

  it('writes the sentence the approval request carries', () => {
    const dataset = book(
      [{ ...rentBudget, control: 'approve' }],
      [journal('rent-1', '2026-04-10', 'Rent', 30000)],
    );
    const result = budgetGate(dataset, { date: '2026-05-10', amount: 20000, ledgerName: 'Rent' });
    expect(budgetApprovalStamp(result)).toBe('Over budget: Rent FY27 ₹50000 of ₹40000 (+₹10000)');
    expect(budgetApprovalStamp({ ...result, breaches: [] })).toBe('Over budget');
  });
});

describe('voucherBudgetGate (P-185)', () => {
  it('tests every money line and obeys the strictest answer', () => {
    const dataset = book(
      [
        { id: 'bud-rent', name: 'Rent', from: FROM, to: TO, ledgerName: 'Rent', limit: 40000, alertPercent: 80, control: 'warn' },
        { id: 'bud-rep', name: 'Repairs', from: FROM, to: TO, ledgerName: 'Repairs', limit: 5000, alertPercent: 80, control: 'block' },
      ],
      [],
    );
    const voucher: Voucher = {
      id: 'vch-mixed',
      clientId: 'cl-1',
      number: 'JV/mixed',
      type: 'journal',
      date: '2026-05-10',
      partyName: 'Landlord',
      lines: [
        { ledgerName: 'Rent', taxable: 20000, gstRate: 0 },
        { ledgerName: 'Repairs', taxable: 8000, gstRate: 0 },
        { ledgerName: 'Bank', taxable: 28000, gstRate: 0 },
      ],
      subtotal: 28000,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: 28000,
      createdAt: '2026-05-10T09:00:00.000Z',
      status: 'posted',
    };
    const result = voucherBudgetGate(dataset, voucher);
    expect(result.verdict).toBe('block');
    expect(result.breaches[0].name).toBe('Repairs');
  });

  it('says nothing when the book has no released budget to cross', () => {
    const dataset = book([], []);
    expect(voucherBudgetGate(dataset, journal('v-quiet', '2026-05-10', 'Rent', 100000)).verdict).toBe('ok');
  });
});

describe('the request queue (P-185)', () => {
  it('lists a new proposal and a revision, oldest wait first', () => {
    const dataset = book(
      [
        {
          id: 'bud-new',
          name: 'Travelling',
          from: FROM,
          to: TO,
          ledgerName: 'Repairs',
          limit: 10000,
          alertPercent: 80,
          status: 'proposed',
          requestedBy: 'Meena Iyer',
          requestedAt: '2026-11-01T10:00:00.000Z',
        },
        {
          id: 'bud-old',
          name: 'Rent FY27',
          from: FROM,
          to: TO,
          ledgerName: 'Rent',
          limit: 40000,
          alertPercent: 80,
          proposed: {
            limit: 60000,
            note: 'Monsoon repairs on top of the lease.',
            requestedBy: 'Ravi Kumar',
            requestedAt: '2026-10-10T10:00:00.000Z',
          },
        },
      ],
      [],
    );
    const rows = pendingBudgetRequests(dataset, TODAY);
    expect(rows.map((row) => row.kind)).toEqual(['revision', 'new']);
    expect(rows[0].requestedDays).toBe(51);
    expect(rows[0].delta).toBe(20000);
    expect(rows[0].currentLimit).toBe(40000);
    expect(rows[1].currentLimit).toBe(0);
    expect(rows[1].askControl).toBe('warn');
  });

  it('requires exactly one scope on a new budget, and only a limit on a revision', () => {
    expect(budgetRequestErrors({ ...rentBudget, limit: 40000 })).toEqual([]);
    expect(
      budgetRequestErrors({ ...rentBudget, ledgerName: undefined, groupName: undefined, costCentreId: undefined }),
    ).toContain('Say what the limit is on — a ledger, a group of accounts, or a cost centre.');
    expect(budgetRequestErrors({ ...rentBudget, limit: 0 })).toContain(
      'A budget needs a positive limit — a zero ceiling blocks everything.',
    );
    expect(
      budgetRequestErrors({ ...rentBudget, limit: 0, ledgerName: undefined }, { requireScope: false }),
    ).toEqual(['A budget needs a positive limit — a zero ceiling blocks everything.']);
    // Two scopes at once would make the utilisation report and the gate disagree about which one
    // the entry belongs to.
    expect(budgetRequestErrors({ ...rentBudget, groupName: 'Expenses' })).toContain(
      'A budget is drawn on one scope: a ledger, an account group, or a cost centre.',
    );
  });
});

describe('applyBudgetDecision / withBudgetProposal (P-185)', () => {
  const who = { actor: 'Owner', at: '2026-11-20T12:00:00.000Z', note: 'Agreed in the monthly review.' };

  it('stamps the request with the raiser and the time, and never touches the live limit', () => {
    const requested = withBudgetProposal(rentBudget, { limit: 60000, control: 'approve', note: 'Flood work.' }, {
      actor: 'Ravi Kumar',
      at: '2026-11-19T09:30:00.000Z',
    });
    expect(requested.limit).toBe(40000);
    expect(requested.proposed).toMatchObject({
      limit: 60000,
      control: 'approve',
      requestedBy: 'Ravi Kumar',
    });
  });

  it('moves the live limit on approval and remembers what it was', () => {
    const requested = withBudgetProposal(rentBudget, { limit: 60000, control: 'approve' }, who);
    const approved = applyBudgetDecision(requested, 'approved', who);
    expect(approved.limit).toBe(60000);
    expect(approved.previousLimit).toBe(40000);
    expect(approved.control).toBe('approve');
    expect(approved.proposed).toBeUndefined();
    expect(approved.decidedBy).toBe('Owner');
    expect(approved.status).toBe('approved');
  });

  it('discards a rejected revision and leaves the old ceiling binding', () => {
    const requested = withBudgetProposal(rentBudget, { limit: 60000 }, who);
    const rejected = applyBudgetDecision(requested, 'rejected', who);
    expect(rejected.limit).toBe(40000);
    expect(rejected.status).toBe('approved');
    expect(rejected.proposed).toBeUndefined();
    expect(rejected.decisionNote).toContain('monthly review');
  });

  it('only makes a new budget bind when somebody releases it', () => {
    const proposal: Budget = { ...rentBudget, status: 'proposed', requestedBy: 'Meena Iyer' };
    expect(applyBudgetDecision(proposal, 'rejected', who).status).toBe('rejected');
    const released = applyBudgetDecision(proposal, 'approved', who);
    expect(released.status).toBe('approved');
    expect(isBindingBudget(released)).toBe(true);
  });
});
