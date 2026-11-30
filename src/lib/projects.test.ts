import { describe, expect, it } from 'vitest';
import { reducer } from '@/state/reducer';
import { createSeedState } from '@/services/seed';
import { emptyDataset } from '@/lib/dataset';
import {
  dueTasks,
  normalizeProject,
  projectErrors,
  projectPostings,
  projectProfitability,
  projectTaskStats,
  projectUsage,
  resolveProjectId,
} from '@/lib/projects';
import type { ErpDataset, LedgerAccount, Project, Voucher } from '@/types/erp';
import type { ISODate } from '@/types/admin';

/**
 * P-036 — a job with its own money.
 *
 * The project row owns the plan and the tasks; the profit has to be read off the vouchers that
 * name it, or the screen is just a spreadsheet nobody keeps up. These cases pin the arithmetic,
 * the attribution (voucher tag and line override), and the store rules that keep a project from
 * being deleted under live postings.
 */

const TODAY = '2026-11-25' as ISODate;
const NOW = '2026-11-25T09:00:00.000Z';

const accounts: LedgerAccount[] = [
  { id: 'acc-rev', name: 'Contract revenue', group: 'sales', openingBalance: 0, openingType: 'cr' },
  { id: 'acc-mat', name: 'Site materials', group: 'purchase', openingBalance: 0, openingType: 'dr' },
  { id: 'acc-lab', name: 'Site labour', group: 'expense', openingBalance: 0, openingType: 'dr' },
  { id: 'acc-bank', name: 'Bank', group: 'bank', openingBalance: 0, openingType: 'dr' },
];

const fitout: Project = {
  id: 'prj-fitout',
  name: 'Mumbai factory fit-out',
  customerName: 'Nexora Textiles Pvt Ltd',
  manager: 'Ravi',
  from: '2026-04-01' as ISODate,
  to: '2026-12-31' as ISODate,
  budgetRevenue: 120000,
  budgetCost: 45000,
  status: 'open',
  tasks: [
    { id: 't-1', title: 'Order switchgear', dueDate: '2026-11-20' as ISODate, done: false },
    { id: 't-2', title: 'Site handover', dueDate: '2026-12-15' as ISODate, done: false },
    { id: 't-3', title: 'Drawings', dueDate: '2026-05-01' as ISODate, done: true },
  ],
};

function voucher(over: Partial<Voucher> = {}): Voucher {
  return {
    id: 'v-sale',
    clientId: 'cl-1',
    number: 'SL/2026-27/0001',
    type: 'sales',
    date: TODAY,
    partyName: 'Nexora Textiles Pvt Ltd',
    lines: [{ ledgerName: 'Contract revenue', taxable: 100000, gstRate: 0 }],
    subtotal: 100000,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: 100000,
    createdAt: NOW,
    status: 'posted',
    ...over,
  };
}

function books(vouchers: Voucher[] = [], projects: Project[] = []): ErpDataset {
  return { ...emptyDataset(TODAY), accounts, ledgers: [], vouchers, projects };
}

function store(dataset: ErpDataset) {
  const seed = createSeedState(TODAY);
  const clientId = seed.clients[0]!.id;
  return { clientId, state: { ...seed, erpData: { ...seed.erpData, [clientId]: dataset } } };
}

const dataOf = (state: ReturnType<typeof createSeedState>, clientId: string) => state.erpData[clientId]!;

