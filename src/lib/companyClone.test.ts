import { describe, expect, it } from 'vitest';
import {
  ALL_CLONE_TABLES,
  CLONE_TABLES,
  DEFAULT_CLONE_SWITCHES,
  buildClone,
  isCloneEmpty,
  planClone,
  type CloneTable,
} from '@/lib/companyClone';
import { emptyDataset } from '@/lib/dataset';
import { newPrintTemplate } from '@/lib/printTemplates';
import { attributeSummary } from '@/lib/units';
import type { ErpDataset, Godown, LedgerAccount } from '@/types/erp';

/**
 * P-214 — the master clone. These tests are the contract the screen depends on: the preview
 * is the write, names are the identity, and money or bank details never travel unless the
 * operator asks for them by name.
 */

const TODAY = '2026-11-17';
const NOW = '2026-11-17T09:00:00.000Z';

function fresh(): ErpDataset {
  return emptyDataset(TODAY);
}

function account(partial: Partial<LedgerAccount> & { name: string }): LedgerAccount {
  return {
    id: `acc-${partial.name}`,
    group: 'expense',
    openingBalance: 0,
    openingType: 'dr',
    ...partial,
  };
}

/** A source company that holds something in every cloneable table. */
function rich(): ErpDataset {
  const source = fresh();
  source.godowns = [
    { id: 'gdw-1', name: 'Main godown', isPrimary: true },
    { id: 'gdw-2', name: 'Chennai rack' },
  ];
  source.costCentres = [
    { id: 'cc-1', name: 'Warehouse', category: 'Branch' },
    { id: 'cc-2', name: 'Export desk', notes: 'opened in 2025' },
  ];
  source.interestSchemes = [
    { id: 'int-1', name: 'Partner current 9%', mode: 'simple', rate: 9, basis: 365, rounding: 'monthly', appliesTo: 'both', minDueDays: 30 },
  ];
  source.currencies = [
    { code: 'inr', name: 'Indian Rupee', symbol: '₹' },
    { code: 'aed', name: 'UAE Dirham', symbol: 'AED' },
  ];
  // P-025 / P-166 — two masters the item rows below point at by name. 'Carton' converts to
  // 'Box', which every company already ships with, so the clone keeps the conversion.
  source.units = [
    ...source.units,
    { id: 'unit-carton', name: 'Carton', uqc: 'NOS', decimals: 0, baseUnit: 'Box', factor: 6 },
  ];
  source.attributes = [
    { id: 'att-brand', name: 'Brand', values: ['Arvind', 'Berry'] },
    { id: 'att-size', name: 'Size', values: ['60', '64'] },
  ];
  source.accounts = [
    account({ name: 'Travelling', openingBalance: 12000, openingType: 'dr' }),
    account({ name: 'Union Bank of India', group: 'bank', bank: { bankName: 'Union', accountNo: '1234567890', ifsc: 'UBIN0539111' } }),
    account({ name: 'Raju (partner)', group: 'capital', interestSchemeId: 'int-1' }),
    account({ name: 'Sales', group: 'sales' }),
  ];
  source.stockItems = [
    { id: 'stk-1', name: 'Cotton greige fabric', sku: 'CGF-60', hsn: '5208', unit: 'Mtr', gstRate: 5, openingQty: 600, openingRate: 70, reorderLevel: 100, godown: 'Chennai rack', orderUnit: 'Box', orderFactor: 12, attributes: { Brand: 'Arvind', Size: '60' } },
    { id: 'stk-2', name: 'Zoom chair', sku: 'ZC-1', hsn: '9401', unit: 'Nos', gstRate: 18, openingQty: 0, openingRate: 0, reorderLevel: 0, godown: 'Missing godown' },
  ];
  source.defaults = [
    { voucherType: 'sales', debitLedger: 'Trade Receivable', creditLedger: 'Sales', costCentreId: 'cc-1' },
    { voucherType: 'payment', debitLedger: 'Travelling', creditLedger: 'Bank' },
  ];
  source.printTemplates = [
    ...source.printTemplates,
    { ...newPrintTemplate('Retail slip'), id: 'tpl-own', builtIn: false, createdAt: NOW },
  ];
  // Flipped rather than set, so the fixture stays right whichever way the defaults move.
  source.features = {
    ...source.features,
    fixedAssets: !source.features.fixedAssets,
    interest: !source.features.interest,
  };
  source.config = { ...source.config, entryMode: 'inventory', printCopies: 3 };
  return source;
}

