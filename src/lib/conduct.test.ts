import { describe, expect, it } from 'vitest';
import type { ApprovalRecord, AuditEntry, ErpDataset, Voucher, VoucherHistoryEntry } from '@/types/erp';
import { emptyDataset } from './dataset';
import {
  conductBandLabel,
  conductFinding,
  conductSummary,
  conductTotals,
} from './conduct';

const FROM = '2026-04-01';
const TO = '2027-03-31';

function step(
  at: string,
  by: string,
  action: VoucherHistoryEntry['action'],
  detail = '',
): VoucherHistoryEntry {
  return { at, by, action, detail };
}

function vch(id: string, history: VoucherHistoryEntry[], approval?: ApprovalRecord): Voucher {
  return {
    id,
    clientId: 'cl-1',
    number: `SAL/2026-27/${id}`,
    type: 'sales',
    date: '2026-04-10',
    partyName: 'Mehta Garments',
    lines: [],
    subtotal: 0,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: 0,
    createdAt: '2026-04-10T09:00:00.000Z',
    history,
    approval,
  };
}

function audit(at: string, actor: string, action: string): AuditEntry {
  return { id: `aud-${action}-${at}`, at, actor, action, entity: 'system', detail: action };
}

function book(vouchers: Voucher[], auditRows: AuditEntry[] = []): ErpDataset {
  return { ...emptyDataset('2026-11-01'), vouchers, audit: auditRows };
}

const rowsOf = (...vouchers: Voucher[]) => conductSummary(book(vouchers), { from: FROM, to: TO });
const named = (rows: ReturnType<typeof conductSummary>, actor: string) =>
  rows.find((row) => row.actor === actor)!;

describe('conduct summary shape (P-105)', () => {
  it('gives every person one row and puts the most re-opening first', () => {
    const rows = rowsOf(
      vch('a', [
        step('2026-04-10T09:00:00.000Z', 'Ravi Kumar', 'created'),
        step('2026-04-11T09:00:00.000Z', 'Ravi Kumar', 'altered', 'altered · reason: rate fixed'),
      ]),
      vch('b', [step('2026-04-10T09:00:00.000Z', 'Meena Iyer', 'created')]),
      // Same person, different casing between the entry screen and the operator record.
      vch('c', [step('2026-04-12T09:00:00.000Z', 'ravi kumar', 'altered', 'altered · reason: re-typed')]),
    );

    expect(rows.map((row) => row.actor)).toEqual(['Ravi Kumar', 'Meena Iyer']);
    const ravi = rows[0];
    expect(ravi).toMatchObject({ entries: 1, alterations: 2, netChanges: 2, alterationShare: 67 });
    // The share is high, but two alterations out of three documents is not a finding yet — a score
    // without a flag underneath it is deliberately not allowed to become "watch".
    expect(ravi.flags).toEqual([]);
    expect(ravi.score).toBe(88);
    expect(ravi.band).toBe('clean');
    expect(named(rows, 'Meena Iyer')).toMatchObject({ entries: 1, score: 100, band: 'clean' });
  });

  it('spans the days a person was actually in the books', () => {
    const rows = rowsOf(
      vch('a', [
        step('2026-04-03T09:00:00.000Z', 'Ravi Kumar', 'created'),
        step('2026-04-01T18:00:00.000Z', 'Ravi Kumar', 'created'),
      ]),
    );
    expect(rows[0]).toMatchObject({ firstAt: '2026-04-01T18:00:00.000Z', activeDays: 3 });
    expect(rowsOf(vch('a', [step('2026-04-01T09:00:00.000Z', 'Ravi Kumar', 'created')]))[0].activeDays).toBe(1);
  });

  it('only reads the requested period', () => {
    const rows = conductSummary(
      book(
        [
          vch('a', [
            step('2026-03-31T23:59:00.000Z', 'Last year', 'created'),
            step('2026-04-01T09:00:00.000Z', 'First day', 'created'),
            step('2027-03-31T09:00:00.000Z', 'Last day', 'altered', 'altered · reason: cut-off'),
          ]),
        ],
        [audit('2026-03-10T09:00:00.000Z', 'Last year', 'Ledger created Old rent')],
      ),
      { from: FROM, to: TO },
    );
    expect(rows.map((row) => row.actor)).toEqual(['Last day', 'First day']);
  });
});

