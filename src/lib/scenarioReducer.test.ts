import { describe, expect, it } from 'vitest';
import { reducer } from '@/state/reducer';
import { createSeedState } from '@/services/seed';
import { savedViewProblem } from '@/lib/reportViews';
import type { PersistedState } from '@/types/state';
import type { CashPlan, ErpDataset, ReportView, ScenarioView } from '@/types/erp';
import type { DraftViewInput } from '@/lib/reportViews';

/**
 * P-101 / P-096 / P-106 through `reducer()`.
 *
 * These three registers are the only parts of the report shell that have no voucher behind them,
 * which makes them the only parts a bad row can corrupt silently: a basis that counts everything,
 * a plan with no amount, a view with no name. So the store — not just the screen — refuses them,
 * and the refusals are what this file is mostly about. The audit assertions matter for the same
 * reason: an operator who reads a management P&L next month is entitled to see who chose that
 * basis and when.
 */
const TODAY = '2026-11-25';

function seeded(): { state: PersistedState; clientId: string; dataset: ErpDataset } {
  const state = createSeedState(TODAY);
  const clientId = state.clients[0].id;
  return { state, clientId, dataset: state.erpData[clientId] };
}

function basis(patch: Partial<ScenarioView> = {}): Omit<ScenarioView, 'createdBy' | 'createdAt' | 'id'> & {
  id?: string;
} {
  return {
    name: 'Management',
    includeOptional: false,
    includeDrafts: true,
    includeMemorandum: false,
    ...patch,
  };
}

function plan(patch: Partial<CashPlan> = {}): Omit<CashPlan, 'createdBy' | 'createdAt' | 'id'> & { id?: string } {
  return {
    name: 'Bank rent',
    direction: 'out',
    amount: 42000,
    cadence: 'monthly',
    anchor: '2026-12-05',
    active: true,
    ...patch,
  };
}

function draft(patch: Partial<DraftViewInput> = {}): DraftViewInput {
  return { name: 'Board P&L', report: 'pnl', preset: 'fy', ...patch };
}

describe('scenario/save (P-101)', () => {
  it('stores a named basis with its switches as real booleans and an audit line', () => {
    const { state, clientId } = seeded();
    const next = reducer(state, {
      type: 'scenario/save',
      clientId,
      scenario: basis({ id: 'sc-mgmt', cash: { receivableLagDays: 14, badDebtPercent: 2 } }),
      actor: 'Owner',
    });
    const saved = next.erpData[clientId].scenarios ?? [];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      id: 'sc-mgmt',
      name: 'Management',
      includeDrafts: true,
      includeOptional: false,
      includeMemorandum: false,
    });
    expect(saved[0].cash?.receivableLagDays).toBe(14);
    expect(saved[0].createdBy).toBe('Owner');
    expect(typeof saved[0].createdAt).toBe('string');
    const audit = next.erpData[clientId].audit[0];
    expect(audit.action).toBe('Scenario saved');
    expect(audit.entity).toBe('Management');
    expect(audit.detail).toBe('drafts posted');
  });

  it('refuses a basis with no name and writes nothing at all', () => {
    const { state, clientId, dataset } = seeded();
    const next = reducer(state, { type: 'scenario/save', clientId, scenario: basis({ name: '  ' }) });
    expect(next.erpData[clientId].scenarios ?? []).toHaveLength(0);
    expect(next.erpData[clientId].audit).toHaveLength(dataset.audit.length);
  });

  it('refuses a second basis with the same name, because two "Management" rows decide which one a board pack quotes', () => {
    const { state, clientId } = seeded();
    const once = reducer(state, { type: 'scenario/save', clientId, scenario: basis({ id: 'sc-a' }) });
    const twice = reducer(once, {
      type: 'scenario/save',
      clientId,
      scenario: basis({ id: 'sc-b', name: 'management' }),
    });
    expect(twice.erpData[clientId].scenarios).toHaveLength(1);
    expect(twice.erpData[clientId].scenarios?.[0].id).toBe('sc-a');
  });

  it('edits in place and keeps the original author and date', () => {
    const { state, clientId } = seeded();
    const once = reducer(state, { type: 'scenario/save', clientId, scenario: basis({ id: 'sc-a' }), actor: 'Owner' });
    const first = once.erpData[clientId].scenarios?.[0];
    const twice = reducer(once, {
      type: 'scenario/save',
      clientId,
      scenario: basis({ id: 'sc-a', name: 'Management basis', includeOptional: true }),
      actor: 'CA',
    });
    const list = twice.erpData[clientId].scenarios ?? [];
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe('Management basis');
    expect(list[0].includeOptional).toBe(true);
    expect(list[0].createdBy).toBe(first?.createdBy);
    expect(list[0].createdAt).toBe(first?.createdAt);
  });

  it('carries a trimmed note and drops a blank one, so no basis stores an empty string', () => {
    const { state, clientId } = seeded();
    const withNote = reducer(state, {
      type: 'scenario/save',
      clientId,
      scenario: basis({ id: 'sc-a', note: '  Board pack only  ' }),
    });
    expect(withNote.erpData[clientId].scenarios?.[0].note).toBe('Board pack only');
    const without = reducer(withNote, {
      type: 'scenario/save',
      clientId,
      scenario: basis({ id: 'sc-a', note: '   ', asOf: '2026-10-31' }),
    });
    const row = without.erpData[clientId].scenarios?.[0];
    expect(row?.note).toBeUndefined();
    expect(row?.asOf).toBe('2026-10-31');
    expect(without.erpData[clientId].audit[0].detail).toContain('cut off at 2026-10-31');
  });

  it('says out loud when a basis changes nothing, instead of saving a silent duplicate of the books', () => {
    const { state, clientId } = seeded();
    const next = reducer(state, {
      type: 'scenario/save',
      clientId,
      scenario: basis({ id: 'sc-x', includeDrafts: false }),
    });
    expect(next.erpData[clientId].audit[0].detail).toBe(
      'no documents added — this basis reads the same books',
    );
  });
});

