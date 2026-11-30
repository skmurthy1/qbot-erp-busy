import { describe, expect, it } from 'vitest';
import { reducer } from '@/state/reducer';
import { createSeedState } from '@/services/seed';
import { attributeSummary, findUnit, toBase, unitUsage } from '@/lib/units';
import type { PersistedState } from '@/types/state';
import type { ErpDataset, UnitOfMeasure } from '@/types/erp';

/**
 * P-025 / P-166 through `reducer()`: a master data rule the screen enforces but the reducer
 * does not is a rule that breaks the moment someone imports a file or a second company clones
 * a workspace. These cover the refusals, the audit trail, and the two places where a rename or
 * a delete has to reach into the item masters.
 */
const TODAY = '2026-11-25';

function seeded(): { state: PersistedState; clientId: string; dataset: ErpDataset } {
  const state = createSeedState(TODAY);
  const clientId = state.clients[0].id;
  return { state, clientId, dataset: state.erpData[clientId] };
}

function pallet(patch: Partial<UnitOfMeasure> = {}): UnitOfMeasure {
  return { id: 'unit-pallet', name: 'Pallet', uqc: 'box', decimals: 0, ...patch };
}

describe('unit master in the reducer (P-025)', () => {
  it('creates a unit with the statutory code upper-cased and an audit line', () => {
    const { state, clientId, dataset } = seeded();
    const before = dataset.units.length;
    const next = reducer(state, {
      type: 'unit/save',
      clientId,
      unit: pallet(),
      actor: 'Owner',
    });
    const saved = next.erpData[clientId].units;
    expect(saved).toHaveLength(before + 1);
    expect(findUnit(saved, 'Pallet')?.uqc).toBe('BOX');
    expect(saved.find((row) => row.id === 'unit-pallet')?.baseUnit).toBeUndefined();
    const audit = next.erpData[clientId].audit[0];
    expect(audit.actor).toBe('Owner');
    expect(audit.action).toBe('Unit created');
    expect(audit.entity).toBe('Pallet');
    expect(audit.detail).toContain('GST unit BOX');
  });

  it('refuses a second unit with the same name, because a name is how a line finds its unit', () => {
    const { state, clientId, dataset } = seeded();
    const clash = reducer(state, {
      type: 'unit/save',
      clientId,
      unit: pallet({ id: 'unit-other', name: 'box' }),
    });
    expect(clash.erpData[clientId].units).toHaveLength(dataset.units.length);
    expect(clash.erpData[clientId].audit).toHaveLength(dataset.audit.length);
  });

  it('refuses a unit defined in itself', () => {
    const { state, clientId, dataset } = seeded();
    const next = reducer(state, {
      type: 'unit/save',
      clientId,
      unit: pallet({ name: 'Pallet', baseUnit: 'pallet', factor: 3 }),
    });
    expect(next.erpData[clientId].units).toHaveLength(dataset.units.length);
  });

  it('edits a unit in place rather than appending a second row', () => {
    const { state, clientId, dataset } = seeded();
    const box = findUnit(dataset.units, 'Box');
    expect(box).toBeTruthy();
    const next = reducer(state, {
      type: 'unit/save',
      clientId,
      unit: { ...box!, decimals: 2 },
    });
    const saved = next.erpData[clientId].units;
    expect(saved).toHaveLength(dataset.units.length);
    expect(findUnit(saved, 'Box')?.decimals).toBe(2);
    expect(next.erpData[clientId].audit[0]?.action).toBe('Unit updated');
  });

  it('deletes a unit nothing is using', () => {
    const { state, clientId } = seeded();
    const created = reducer(state, { type: 'unit/save', clientId, unit: pallet() });
    const next = reducer(created, { type: 'unit/delete', clientId, unitId: 'unit-pallet' });
    expect(findUnit(next.erpData[clientId].units, 'Pallet')).toBeUndefined();
    expect(next.erpData[clientId].audit[0]?.action).toBe('Unit deleted');
    expect(next.erpData[clientId].audit[0]?.detail).toContain('no item or voucher was using it');
  });

  it('refuses to delete a unit an item master or a day-book line still names', () => {
    const { state, clientId, dataset } = seeded();
    const box = findUnit(dataset.units, 'Box');
    const usage = unitUsage(dataset.stockItems, dataset.vouchers, 'Box');
    expect(usage.items + usage.vouchers).toBeGreaterThan(0);
    const next = reducer(state, { type: 'unit/delete', clientId, unitId: box!.id });
    expect(next.erpData[clientId].units).toHaveLength(dataset.units.length);
    expect(next.erpData[clientId].audit).toHaveLength(dataset.audit.length);
  });

  it('ignores a delete for a unit the company does not have', () => {
    const { state, clientId, dataset } = seeded();
    const next = reducer(state, { type: 'unit/delete', clientId, unitId: 'unit-never' });
    expect(next.erpData[clientId].units).toHaveLength(dataset.units.length);
  });
});

