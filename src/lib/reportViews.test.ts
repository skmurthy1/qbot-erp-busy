import { describe, expect, it } from 'vitest';
import type { ErpDataset, ReportView, ScenarioView } from '@/types/erp';
import {
  REPORT_LABELS,
  REPORT_TABS,
  buildView,
  clampMonths,
  resolveRange,
  savedViewProblem,
  viewControls,
  viewSummary,
} from './reportViews';

/**
 * P-106 — the four things a saved view has to remember.
 *
 * The tests below are written against the failure the feature exists to prevent rather than
 * against the happy path: a view that reopens on different dates, or on a different basis, than
 * the operator was looking at when they pressed save is worse than no view at all, because it is
 * a figure with a label that no longer describes it. So every case either pins the re-opened
 * state to the captured state, or pins the refusal that keeps them equal.
 */
const TODAY = '2026-11-25';
const NOW = '2026-11-25T09:30:00.000Z';

function scenario(patch: Partial<ScenarioView> = {}): ScenarioView {
  return {
    id: 'sc-mgmt',
    name: 'Management',
    includeOptional: false,
    includeDrafts: true,
    includeMemorandum: false,
    createdBy: 'Owner',
    createdAt: NOW,
    ...patch,
  };
}

function books(scenarios: ScenarioView[] = []): ErpDataset {
  return { scenarios } as unknown as ErpDataset;
}

function view(patch: Partial<ReportView> = {}): ReportView {
  return {
    id: 'rv-1',
    name: 'Board P&L',
    report: 'pnl',
    preset: 'fy',
    createdBy: 'Owner',
    createdAt: NOW,
    ...patch,
  };
}

describe('the statement list (P-106)', () => {
  it('offers exactly the eight statements the shell can run, projection included', () => {
    expect(REPORT_TABS.map((tab) => tab.id)).toEqual([
      'pnl',
      'balance',
      'trial',
      'cash',
      'projection',
      'register',
      'ratios',
      'gst',
    ]);
    expect(REPORT_TABS.every((tab) => tab.label === REPORT_LABELS[tab.id])).toBe(true);
  });
});

describe('resolveRange', () => {
  it('runs this month and this FY to today, not to the end of the period', () => {
    expect(resolveRange(view({ preset: 'month' }), TODAY)).toEqual({
      from: '2026-11-01',
      to: '2026-11-25',
      label: 'This month, to date',
    });
    expect(resolveRange(view({ preset: 'fy' }), TODAY).from).toBe('2026-04-01');
    expect(resolveRange(view({ preset: 'fy' }), TODAY).to).toBe(TODAY);
  });

  it('takes the last month complete, including a February that has to borrow a day from March', () => {
    expect(resolveRange(view({ preset: 'last' }), '2026-03-15')).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
      label: 'Last month, complete',
    });
  });

  it('reads a reversed custom pair low-to-high instead of throwing the view away', () => {
    const range = resolveRange(view({ preset: 'custom', from: '2026-06-30', to: '2026-04-01' }), TODAY);
    expect(range.from).toBe('2026-04-01');
    expect(range.to).toBe('2026-06-30');
  });

  it('falls back to today for a custom row that lost one of its dates, then re-orders it', () => {
    const range = resolveRange(view({ preset: 'custom', to: '2026-05-31' }), TODAY);
    // The missing `from` becomes today, which puts the pair backwards, and the ordering rule
    // above immediately corrects it — a damaged row still resolves to a real period.
    expect(range).toEqual({ from: '2026-05-31', to: TODAY, label: 'Saved custom range' });
    expect(resolveRange(view({ preset: 'custom' }), TODAY)).toEqual({
      from: TODAY,
      to: TODAY,
      label: 'Saved custom range',
    });
  });
});

describe('buildView', () => {
  it('refuses a nameless view, because an unnamed saved view is not a saved view', () => {
    const { view: made, problem } = buildView(
      { name: '   ', report: 'pnl', preset: 'fy' },
      'Owner',
      NOW,
      [],
    );
    expect(made).toBeUndefined();
    expect(problem).toContain('Give the view a name');
  });

  it('refuses a statement this application cannot run', () => {
    const { problem } = buildView(
      { name: 'Anything', report: 'payroll' as ReportView['report'], preset: 'fy' },
      'Owner',
      NOW,
      [],
    );
    expect(problem).toContain('payroll is not a statement');
  });

  it('refuses a name another view already owns, ignoring case, but allows a save over itself', () => {
    const existing = [view({ id: 'rv-a', name: 'Board P&L' })];
    const clash = buildView({ name: 'board p&l', report: 'pnl', preset: 'fy' }, 'Owner', NOW, existing);
    expect(clash.problem).toContain('already exists');
    const overwrite = buildView(
      { name: 'Board P&L', report: 'pnl', preset: 'fy' },
      'Owner',
      NOW,
      existing,
      'rv-a',
    );
    expect(overwrite.problem).toBeUndefined();
    expect(overwrite.view?.id).toBe('rv-a');
    // Replacing a row keeps the original author and date: the view is still the same piece of work.
    expect(overwrite.view?.createdBy).toBe('Owner');
    expect(overwrite.view?.createdAt).toBe(NOW);
  });

  it('refuses a custom range that is incomplete or backwards rather than quietly widening it', () => {
    expect(
      buildView({ name: 'A', report: 'pnl', preset: 'custom', from: '2026-04-01' }, 'Owner', NOW, [])
        .problem,
    ).toContain('needs both a from and a to date');
    expect(
      buildView(
        { name: 'A', report: 'pnl', preset: 'custom', from: '2026-09-01', to: '2026-04-01' },
        'Owner',
        NOW,
        [],
      ).problem,
    ).toContain('from date is after the to date');
  });

  it('keeps only the controls that belong to the statement it saves', () => {
    const { view: made } = buildView(
      {
        name: 'Cash, direct',
        report: 'cash',
        preset: 'month',
        cashMethod: 'direct',
        registerType: 'purchase',
        projectionMonths: 9,
      },
      'Owner',
      NOW,
      [],
    );
    // A cash view carrying a register type would be a row that lies about itself the next time
    // somebody opens it as a sales register.
    expect(made?.cashMethod).toBe('direct');
    expect(made?.registerType).toBeUndefined();
    expect(made?.projectionMonths).toBeUndefined();
    expect(made?.from).toBeUndefined();
  });

  it('writes dates only for a custom preset and clamps the projection horizon on the way in', () => {
    const monthly = buildView({ name: 'B', report: 'pnl', preset: 'month' }, 'Owner', NOW, []).view;
    expect(monthly?.from).toBeUndefined();
    const horizon = buildView(
      { name: 'C', report: 'projection', preset: 'fy', projectionMonths: 40 },
      'Owner',
      NOW,
      [],
    ).view;
    expect(horizon?.projectionMonths).toBe(24);
  });

  it('treats "base" as no basis at all, so a statutory view cannot point at a deleted scenario', () => {
    const { view: made } = buildView(
      { name: 'Statutory trial balance', report: 'trial', preset: 'fy', scenarioId: 'base' },
      'Owner',
      NOW,
      [],
    );
    expect(made?.scenarioId).toBeUndefined();
    expect(viewSummary(books(), made!, TODAY)).toContain('Books as posted');
  });
});