describe('scenario/delete and scenario/select (P-101)', () => {
  it('selects a basis that exists and reads "base" as the statutory clearing', () => {
    const { state, clientId } = seeded();
    const saved = reducer(state, { type: 'scenario/save', clientId, scenario: basis({ id: 'sc-mgmt' }) });
    const picked = reducer(saved, { type: 'scenario/select', clientId, scenarioId: 'sc-mgmt', actor: 'CA' });
    expect(picked.erpData[clientId].activeScenarioId).toBe('sc-mgmt');
    expect(picked.erpData[clientId].audit[0]).toMatchObject({
      action: 'Scenario selected',
      entity: 'Management',
      actor: 'CA',
    });
    expect(reducer(picked, { type: 'scenario/select', clientId, scenarioId: 'base' }).erpData[clientId].activeScenarioId).toBeUndefined();
    expect(reducer(picked, { type: 'scenario/select', clientId }).erpData[clientId].activeScenarioId).toBeUndefined();
  });

  it('refuses to select a basis that is not there — the one failure this feature cannot allow', () => {
    const { state, clientId, dataset } = seeded();
    const next = reducer(state, { type: 'scenario/select', clientId, scenarioId: 'sc-ghost' });
    expect(next.erpData[clientId].activeScenarioId).toBeUndefined();
    expect(next.erpData[clientId].audit).toHaveLength(dataset.audit.length);
  });

  it('writes no audit line for a selection that changes nothing', () => {
    const { state, clientId } = seeded();
    const saved = reducer(state, { type: 'scenario/save', clientId, scenario: basis({ id: 'sc-mgmt' }) });
    const picked = reducer(saved, { type: 'scenario/select', clientId, scenarioId: 'sc-mgmt' });
    const before = picked.erpData[clientId].audit.length;
    const again = reducer(picked, { type: 'scenario/select', clientId, scenarioId: 'sc-mgmt' });
    expect(again).toBe(picked);
    expect(again.erpData[clientId].audit).toHaveLength(before);
  });

  it('drops the row, clears the active basis, and leaves the saved views pointing at nothing', () => {
    const { state, clientId } = seeded();
    const saved = reducer(state, { type: 'scenario/save', clientId, scenario: basis({ id: 'sc-mgmt' }) });
    const selected = reducer(saved, { type: 'scenario/select', clientId, scenarioId: 'sc-mgmt' });
    const withView = reducer(selected, {
      type: 'report/save-view',
      clientId,
      view: draft({ name: 'Management P&L', scenarioId: 'sc-mgmt' }),
    });
    const deleted = reducer(withView, { type: 'scenario/delete', clientId, scenarioId: 'sc-mgmt' });
    const dataset = deleted.erpData[clientId];
    expect(dataset.scenarios).toHaveLength(0);
    expect(dataset.activeScenarioId).toBeUndefined();
    // The view survives with its dangling reference, and `savedViewProblem` is what tells the
    // operator about it when the report opens — deleting a basis must not rewrite someone's work.
    expect(dataset.reportViews).toHaveLength(1);
    expect(dataset.audit[0]).toMatchObject({
      action: 'Scenario deleted',
      entity: 'Management',
      detail: '1 saved view now open on the books as posted',
    });
    expect(savedViewProblem(dataset, dataset.reportViews?.[0] as ReportView)).toContain('has been deleted');
  });

  it('refuses to delete a basis that does not exist', () => {
    const { state, clientId, dataset } = seeded();
    const next = reducer(state, { type: 'scenario/delete', clientId, scenarioId: 'sc-nope' });
    expect(next).toBe(state);
    expect(next.erpData[clientId].audit).toHaveLength(dataset.audit.length);
  });
});