describe('attribute groups in the reducer (P-166)', () => {
  it('creates a group with duplicated values folded out', () => {
    const { state, clientId } = seeded();
    const next = reducer(state, {
      type: 'attribute/save',
      clientId,
      actor: 'Owner',
      dimension: { id: 'att-gauge', name: 'Gauge', values: ['18', ' 18 ', '', '20'] },
    });
    const group = next.erpData[clientId].attributes.find((row) => row.id === 'att-gauge');
    expect(group?.values).toEqual(['18', '20']);
    expect(next.erpData[clientId].audit[0]?.action).toBe('Attribute group created');
    expect(next.erpData[clientId].audit[0]?.detail).toBe('2 values on the pick list');
  });

  it('refuses a second group under the same name', () => {
    const { state, clientId, dataset } = seeded();
    const next = reducer(state, {
      type: 'attribute/save',
      clientId,
      dimension: { id: 'att-brand-2', name: 'brand', values: ['X'] },
    });
    expect(next.erpData[clientId].attributes).toHaveLength(dataset.attributes.length);
  });

  it('moves the item answers when a group is renamed', () => {
    const { state, clientId, dataset } = seeded();
    const brand = dataset.attributes.find((row) => row.name === 'Brand');
    expect(brand).toBeTruthy();
    const original = dataset.stockItems.find((row) => row.attributes?.Brand);
    expect(original?.attributes?.Brand).toBeTruthy();
    const next = reducer(state, {
      type: 'attribute/save',
      clientId,
      dimension: { ...brand!, name: 'Label' },
    });
    const renamed = next.erpData[clientId];
    expect(renamed.attributes.find((row) => row.id === brand!.id)?.name).toBe('Label');
    const moved = renamed.stockItems.find((row) => row.id === original!.id)!;
    expect(moved.attributes?.Brand).toBeUndefined();
    expect(moved.attributes?.Label).toBe(original!.attributes!.Brand);
    expect(renamed.stockItems.every((row) => row.attributes?.Brand === undefined)).toBe(true);
    expect(attributeSummary(moved, renamed.attributes)).toContain(moved.attributes?.Label);
  });

  it('deletes the answers along with the group', () => {
    const { state, clientId, dataset } = seeded();
    const size = dataset.attributes.find((row) => row.name === 'Size');
    expect(size).toBeTruthy();
    const next = reducer(state, { type: 'attribute/delete', clientId, dimensionId: size!.id });
    const after = next.erpData[clientId];
    expect(after.attributes.some((row) => row.id === size!.id)).toBe(false);
    expect(after.stockItems.every((row) => !row.attributes?.Size)).toBe(true);
    // Every item that answered only Size is left with no answers object at all, not an empty one.
    after.stockItems.forEach((row) => {
      if (row.attributes) expect(Object.keys(row.attributes).length).toBeGreaterThan(0);
    });
    expect(after.audit[0]?.action).toBe('Attribute group deleted');
  });
});

describe('the seeded workspace carries both masters', () => {
  it('ships the unit master with its conversions and the three attribute groups', () => {
    const { dataset } = seeded();
    expect(findUnit(dataset.units, 'Carton')?.uqc).toBe('CTN');
    // 1 Carton = 6 Box = 72 Nos, walked through the same chain the item screen uses.
    expect(toBase('Carton', 1, dataset.units)).toBe(72);
    expect(dataset.attributes.map((row) => row.name)).toEqual(['Size', 'Colour', 'Brand']);
    const shirts = dataset.stockItems.find((row) => row.name.toLowerCase().includes('shirt'));
    expect(shirts?.orderUnit).toBe('Box');
    expect(shirts?.orderFactor).toBe(12);
    expect(attributeSummary(shirts!, dataset.attributes)).toContain('Nexora');
  });
});