describe('clone table registry', () => {
  it('offers every table the clone can carry', () => {
    expect(ALL_CLONE_TABLES).toEqual(CLONE_TABLES.map((row) => row.table));
    expect(ALL_CLONE_TABLES).toHaveLength(12);
    expect(new Set(ALL_CLONE_TABLES).size).toBe(12);
  });

  it('lists reference tables before the rows that point at them', () => {
    const order = ALL_CLONE_TABLES;
    expect(order.indexOf('godowns')).toBeLessThan(order.indexOf('stockItems'));
    expect(order.indexOf('costCentres')).toBeLessThan(order.indexOf('defaults'));
    expect(order.indexOf('interestSchemes')).toBeLessThan(order.indexOf('accounts'));
    // P-025 / P-166 — an item names its unit and answers its attribute groups, so both
    // masters have to arrive before the items that reference them.
    expect(order.indexOf('units')).toBeLessThan(order.indexOf('stockItems'));
    expect(order.indexOf('attributes')).toBeLessThan(order.indexOf('stockItems'));
  });

  it('defaults to carrying neither openings nor bank details', () => {
    expect(DEFAULT_CLONE_SWITCHES).toEqual({ carryOpening: false, carryBank: false });
  });
});

describe('planClone', () => {
  it('finds nothing to add when the two companies are alike', () => {
    const plan = planClone(fresh(), fresh(), ALL_CLONE_TABLES, DEFAULT_CLONE_SWITCHES, NOW);
    expect(plan.addTotal).toBe(0);
    expect(isCloneEmpty(plan)).toBe(true);
    // The two companies do hold the same rows, so the skips are counted rather than hidden.
    expect(plan.skipTotal).toBeGreaterThan(0);
    expect(plan.rows.find((row) => row.table === 'accounts')).toMatchObject({ add: 0, skip: 15 });
  });

  it('counts every source row as add or skip', () => {
    const plan = planClone(rich(), fresh(), ALL_CLONE_TABLES, DEFAULT_CLONE_SWITCHES, NOW);
    for (const line of plan.rows) {
      expect(line.add + line.skip).toBe(line.total);
      expect(line.add).toBeLessThanOrEqual(line.total);
    }
    expect(plan.rows.find((row) => row.table === 'godowns')).toMatchObject({ total: 2, add: 1, skip: 1 });
    expect(plan.rows.find((row) => row.table === 'stockItems')).toMatchObject({ total: 2, add: 2, skip: 0 });
    // The standard tax invoice exists in both charts under the same name.
    expect(plan.rows.find((row) => row.table === 'printTemplates')?.add).toBe(1);
  });

  it('reports tables that were not selected as empty rows', () => {
    const plan = planClone(rich(), fresh(), ['accounts'], DEFAULT_CLONE_SWITCHES, NOW);
    expect(plan.rows).toHaveLength(CLONE_TABLES.length);
    expect(plan.rows.filter((row) => row.table !== 'accounts').every((row) => row.total === 0 && row.add === 0)).toBe(true);
    expect(plan.addTotal).toBe(plan.rows.find((row) => row.table === 'accounts')?.add);
  });

  it('treats an identical feature switch-set as already present', () => {
    const same = planClone(fresh(), fresh(), ['features', 'config'], DEFAULT_CLONE_SWITCHES, NOW);
    expect(same.rows.find((row) => row.table === 'features')).toMatchObject({ total: 1, add: 0, skip: 1 });
    const different = planClone(rich(), fresh(), ['features'], DEFAULT_CLONE_SWITCHES, NOW);
    expect(different.rows.find((row) => row.table === 'features')).toMatchObject({ total: 1, add: 1, skip: 0 });
  });

  it('warns about what it deliberately leaves behind', () => {
    const plan = planClone(rich(), fresh(), ALL_CLONE_TABLES, DEFAULT_CLONE_SWITCHES, NOW);
    expect(plan.warnings).toHaveLength(3);
    expect(plan.warnings.join(' ')).toContain('opening balance is left at zero');
    expect(plan.warnings.join(' ')).toContain('without an account number or IFSC');
    // Only 'Missing godown' cannot be carried: 'Chennai rack' arrives with the godowns.
    expect(plan.warnings.join(' ')).toContain('1 stock item uses the primary godown');
  });
});