describe('cashPlan/save and cashPlan/delete (P-096)', () => {
  it('saves a plan row with a rounded amount and the source it came from', () => {
    const { state, clientId } = seeded();
    const next = reducer(state, {
      type: 'cashPlan/save',
      clientId,
      plan: plan({ id: 'cp-rent', amount: 42000.567, source: 'Rent agreement', headName: 'Rent (office)' }),
      actor: 'Owner',
    });
    const saved = next.erpData[clientId].cashPlans ?? [];
    expect(saved).toHaveLength(1);
    expect(saved[0].amount).toBe(42000.57);
    expect(saved[0].cadence).toBe('monthly');
    expect(saved[0].source).toBe('Rent agreement');
    expect(next.erpData[clientId].audit[0]).toMatchObject({
      action: 'Cash plan saved',
      entity: 'Bank rent',
      detail: 'Payment of ₹42000.57 · monthly from 2026-12-05',
    });
  });

  it('refuses a row with no name, no amount, a zero or negative amount, or an amount that is not a number', () => {
    const cases = [
      plan({ name: '' }),
      plan({ amount: 0 }),
      plan({ amount: -500 }),
      plan({ amount: Number.NaN }),
      plan({ amount: 'cheap' as unknown as number }),
    ];
    for (const bad of cases) {
      const { state, clientId, dataset } = seeded();
      const next = reducer(state, { type: 'cashPlan/save', clientId, plan: bad });
      expect(next.erpData[clientId].cashPlans ?? []).toHaveLength(0);
      expect(next.erpData[clientId].audit).toHaveLength(dataset.audit.length);
    }
  });

  it('refuses an anchor that is not a real day, because a plan with no due date projects nothing', () => {
    // '2026-13-05' and '2026-02-30' both match a `YYYY-MM-DD` shape. Only the calendar knows that
    // neither day exists, and a projection anchored on one repeats a movement that can never arrive.
    const anchors = ['2026-13-05', '2026-02-30', '2027-02-29', 'December', '2026-1-5', '', undefined];
    for (const anchor of anchors) {
      const { state, clientId } = seeded();
      const next = reducer(state, {
        type: 'cashPlan/save',
        clientId,
        plan: plan({ anchor: anchor as string }),
      });
      expect(next.erpData[clientId].cashPlans ?? []).toHaveLength(0);
    }
    // The day that does exist in a leap February still saves, so the guard is not a blanket "no 29th".
    const { state, clientId } = seeded();
    const leap = reducer(state, { type: 'cashPlan/save', clientId, plan: plan({ anchor: '2028-02-29' }) });
    expect(leap.erpData[clientId].cashPlans ?? []).toHaveLength(1);
  });

  it('coerces an unknown cadence and direction instead of storing a row the engine cannot read', () => {
    const { state, clientId } = seeded();
    const next = reducer(state, {
      type: 'cashPlan/save',
      clientId,
      plan: plan({ cadence: 'weekly' as CashPlan['cadence'], direction: 'inward' as CashPlan['direction'] }),
    });
    const saved = next.erpData[clientId].cashPlans?.[0];
    expect(saved?.cadence).toBe('once');
    expect(saved?.direction).toBe('out');
    expect(saved?.active).toBe(true);
  });

  it('keeps a paused row paused — a plan somebody switched off must not start projecting again', () => {
    const { state, clientId } = seeded();
    const next = reducer(state, { type: 'cashPlan/save', clientId, plan: plan({ active: false }) });
    expect(next.erpData[clientId].cashPlans?.[0].active).toBe(false);
  });

  it('edits a plan in place and drops blank note, head and source fields', () => {
    const { state, clientId } = seeded();
    const once = reducer(state, {
      type: 'cashPlan/save',
      clientId,
      plan: plan({ id: 'cp-rent', note: ' agreed 2026 ', source: 'Rent agreement' }),
    });
    const first = once.erpData[clientId].cashPlans?.[0];
    const twice = reducer(once, {
      type: 'cashPlan/save',
      clientId,
      plan: plan({ id: 'cp-rent', amount: 45000, note: '  ', source: '', headName: '  ' }),
    });
    const list = twice.erpData[clientId].cashPlans ?? [];
    expect(list).toHaveLength(1);
    expect(list[0].amount).toBe(45000);
    expect(list[0].note).toBeUndefined();
    expect(list[0].source).toBeUndefined();
    expect(list[0].headName).toBeUndefined();
    expect(list[0].createdBy).toBe(first?.createdBy);
    expect(list[0].createdAt).toBe(first?.createdAt);
  });

  it('deletes a plan and says what it removes from the projection; an unknown id does nothing', () => {
    const { state, clientId } = seeded();
    const saved = reducer(state, {
      type: 'cashPlan/save',
      clientId,
      plan: plan({ id: 'cp-emi', name: 'Loan EMI', direction: 'out', amount: 18500, cadence: 'monthly' }),
    });
    const deleted = reducer(saved, { type: 'cashPlan/delete', clientId, planId: 'cp-emi' });
    expect(deleted.erpData[clientId].cashPlans).toHaveLength(0);
    expect(deleted.erpData[clientId].audit[0].detail).toBe(
      '₹18500.00 out · monthly removed from the projection',
    );
    expect(reducer(deleted, { type: 'cashPlan/delete', clientId, planId: 'cp-ghost' })).toBe(deleted);
  });
});