describe('what a project may hold', () => {
  it('trims the row, defaults an unknown status and gives every task a stable id', () => {
    const normalized = normalizeProject({
      id: 'prj-1',
      name: '  Roof repair  ',
      customerName: '  A customer  ',
      manager: '  ',
      from: TODAY,
      status: 'archived' as Project['status'],
      tasks: [{ id: '', title: '  Scaffold  ', done: false }],
    });
    expect(normalized.name).toBe('Roof repair');
    expect(normalized.customerName).toBe('A customer');
    expect(normalized.manager).toBeUndefined();
    expect(normalized.status).toBe('open');
    expect(normalized.tasks[0]).toEqual({ id: 'prj-1-t1', title: 'Scaffold', done: false });
  });

  it('refuses a nameless, duplicate or out-of-order project', () => {
    const unnamed: Project = { ...fitout, name: '   ' };
    expect(projectErrors(unnamed, { projects: [] })[0]).toContain('Give the project a name');

    const twin: Project = { ...fitout, id: 'prj-twin', name: ' mumbai FACTORY fit-out ' };
    expect(projectErrors(twin, { projects: [fitout] })[0]).toContain('already exists');

    const backwards: Project = { ...fitout, from: '2026-12-01' as ISODate, to: '2026-06-01' as ISODate };
    expect(projectErrors(backwards, { projects: [] })).toContain(
      'The finish date cannot fall before the start.',
    );

    const negative: Project = { ...fitout, budgetCost: -1 };
    expect(projectErrors(negative, { projects: [] })).toContain('A budget cannot be negative.');
  });

  it('refuses a blank or repeated task title', () => {
    const blank: Project = { ...fitout, tasks: [{ id: 't-9', title: '  ', done: false }] };
    expect(projectErrors(blank, { projects: [] })).toContain('Every task needs a title.');

    const repeated: Project = {
      ...fitout,
      tasks: [
        { id: 't-a', title: 'Scaffold', done: false },
        { id: 't-b', title: ' scaffold ', done: false },
      ],
    };
    expect(projectErrors(repeated, { projects: [] })[0]).toContain('listed twice');
  });

  it('resolves an id or the name the operator saw, and nothing for an unknown tag', () => {
    expect(resolveProjectId('prj-fitout', [fitout])).toBe('prj-fitout');
    expect(resolveProjectId(' mumbai FACTORY fit-out ', [fitout])).toBe('prj-fitout');
    expect(resolveProjectId('ghost', [fitout])).toBeNull();
    expect(resolveProjectId(undefined, [fitout])).toBeNull();
  });
});

describe('profitability from the postings', () => {
  it('keeps revenue and cost apart and ignores the heads that move no profit', () => {
    const dataset = books(
      [
        voucher({ projectId: 'prj-fitout' }),
        voucher({
          id: 'v-buy',
          number: 'PU/1',
          type: 'purchase',
          date: '2026-05-10' as ISODate,
          projectId: 'prj-fitout',
          lines: [{ ledgerName: 'Site materials', taxable: 40000, gstRate: 0 }],
          subtotal: 40000,
          total: 40000,
        }),
        // Line-level tag on a voucher with no project at its head: the line still belongs to the job.
        voucher({
          id: 'v-mixed',
          number: 'JV/1',
          type: 'journal',
          date: '2026-06-01' as ISODate,
          lines: [
            { ledgerName: 'Site labour', taxable: 10000, gstRate: 0, projectId: 'prj-fitout' },
            { ledgerName: 'Bank', taxable: 10000, gstRate: 0 },
          ],
          subtotal: 10000,
          total: 10000,
        }),
        // Not tagged at all: no project owns this money.
        voucher({
          id: 'v-other',
          number: 'SL/2',
          type: 'sales',
          date: '2026-06-02' as ISODate,
          lines: [{ ledgerName: 'Contract revenue', taxable: 70000, gstRate: 0 }],
          subtotal: 70000,
          total: 70000,
        }),
      ],
      [fitout],
    );

    const report = projectProfitability(dataset, { asOf: TODAY });
    const row = report.rows.find((entry) => entry.id === fitout.id)!;
    expect(row.revenue).toBe(100000);
    expect(row.cost).toBe(50000);
    expect(row.profit).toBe(50000);
    expect(row.marginPercent).toBe(50);
    expect(row.lines).toBe(3);
    expect(row.vouchers).toBe(3);
    expect(report.revenue).toBe(100000);
    expect(report.cost).toBe(50000);
  });

  it('compares the actual profit with the plan and keeps cost headroom apart', () => {
    const dataset = books([voucher({ projectId: 'prj-fitout' })], [fitout]);
    const row = projectProfitability(dataset, { asOf: TODAY }).rows[0]!;
    expect(row.plannedProfit).toBe(75000);
    // 100k billed against nothing spent yet is 25k better than the plan, not worse.
    expect(row.profitVariance).toBe(25000);
    // No cost has been posted yet, so the whole plan cost is still unspent.
    expect(row.costHeadroom).toBe(45000);
  });

  it('leaves drafts, optional entries and deleted tombstones out of the figures', () => {
    const dataset = books(
      [
        voucher({ id: 'v-draft', projectId: 'prj-fitout', status: 'draft' }),
        voucher({ id: 'v-optional', projectId: 'prj-fitout', optional: true }),
        voucher({ id: 'v-gone', projectId: 'prj-fitout', deleted: true }),
      ],
      [fitout],
    );
    expect(projectPostings(dataset)).toEqual([]);
    expect(projectProfitability(dataset, { asOf: TODAY }).rows[0]!.revenue).toBe(0);
  });

  it('hides closed projects unless asked, and totals only what is shown', () => {
    const closed: Project = { ...fitout, id: 'prj-closed', name: 'Old job', status: 'closed' };
    const dataset = books(
      [
        voucher({ id: 'v-open', projectId: 'prj-fitout' }),
        voucher({ id: 'v-closed', projectId: 'prj-closed' }),
      ],
      [fitout, closed],
    );
    const shown = projectProfitability(dataset, { asOf: TODAY });
    expect(shown.rows.map((row) => row.id)).toEqual(['prj-fitout']);
    expect(shown.revenue).toBe(100000);

    const all = projectProfitability(dataset, { asOf: TODAY, includeClosed: true });
    expect(all.rows.map((row) => row.id).sort()).toEqual(['prj-closed', 'prj-fitout']);
    expect(all.revenue).toBe(200000);
  });

  it('counts tasks by state and flags the late ones against the day they are read', () => {
    const stats = projectTaskStats(fitout, TODAY);
    expect(stats).toEqual({ total: 3, done: 1, open: 2, overdue: 1 });
  });

  it('lists open tasks soonest first, skips done work and closed projects', () => {
    const closed: Project = {
      ...fitout,
      id: 'prj-closed',
      name: 'Old job',
      status: 'closed',
      tasks: [{ id: 't-x', title: 'Never', dueDate: '2026-01-01' as ISODate, done: false }],
    };
    const rows = dueTasks(books([], [fitout, closed]), TODAY);
    expect(rows.map((row) => row.task.title)).toEqual(['Order switchgear', 'Site handover']);
    expect(rows[0]!.overdue).toBe(true);
    expect(rows[1]!.overdue).toBe(false);
  });
});