describe('buildClone', () => {
  it('adds exactly the rows the preview counted', () => {
    const source = rich();
    const target = fresh();
    const plan = planClone(source, target, ALL_CLONE_TABLES, DEFAULT_CLONE_SWITCHES, NOW);
    const outcome = buildClone(source, target, ALL_CLONE_TABLES, DEFAULT_CLONE_SWITCHES, NOW);
    expect(outcome.plan).toEqual(plan);
    const added = outcome.dataset.accounts.length - target.accounts.length;
    expect(added).toBe(plan.rows.find((row) => row.table === 'accounts')?.add);
  });

  it('leaves the transactions and fiscal state of the target alone', () => {
    const target = fresh();
    target.vouchers = [
      {
        id: 'v-1',
        clientId: 'cl-x',
        number: 'SAL/2026-27/0001',
        type: 'sales',
        date: '2026-11-10',
        partyName: 'Mehta Garments',
        lines: [],
        subtotal: 100,
        cgst: 9,
        sgst: 9,
        igst: 0,
        total: 118,
        createdAt: NOW,
      },
    ];
    target.audit = [{ id: 'aud-1', at: NOW, actor: 'Owner', action: 'Kept', entity: 'x', detail: 'y' }];
    target.period = { from: '2026-04-01', to: '2027-03-31', label: 'FY 2026-27' };
    target.operators = [];
    const before = JSON.stringify({ vouchers: target.vouchers, audit: target.audit, period: target.period });
    const outcome = buildClone(rich(), target, ALL_CLONE_TABLES, { carryOpening: true, carryBank: true }, NOW);
    expect(JSON.stringify({ vouchers: outcome.dataset.vouchers, audit: outcome.dataset.audit, period: outcome.dataset.period })).toBe(before);
  });

  it('matches names ignoring case and padding', () => {
    const source = fresh();
    source.accounts = [account({ name: '  TRAVELLING  ' })];
    const target = fresh();
    target.accounts = [...target.accounts, account({ name: 'travelling' })];
    const plan = planClone(source, target, ['accounts'], DEFAULT_CLONE_SWITCHES, NOW);
    expect(plan.addTotal).toBe(0);
    expect(plan.rows.find((row) => row.table === 'accounts')).toMatchObject({ total: 1, add: 0, skip: 1 });
  });

  it('never reuses a source id and keeps the target ids untouched', () => {
    const source = rich();
    const target = fresh();
    const held = target.accounts.map((row) => row.id);
    const outcome = buildClone(source, target, ['accounts', 'godowns', 'costCentres', 'stockItems'], DEFAULT_CLONE_SWITCHES, NOW);
    const added = outcome.dataset.accounts.filter((row) => !held.includes(row.id));
    expect(added.length).toBeGreaterThan(0);
    expect(added.some((row) => source.accounts.some((candidate) => candidate.id === row.id))).toBe(false);
    expect(outcome.dataset.accounts.filter((row) => held.includes(row.id)).map((row) => row.id).sort()).toEqual([...held].sort());
    const ids = [...outcome.dataset.godowns, ...outcome.dataset.costCentres, ...outcome.dataset.stockItems].map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('drops opening balances and bank details unless asked, and carries them when asked', () => {
    const source = rich();
    const plain = buildClone(source, fresh(), ['accounts', 'stockItems'], DEFAULT_CLONE_SWITCHES, NOW).dataset;
    const travelling = plain.accounts.find((row) => row.name === 'Travelling');
    expect(travelling?.openingBalance).toBe(0);
    expect(travelling?.openingType).toBe('dr');
    expect(plain.accounts.find((row) => row.name === 'Union Bank of India')?.bank).toBeUndefined();
    expect(plain.stockItems.find((row) => row.name === 'Cotton greige fabric')).toMatchObject({ openingQty: 0, openingRate: 0 });

    const carried = buildClone(source, fresh(), ['accounts', 'stockItems'], { carryOpening: true, carryBank: true }, NOW).dataset;
    expect(carried.accounts.find((row) => row.name === 'Travelling')?.openingBalance).toBe(12000);
    expect(carried.accounts.find((row) => row.name === 'Union Bank of India')?.bank).toMatchObject({ ifsc: 'UBIN0539111' });
    expect(carried.stockItems.find((row) => row.name === 'Cotton greige fabric')).toMatchObject({ openingQty: 600, openingRate: 70 });
  });

  it('keeps exactly one primary godown', () => {
    const source = rich();
    source.godowns = [{ id: 'gdw-2', name: 'Chennai rack', isPrimary: true }];
    const outcome = buildClone(source, fresh(), ['godowns'], DEFAULT_CLONE_SWITCHES, NOW).dataset;
    expect(outcome.godowns.filter((row: Godown) => row.isPrimary)).toHaveLength(1);
    expect(outcome.godowns.find((row) => row.name === 'Chennai rack')?.isPrimary).toBeFalsy();
  });

  it('re-points stock to the primary godown when the source godown is not cloned', () => {
    const plan = planClone(rich(), fresh(), ['stockItems'], DEFAULT_CLONE_SWITCHES, NOW);
    expect(plan.warnings.join(' ')).toContain('primary godown');
    const outcome = buildClone(rich(), fresh(), ['stockItems'], DEFAULT_CLONE_SWITCHES, NOW).dataset;
    expect(outcome.stockItems.map((row) => row.godown).sort()).toEqual(['Main godown', 'Main godown']);
  });

  it('keeps the source godown when the godowns are cloned too', () => {
    const outcome = buildClone(rich(), fresh(), ['godowns', 'stockItems'], DEFAULT_CLONE_SWITCHES, NOW).dataset;
    expect(outcome.stockItems.find((row) => row.name === 'Cotton greige fabric')?.godown).toBe('Chennai rack');
    expect(outcome.godowns.map((row) => row.name)).toContain('Chennai rack');
  });

  it('re-points a default entry at the target cost centre, not the source one', () => {
    const target = fresh();
    target.costCentres = [{ id: 'cc-target', name: 'Warehouse', category: 'Old name' }];
    const outcome = buildClone(rich(), target, ['costCentres', 'defaults'], DEFAULT_CLONE_SWITCHES, NOW).dataset;
    const entry = outcome.defaults.find((row) => row.voucherType === 'sales');
    expect(entry?.costCentreId).toBe('cc-target');
    // The centre already existed under the same name, so no duplicate was added.
    expect(outcome.costCentres.filter((row) => row.name === 'Warehouse')).toHaveLength(1);
  });

  it('drops a cost centre reference that cannot be carried across', () => {
    const plan = planClone(rich(), fresh(), ['defaults'], DEFAULT_CLONE_SWITCHES, NOW);
    expect(plan.warnings.join(' ')).toContain('cost centre');
    const outcome = buildClone(rich(), fresh(), ['defaults'], DEFAULT_CLONE_SWITCHES, NOW).dataset;
    expect(outcome.defaults.find((row) => row.voucherType === 'sales')?.costCentreId).toBeUndefined();
    expect(outcome.defaults).toHaveLength(2);
  });

  it('re-points an interest scheme by name, and drops it when the scheme was not cloned', () => {
    const withScheme = buildClone(rich(), fresh(), ['interestSchemes', 'accounts'], DEFAULT_CLONE_SWITCHES, NOW);
    const schemeId = withScheme.dataset.interestSchemes.find((row) => row.name === 'Partner current 9%')?.id;
    expect(schemeId).toBeTruthy();
    expect(withScheme.dataset.accounts.find((row) => row.name === 'Raju (partner)')?.interestSchemeId).toBe(schemeId);

    const withoutScheme = buildClone(rich(), fresh(), ['accounts'], DEFAULT_CLONE_SWITCHES, NOW);
    expect(withoutScheme.dataset.accounts.find((row) => row.name === 'Raju (partner)')?.interestSchemeId).toBeUndefined();
    expect(withoutScheme.plan.warnings.join(' ')).toContain('interest scheme');
  });

  it('keys currencies on the code and upper-cases it', () => {
    const outcome = buildClone(rich(), fresh(), ['currencies'], DEFAULT_CLONE_SWITCHES, NOW).dataset;
    expect(outcome.currencies.some((row) => row.code.toUpperCase() === 'INR')).toBe(true);
    expect(outcome.currencies.filter((row) => row.code.toUpperCase() === 'INR')).toHaveLength(1);
    expect(outcome.currencies.find((row) => row.code === 'AED')?.name).toBe('UAE Dirham');
  });

  // P-025 — the unit master is a reference table, so it clones like a currency: by name,
  // with a new id and the statutory code and conversion intact.
  it('clones units by name and keeps the GST code and the conversion', () => {
    const target = fresh();
    const outcome = buildClone(rich(), target, ['units'], DEFAULT_CLONE_SWITCHES, NOW);
    const carton = outcome.dataset.units.find((row) => row.name === 'Carton');
    expect(carton).toMatchObject({ uqc: 'NOS', decimals: 0, baseUnit: 'Box', factor: 6 });
    expect(carton?.id).not.toBe('unit-carton');
    // The built-in list is already in both companies, so nothing is doubled up.
    expect(outcome.dataset.units.filter((row) => row.name === 'Kg')).toHaveLength(
      target.units.filter((row) => row.name === 'Kg').length,
    );
    expect(outcome.plan.rows.find((row) => row.table === 'units')?.add).toBe(1);
  });

  it('drops a unit conversion whose base unit is not cloned', () => {
    const source = rich();
    source.units = [...source.units, { id: 'unit-pallet', name: 'Pallet', uqc: 'STR', decimals: 0, baseUnit: 'Skip', factor: 40 }];
    const outcome = buildClone(source, fresh(), ['units'], DEFAULT_CLONE_SWITCHES, NOW);
    const moved = outcome.dataset.units.find((row) => row.name === 'Pallet');
    expect(moved?.baseUnit).toBeUndefined();
    expect(moved?.factor).toBeUndefined();
    expect(outcome.plan.warnings.join(' ')).toContain('base unit');
  });

  // P-166 — a group is only half the answer; the item's saved value has to read back through
  // the group that arrived with it.
  it('clones attribute groups so the item answers still read', () => {
    const outcome = buildClone(rich(), fresh(), ['attributes', 'stockItems'], DEFAULT_CLONE_SWITCHES, NOW).dataset;
    const brand = outcome.attributes.find((row) => row.name === 'Brand');
    expect(brand?.values).toEqual(['Arvind', 'Berry']);
    const item = outcome.stockItems.find((row) => row.name === 'Cotton greige fabric');
    expect(item?.attributes).toEqual({ Brand: 'Arvind', Size: '60' });
    expect(attributeSummary(item!, outcome.attributes)).toContain('Arvind');
  });

  it('skips an attribute group the target already holds under the same name', () => {
    const target = fresh();
    target.attributes = [{ id: 'att-target', name: 'brand', values: ['Other'] }];
    const plan = planClone(rich(), target, ['attributes'], DEFAULT_CLONE_SWITCHES, NOW);
    expect(plan.rows.find((row) => row.table === 'attributes')).toMatchObject({ total: 2, add: 1, skip: 1 });
  });

  it('lands print sheets as firm sheets with a fresh id and the copy date', () => {
    const outcome = buildClone(rich(), fresh(), ['printTemplates'], DEFAULT_CLONE_SWITCHES, NOW);
    const sheet = outcome.dataset.printTemplates.find((row) => row.name === 'Retail slip');
    expect(sheet).toMatchObject({ builtIn: false, createdAt: NOW });
    expect(sheet?.id).not.toBe('tpl-own');
    expect(outcome.dataset.printTemplates.filter((row) => row.builtIn)).toHaveLength(fresh().printTemplates.length);
  });

  it('copies F11 switches wholesale but never rewrites the base currency of a live company', () => {
    const source = rich();
    const outcome = buildClone(source, fresh(), ['features', 'config'], DEFAULT_CLONE_SWITCHES, NOW);
    expect(outcome.dataset.features).toEqual(source.features);
    expect(outcome.dataset.features).not.toEqual(fresh().features);
    expect(outcome.dataset.config.entryMode).toBe('inventory');
    expect(outcome.dataset.config.printCopies).toBe(3);
    expect(outcome.plan.warnings).toHaveLength(0);

    const liveSource = rich();
    liveSource.config = { ...liveSource.config, baseCurrency: 'USD', amountDecimals: 0 };
    const target = fresh();
    target.vouchers = [
      {
        id: 'v-9',
        clientId: 'cl-y',
        number: 'SAL/2026-27/0009',
        type: 'sales',
        date: '2026-11-09',
        partyName: 'Anand Pharma',
        lines: [],
        subtotal: 500,
        cgst: 45,
        sgst: 45,
        igst: 0,
        total: 590,
        createdAt: NOW,
      },
    ];
    const guarded = buildClone(liveSource, target, ['config'], DEFAULT_CLONE_SWITCHES, NOW);
    expect(guarded.dataset.config.baseCurrency).toBe(target.config.baseCurrency);
    expect(guarded.dataset.config.amountDecimals).toBe(target.config.amountDecimals);
    expect(guarded.dataset.config.entryMode).toBe('inventory');
    expect(guarded.plan.warnings.join(' ')).toContain('Base currency');
  });

  it('returns the target untouched when the tables selected are all already present', () => {
    const target = fresh();
    const outcome = buildClone(target, target, ALL_CLONE_TABLES, DEFAULT_CLONE_SWITCHES, NOW);
    expect(outcome.dataset).toEqual(target);
    expect(outcome.plan.addTotal).toBe(0);
    expect(isCloneEmpty(outcome.plan)).toBe(true);
  });
});

describe('clone selectivity', () => {
  it('only touches the tables that were picked', () => {
    const target = fresh();
    const outcome = buildClone(rich(), target, ['stockItems'], DEFAULT_CLONE_SWITCHES, NOW).dataset;
    expect(outcome.stockItems).toHaveLength(2);
    expect(outcome.accounts).toEqual(target.accounts);
    expect(outcome.godowns).toEqual(target.godowns);
    expect(outcome.units).toEqual(target.units);
    expect(outcome.attributes).toEqual(target.attributes);
    expect(outcome.defaults).toEqual(target.defaults);
    expect(outcome.features).toEqual(target.features);
    expect(outcome.config).toEqual(target.config);
  });

  it('is repeatable: a second clone of the same pair adds nothing', () => {
    const source = rich();
    const once = buildClone(source, fresh(), ALL_CLONE_TABLES, DEFAULT_CLONE_SWITCHES, NOW).dataset;
    const twice = planClone(source, once, ALL_CLONE_TABLES, DEFAULT_CLONE_SWITCHES, NOW);
    expect(twice.addTotal).toBe(0);
    expect(twice.warnings).toHaveLength(0);
  });

  it('counts a table with no source rows as neither added nor skipped', () => {
    const empty = fresh();
    const plan = planClone(empty, fresh(), ALL_CLONE_TABLES, DEFAULT_CLONE_SWITCHES, NOW);
    expect(plan.rows.find((row) => row.table === 'defaults')).toMatchObject({ total: 0, add: 0, skip: 0 });
    expect(plan.addTotal).toBe(0);
  });
});

it('keeps the CloneTable union in step with the registry', () => {
  const listed: CloneTable[] = ['godowns', 'costCentres', 'interestSchemes', 'currencies', 'units', 'attributes', 'accounts', 'stockItems', 'defaults', 'printTemplates', 'features', 'config'];
  expect(ALL_CLONE_TABLES).toEqual(listed);
});