describe('queue moves versus changes', () => {
  it('counts a submission as a state change, not an alteration', () => {
    const rows = rowsOf(
      vch(
        'a',
        [
          step('2026-04-10T09:00:00.000Z', 'Ravi Kumar', 'created'),
          step('2026-04-10T09:02:00.000Z', 'Ravi Kumar', 'submitted', 'SAL/1 submitted for approval · 1180.00'),
          step('2026-04-11T11:00:00.000Z', 'Meena Iyer', 'approved', 'SAL/1 approved'),
        ],
        {
          requestedAt: '2026-04-10T09:02:00.000Z',
          requestedBy: 'Ravi Kumar',
          decidedAt: '2026-04-11T11:00:00.000Z',
          decidedBy: 'Meena Iyer',
          decision: 'approved',
        },
      ),
    );

    expect(named(rows, 'Ravi Kumar')).toMatchObject({
      entries: 1,
      submissions: 1,
      alterations: 0,
      requestsRaised: 1,
      selfApprovals: 0,
      netChanges: 0,
    });
    expect(named(rows, 'Meena Iyer')).toMatchObject({ approvalsGiven: 1, entries: 0 });
    expect(conductTotals(rows)).toMatchObject({
      actors: 2,
      entries: 1,
      submissions: 1,
      approvalsGiven: 1,
      selfApprovals: 0,
      flagged: 0,
      netChangeShare: 0,
      band: 'clean',
    });
  });

  it('catches a maker who is also the checker (§17.3)', () => {
    const rows = rowsOf(
      vch(
        'a',
        [step('2026-04-10T09:00:00.000Z', 'Ravi Kumar', 'created')],
        {
          requestedAt: '2026-04-10T09:05:00.000Z',
          requestedBy: 'Ravi Kumar',
          decidedAt: '2026-04-10T09:06:00.000Z',
          decidedBy: 'ravi kumar',
          decision: 'approved',
        },
      ),
    );

    expect(rows).toHaveLength(1);
    const ravi = rows[0];
    expect(ravi).toMatchObject({ requestsRaised: 1, selfApprovals: 1, score: 85, band: 'watch' });
    expect(ravi.flags[0]).toMatch(/Approved 1 of their own submissions — maker and checker .*§17\.3\)/);
    expect(conductTotals(rows).band).toBe('review');
  });

  it('records a rejection without losing the reason it was refused', () => {
    const rows = rowsOf(
      vch('a', [step('2026-04-10T09:00:00.000Z', 'Meena Iyer', 'rejected', 'SAL/1 rejected · rate wrong')]),
      vch('b', [step('2026-04-10T09:00:00.000Z', 'Meena Iyer', 'rejected', 'SAL/2 rejected · needs the reason')]),
    );
    expect(named(rows, 'Meena Iyer')).toMatchObject({
      rejectionsGiven: 2,
      reasonsRecorded: 1,
      reasonGaps: 1,
    });
  });
});