describe('clampMonths', () => {
  it('defaults, floors, ceilings and rounds a horizon', () => {
    expect(clampMonths(undefined)).toBe(6);
    expect(clampMonths(Number.NaN)).toBe(6);
    expect(clampMonths(0)).toBe(1);
    expect(clampMonths(-5)).toBe(1);
    expect(clampMonths(999)).toBe(24);
    expect(clampMonths(3.6)).toBe(4);
  });
});

describe('savedViewProblem', () => {
  it('says nothing about a view that never had a basis', () => {
    expect(savedViewProblem(books(), view())).toBeNull();
  });

  it('names the deleted scenario and says what the view is open on instead', () => {
    const problem = savedViewProblem(books(), view({ scenarioId: 'sc-gone' }));
    expect(problem).toContain('"Board P&L"');
    expect(problem).toContain('sc-gone');
    expect(problem).toContain('It is open on the books as posted.');
  });

  it('stays silent while the basis still exists', () => {
    expect(savedViewProblem(books([scenario()]), view({ scenarioId: 'sc-mgmt' }))).toBeNull();
  });
});

describe('viewSummary', () => {
  it('prints the statement, the resolved period and the basis on one line', () => {
    expect(viewSummary(books(), view(), TODAY)).toBe(
      'Profit and loss · This FY (2026-04-01 to 2026-11-25) · Books as posted',
    );
  });

  it('carries the field that only its own statement uses', () => {
    expect(viewSummary(books(), view({ report: 'cash', cashMethod: 'direct', preset: 'last' }), TODAY)).toContain(
      'direct method',
    );
    expect(viewSummary(books(), view({ report: 'cash', preset: 'last' }), TODAY)).toContain('indirect method');
    expect(viewSummary(books(), view({ report: 'register', registerType: 'purchase' }), TODAY)).toContain(
      'purchases',
    );
    expect(viewSummary(books(), view({ report: 'projection', preset: 'fy' }), TODAY)).toContain('6 months ahead');
  });

  it('says what the saved basis actually did, not just its name', () => {
    const line = viewSummary(
      books([scenario({ includeOptional: true, asOf: '2026-10-31' })]),
      view({ scenarioId: 'sc-mgmt' }),
      TODAY,
    );
    expect(line).toContain('Management — drafts posted, optional records counted, up to 2026-10-31');
  });

  it('degrades to the statutory wording when the basis it points at is gone', () => {
    expect(viewSummary(books(), view({ scenarioId: 'sc-gone' }), TODAY)).toContain('Books as posted');
  });
});

describe('viewControls', () => {
  it('returns the fields the screen has to set to become this view, and nothing else', () => {
    const made = viewControls(
      view({
        preset: 'custom',
        from: '2026-04-01',
        to: '2026-06-30',
        report: 'projection',
        projectionMonths: 12,
        scenarioId: 'sc-mgmt',
        cashMethod: 'direct',
      }),
    );
    expect(made).toEqual({
      preset: 'custom',
      from: '2026-04-01',
      to: '2026-06-30',
      projectionMonths: 12,
      scenarioId: 'sc-mgmt',
      cashMethod: 'direct',
    });
  });

  it('refuses to hand the screen half a custom range', () => {
    expect(viewControls(view({ preset: 'custom', from: '2026-04-01' }))).toEqual({ preset: 'custom' });
  });

  it('round-trips: the controls it returns rebuild a view with the same summary', () => {
    const original = view({ report: 'cash', cashMethod: 'direct', preset: 'custom', from: '2026-01-01', to: '2026-03-31', scenarioId: 'sc-mgmt' });
    const controls = viewControls(original);
    const rebuilt = buildView(
      { name: original.name, report: original.report, ...controls },
      'Owner',
      NOW,
      [],
    ).view;
    expect(viewSummary(books([scenario()]), rebuilt!, TODAY)).toBe(
      viewSummary(books([scenario()]), original, TODAY),
    );
  });
});