describe('the project in the store', () => {
  it('saves a valid project and records who did it', () => {
    const { state, clientId } = store(books([], []));
    const next = reducer(state, {
      type: 'project/save',
      clientId,
      project: fitout,
      actor: 'Owner',
    });
    const data = dataOf(next, clientId);
    expect((data.projects ?? []).map((project) => project.name)).toEqual(['Mumbai factory fit-out']);
    expect(data.audit[0]?.action).toBe('Project created');
    expect(data.audit[0]?.detail).toContain('3 tasks');
  });

  it('writes nothing when the dialog rules fail', () => {
    const { state, clientId } = store(books([], [fitout]));
    const broken: Project = { ...fitout, id: 'prj-2', name: ' mumbai factory fit-out ' };
    const next = reducer(state, { type: 'project/save', clientId, project: broken, actor: 'Owner' });
    expect(next).toBe(state);
  });

  it('deletes an unused project and keeps one a voucher names', () => {
    const unused = store(books([], [fitout]));
    const removed = reducer(unused.state, {
      type: 'project/delete',
      clientId: unused.clientId,
      id: fitout.id,
      actor: 'Owner',
    });
    expect(dataOf(removed, unused.clientId).projects).toEqual([]);
    expect(dataOf(removed, unused.clientId).audit[0]?.action).toBe('Project deleted');

    const used = store(books([voucher({ projectId: fitout.id })], [fitout]));
    expect(projectUsage(dataOf(used.state, used.clientId), fitout.id)).toBe(1);
    const kept = reducer(used.state, {
      type: 'project/delete',
      clientId: used.clientId,
      id: fitout.id,
      actor: 'Owner',
    });
    expect(kept).toBe(used.state);
  });

  it('refuses a voucher whose project the company does not hold, and keeps a known one', () => {
    const { state, clientId } = store(books([], [fitout]));
    const ghost = voucher({ projectId: 'prj-ghost' });
    expect(
      reducer(state, { type: 'voucher/create', clientId, voucher: ghost, entries: [], actor: 'Owner' }),
    ).toBe(state);

    const real = voucher({ projectId: fitout.id });
    const next = reducer(state, {
      type: 'voucher/create',
      clientId,
      voucher: real,
      entries: [],
      actor: 'Owner',
    });
    expect(dataOf(next, clientId).vouchers[0]?.projectId).toBe(fitout.id);
  });

  it('posts a voucher with no project on the ordinary path', () => {
    const { state, clientId } = store(books([], [fitout]));
    const next = reducer(state, {
      type: 'voucher/create',
      clientId,
      voucher: voucher(),
      entries: [],
      actor: 'Owner',
    });
    expect(dataOf(next, clientId).vouchers).toHaveLength(1);
  });
});