describe('explained changes versus gaps (UI-353)', () => {
  const rows = rowsOf(
    vch('a', [
      step('2026-04-10T09:00:00.000Z', 'Ravi Kumar', 'altered', 'SAL/1 altered · 1180.00 · reason: Price typed as 1,200 instead of 2,100'),
      step('2026-04-11T09:00:00.000Z', 'Ravi Kumar', 'altered', 'SAL/2 altered · 1180.00'),
      step('2026-04-12T09:00:00.000Z', 'Ravi Kumar', 'deleted', 'SAL/3 deleted · Customer cancelled the order'),
      step('2026-04-13T09:00:00.000Z', 'Ravi Kumar', 'deleted', 'PUR/1 deleted · No reason recorded'),
      step('2026-04-14T09:00:00.000Z', 'Ravi Kumar', 'rejected', 'SAL/4 rejected · Rate wrong, resubmit'),
      step('2026-04-15T09:00:00.000Z', 'Ravi Kumar', 'rejected', 'SAL/5 rejected · needs the reason'),
    ]),
  );
  const ravi = rows[0];

  it('splits changes that say why from changes that do not', () => {
    expect(ravi).toMatchObject({ reasonsRecorded: 3, reasonGaps: 3 });
    expect(ravi.flags).toContain('3 changes with no reason on file (UI-353)');
  });

  it('calls a deletion habit out by name (SPEC-123)', () => {
    expect(ravi.flags.some((flag) => /^Deleted 2 of 2 entries/.test(flag) && flag.includes('SPEC-123'))).toBe(true);
  });

  it('keeps a single deletion as work, not a finding', () => {
    const single = rowsOf(
      vch('a', [step('2026-04-12T09:00:00.000Z', 'Meena Iyer', 'deleted', 'SAL/9 deleted · Duplicate bill')]),
    );
    expect(single[0].flags).toEqual([]);
    expect(single[0].band).toBe('clean');
  });

  it('subtracts the findings it can name, then bands what is left', () => {
    // 100 − 20 (three unexplained changes, at the cap) − 12 (a 100% re-open rate) − 4 (a second deletion).
    expect(ravi.score).toBe(64);
    expect(ravi.flags).toHaveLength(2);
    expect(ravi.band).toBe('review');
    expect(conductFinding(ravi)).toBe('Ravi Kumar: 3 changes with no reason on file (UI-353) (+1 more)');
  });

  it('floors a repeat offender into the review band', () => {
    const heavy = conductSummary(
      book([
        vch('a', [step('2026-04-10T09:00:00.000Z', 'Ravi Kumar', 'altered', 'a altered')], {
          requestedAt: '2026-04-10T09:10:00.000Z',
          requestedBy: 'Ravi Kumar',
          decidedAt: '2026-04-10T09:20:00.000Z',
          decidedBy: 'Ravi Kumar',
          decision: 'approved',
        }),
        vch('b', [step('2026-04-11T09:00:00.000Z', 'Ravi Kumar', 'altered', 'b altered')], {
          requestedAt: '2026-04-11T09:10:00.000Z',
          requestedBy: 'Ravi Kumar',
          decidedAt: '2026-04-11T09:20:00.000Z',
          decidedBy: 'Ravi Kumar',
          decision: 'approved',
        }),
        vch('c', [step('2026-04-12T09:00:00.000Z', 'Ravi Kumar', 'altered', 'c altered')]),
        vch('d', [step('2026-04-13T09:00:00.000Z', 'Ravi Kumar', 'altered', 'd altered')]),
        vch('e', [step('2026-04-14T09:00:00.000Z', 'Ravi Kumar', 'altered', 'e altered')]),
      ]),
      { from: FROM, to: TO },
    );
    expect(heavy[0]).toMatchObject({ selfApprovals: 2, reasonGaps: 5, alterationShare: 100, score: 43, band: 'review' });
  });
});

describe('working hours and the back-out pair', () => {
  it('counts the 22:00–06:00 band and nothing either side of it', () => {
    const rows = rowsOf(
      vch('a', [
        step('2026-04-10T22:00:00.000Z', 'Counter cashier', 'created'),
        step('2026-04-11T05:59:00.000Z', 'Counter cashier', 'created'),
        step('2026-04-12T06:00:00.000Z', 'Counter cashier', 'created'),
        step('2026-04-13T21:59:00.000Z', 'Counter cashier', 'created'),
      ]),
    );
    expect(rows[0]).toMatchObject({ entries: 4, afterHours: 2, score: 97 });
    expect(rows[0].flags).toContain('2 actions logged outside working hours (22:00–06:00)');
  });

  it('flags an unpost-and-put-back habit, and not the one-sided case', () => {
    const rows = rowsOf(
      vch('a', [
        step('2026-04-10T09:00:00.000Z', 'Ravi Kumar', 'unposted', 'SAL/1 unposted'),
        step('2026-04-10T09:30:00.000Z', 'Ravi Kumar', 'reposted', 'SAL/1 reposted'),
        step('2026-04-11T09:00:00.000Z', 'Ravi Kumar', 'unposted', 'SAL/2 unposted'),
        step('2026-04-11T09:30:00.000Z', 'Ravi Kumar', 'reposted', 'SAL/2 reposted'),
      ]),
      vch('b', [
        step('2026-04-12T09:00:00.000Z', 'Meena Iyer', 'unposted', 'SAL/3 unposted'),
        step('2026-04-13T09:00:00.000Z', 'Meena Iyer', 'unposted', 'SAL/4 unposted'),
        step('2026-04-14T09:00:00.000Z', 'Meena Iyer', 'unposted', 'SAL/5 unposted'),
        step('2026-04-14T10:00:00.000Z', 'Meena Iyer', 'reposted', 'SAL/5 reposted'),
      ]),
    );
    // Three unpostings with no matching reposts is an unfinished job, not the pair this rule names.
    expect(rows.map((row) => row.actor)).toEqual(['Meena Iyer', 'Ravi Kumar']);
    expect(named(rows, 'Ravi Kumar').flags).toContain(
      '2 entries taken out of the books and put back — look for a period-end habit',
    );
    expect(named(rows, 'Meena Iyer').flags).toEqual([]);
  });
});