describe('report/save-view and report/delete-view (P-106)', () => {
  it('saves a view the shell can reopen, with the basis named on the audit line', () => {
    const { state, clientId } = seeded();
    const saved = reducer(state, {
      type: 'scenario/save',
      clientId,
      scenario: basis({ id: 'sc-mgmt' }),
    });
    const next = reducer(saved, {
      type: 'report/save-view',
      clientId,
      view: draft({
        name: '  Management cash, direct  ',
        report: 'cash',
        preset: 'custom',
        from: '2026-04-01',
        to: '2026-09-30',
        cashMethod: 'direct',
        scenarioId: 'sc-mgmt',
      }),
      actor: 'CA',
    });
    const views = next.erpData[clientId].reportViews ?? [];
    expect(views).toHaveLength(1);
    expect(views[0].name).toBe('Management cash, direct');
    expect(views[0]).toMatchObject({ report: 'cash', preset: 'custom', cashMethod: 'direct', scenarioId: 'sc-mgmt' });
    expect(views[0].registerType).toBeUndefined();
    expect(next.erpData[clientId].audit[0]).toMatchObject({
      action: 'Report view saved',
      entity: 'Management cash, direct',
      detail: 'Cash flow · Custom range · sc-mgmt',
      actor: 'CA',
    });
  });

  it('refuses every draft the library refuses, so the screen and the store cannot disagree', () => {
    const cases: DraftViewInput[] = [
      draft({ name: '' }),
      draft({ report: 'budget' as ReportView['report'] }),
      draft({ name: 'Dup', report: 'pnl', preset: 'custom', from: '2026-04-01' }),
      draft({ name: 'Dup', report: 'pnl', preset: 'custom', from: '2026-09-01', to: '2026-04-01' }),
    ];
    for (const bad of cases) {
      const { state, clientId } = seeded();
      const next = reducer(state, { type: 'report/save-view', clientId, view: bad });
      expect(next.erpData[clientId].reportViews ?? []).toHaveLength(0);
    }
  });

  it('refuses a name another view holds and overwrites in place when told to replace', () => {
    const { state, clientId } = seeded();
    const first = reducer(state, {
      type: 'report/save-view',
      clientId,
      view: draft({ name: 'Board P&L', report: 'pnl', preset: 'fy' }),
    });
    const id = first.erpData[clientId].reportViews?.[0].id as string;
    const clash = reducer(first, { type: 'report/save-view', clientId, view: draft({ name: 'board p&l' }) });
    expect(clash.erpData[clientId].reportViews).toHaveLength(1);
    const replaced = reducer(first, {
      type: 'report/save-view',
      clientId,
      view: draft({ name: 'Board P&L', report: 'pnl', preset: 'last' }),
      replaceId: id,
    });
    const views = replaced.erpData[clientId].reportViews ?? [];
    expect(views).toHaveLength(1);
    expect(views[0].id).toBe(id);
    expect(views[0].preset).toBe('last');
  });

  it('deletes a view with its statement on the audit line; an unknown id changes nothing', () => {
    const { state, clientId } = seeded();
    const saved = reducer(state, {
      type: 'report/save-view',
      clientId,
      view: draft({ name: 'GST sweep', report: 'gst', preset: 'last' }),
    });
    const id = saved.erpData[clientId].reportViews?.[0].id as string;
    const deleted = reducer(saved, { type: 'report/delete-view', clientId, viewId: id });
    expect(deleted.erpData[clientId].reportViews).toHaveLength(0);
    expect(deleted.erpData[clientId].audit[0]).toMatchObject({
      action: 'Report view deleted',
      entity: 'GST sweep',
      detail: 'GST summary · Last month',
    });
    expect(reducer(deleted, { type: 'report/delete-view', clientId, viewId: id })).toBe(deleted);
  });
});