describe('the change log feeds the same rows', () => {
  const rows = conductSummary(
    book(
      [vch('a', [step('2026-04-10T09:00:00.000Z', 'Owner', 'created')])],
      [
        audit('2026-04-10T10:00:00.000Z', 'Meena Iyer', 'Ledger created Rent'),
        audit('2026-04-11T10:00:00.000Z', 'Meena Iyer', 'Budget released Rent FY27'),
        audit('2026-04-12T10:00:00.000Z', 'Meena Iyer', 'GSTR-2B statement imported · 14 records'),
        audit('2026-04-13T10:00:00.000Z', 'Meena Iyer', 'Configuration changed · voucher numbering'),
        audit('2026-04-14T10:00:00.000Z', 'Meena Iyer', 'Company features changed · payroll'),
        audit('2026-04-15T10:00:00.000Z', 'Meena Iyer', 'Period lock changed · 2026-04 locked'),
        // The trail already holds this event; the history stamps own the count.
        audit('2026-04-16T10:00:00.000Z', 'Ghost User', 'Voucher altered SAL/1 · reason: tax rate'),
        audit('2026-03-10T10:00:00.000Z', 'Meena Iyer', 'Ledger created Old rent'),
      ],
    ),
    { from: FROM, to: TO },
  );

  it('separates masters, compliance runs and the switches', () => {
    expect(named(rows, 'Meena Iyer')).toMatchObject({
      masterChanges: 2,
      complianceActions: 1,
      configChanges: 3,
      alterations: 0,
    });
    expect(named(rows, 'Meena Iyer').flags).toContain(
      '3 configuration or period changes — who moved the switches?',
    );
  });

  it('does not raise a person for work the voucher trail already counted', () => {
    expect(rows.map((row) => row.actor)).toEqual(['Meena Iyer', 'Owner']);
  });
});

describe('reading the period in one line', () => {
  it('names the worst row and counts the actors with something to answer for', () => {
    const rows = rowsOf(
      vch(
        'a',
        [step('2026-04-10T09:00:00.000Z', 'Ravi Kumar', 'created')],
        {
          requestedAt: '2026-04-10T09:05:00.000Z',
          requestedBy: 'Ravi Kumar',
          decidedAt: '2026-04-10T09:06:00.000Z',
          decidedBy: 'Ravi Kumar',
          decision: 'approved',
        },
      ),
      vch('b', [step('2026-04-11T09:00:00.000Z', 'Meena Iyer', 'altered', 'SAL/2 altered · 1180.00')]),
      vch('c', [step('2026-04-12T09:00:00.000Z', 'Counter cashier', 'created')]),
    );
    const totals = conductTotals(rows);
    expect(totals).toMatchObject({
      actors: 3,
      entries: 2,
      alterations: 1,
      selfApprovals: 1,
      reasonGaps: 1,
      flagged: 2,
      band: 'review',
    });
    expect(totals.netChangeShare).toBe(33);
    expect(conductFinding(named(rows, 'Counter cashier'))).toBe(
      'Counter cashier: 1 entries — no changes to explain.',
    );
  });

  it('calls one flagged person a look and none a clear', () => {
    const single = rowsOf(
      vch('a', [step('2026-04-11T09:00:00.000Z', 'Meena Iyer', 'altered', 'SAL/2 altered · 1180.00')]),
    );
    expect(conductTotals(single)).toMatchObject({ flagged: 1, band: 'watch' });
    expect(conductBandLabel(conductTotals(single).band)).toBe('Worth a look');
    expect(conductBandLabel(conductTotals(rowsOf(vch('a', [step('2026-04-11T09:00:00.000Z', 'Meena Iyer', 'created')]))).band)).toBe(
      'Nothing to raise',
    );
    expect(conductBandLabel('review')).toBe('Needs a review');
  });

  it('writes the approval a clean reviewer still deserves to see', () => {
    const rows = rowsOf(
      vch('a', [step('2026-04-11T09:00:00.000Z', 'CA Mehta', 'approved', 'SAL/1 approved')]),
    );
    expect(conductFinding(rows[0])).toBe('CA Mehta: 0 entries, 1 approvals given — no changes to explain.');
  });
});
