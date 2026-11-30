import { describe, expect, it } from 'vitest';
import type { LedgerAccount } from '@/types/erp';
import {
  APPENDIX_A_GROUP_ROWS,
  APPENDIX_A_ROWS,
  GROUP_TREE,
  LEDGER_GROUP_VALUES,
  aliasList,
  canonicalNameFor,
  resolveAlias,
  sideConflict,
  groupNames,
  groupOptions,
  groupPath,
  groupsForLedgerGroup,
  isUnderLeaf,
  ledgerExtension,
  ledgerGroupPath,
  ledgerGroupName,
  ledgerScheduleOf,
  natureOf,
  resolveGroupLedger,
  scheduleOf,
  sideOf,
  subGroupsUnder,
  validateUserGroup,
  flattenGroups,
  withLedgerExtension,
  withUserGroups,
} from './groups';

describe('Appendix A group tree', () => {
  it('reproduces Appendix A row for row', () => {
    // 37 Appendix A table rows, one of which ("Cost Centres") is a dimension
    // rather than a group, so the tree carries 36 predefined nodes.
    expect(APPENDIX_A_ROWS).toHaveLength(37);
    expect(APPENDIX_A_GROUP_ROWS).toHaveLength(36);
    expect(flattenGroups()).toHaveLength(36);
    expect(groupNames()).toHaveLength(36);
  });

  it('gives every node a valid flat LedgerGroup, leaves included', () => {
    const flat = flattenGroups();
    for (const entry of flat) {
      expect(LEDGER_GROUP_VALUES).toContain(entry.node.ledgerGroup);
    }
    const leaves = flat.filter((entry) => entry.leaf);
    expect(leaves.length).toBeGreaterThan(0);
    for (const leaf of leaves) {
      expect(LEDGER_GROUP_VALUES).toContain(leaf.node.ledgerGroup);
    }
  });

  it('has three top-level branches and no duplicate names', () => {
    expect(GROUP_TREE.map((node) => node.name)).toEqual([
      'Brands and Expenses',
      'Capital Account',
      'Income Tax',
    ]);
    const names = flattenGroups().map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('nests by Appendix A level', () => {
    expect(groupPath('Accounts Payable')).toEqual([
      'Capital Account',
      'Current Liabilities',
      'Accounts Payable',
    ]);
    expect(groupPath('Tangible Assets')).toEqual(['Capital Account', 'Fixed Assets', 'Tangible Assets']);
    expect(groupPath('no such group')).toEqual([]);
  });

  it('lists sub-groups and identifies leaves', () => {
    expect(subGroupsUnder('Fixed Assets')).toEqual([
      'Tangible Assets',
      'Intangible Assets',
      'Capital Work-in-Progress',
      'Investments',
    ]);
    expect(isUnderLeaf('Indirect Expenses')).toBe(true);
    expect(isUnderLeaf('Current Liabilities')).toBe(false);
    // A ledger-level sub-group name that is not in the tree is a leaf by definition.
    expect(isUnderLeaf('Own centre name')).toBe(true);
  });

  it('maps the Schedule III line, including the bank OD parity trap', () => {
    expect(scheduleOf('Accounts Payable')).toBe('Trade payables');
    expect(scheduleOf('Bank OD Account')).toBe('Short-term borrowings');
    expect(scheduleOf('Stock-in-Hand')).toBe('Inventories');
    expect(scheduleOf('Provisions')).toBe('Other current liabilities');
    expect(scheduleOf('debtor')).toBe('Trade receivables');
    expect(scheduleOf('unknown-group')).toBe('—');
    expect(scheduleOf('unknown-group')).toBe('—');
  });

  it('resolves tree names, import aliases and flat values to a LedgerGroup', () => {
    expect(resolveGroupLedger('Sundry Creditors')).toBe('creditor');
    expect(resolveGroupLedger('Sundry Debtors')).toBe('debtor');
    expect(resolveGroupLedger('Cash-in-Hand')).toBe('cash');
    expect(resolveGroupLedger('Bank OD Account')).toBe('liability');
    expect(resolveGroupLedger('expense')).toBe('expense');
    expect(resolveGroupLedger('')).toBeNull();
    expect(resolveGroupLedger('Definitely not a group')).toBeNull();
  });

  it('keeps every flat group reachable so schema-9 ledgers land in the tree', () => {
    for (const group of LEDGER_GROUP_VALUES) {
      expect(canonicalNameFor(group)).not.toBe('');
      expect(groupsForLedgerGroup(group).length).toBeGreaterThan(0);
      expect(resolveGroupLedger(canonicalNameFor(group))).toBe(group);
    }
    expect(groupsForLedgerGroup('creditor').sort()).toEqual([
      'Accounts Payable',
      'Direct Payables',
    ]);
  });

  it('carries nature and side down the tree', () => {
    expect(natureOf('Current Assets')).toBe('asset');
    expect(sideOf('Current Assets')).toBe('dr');
    expect(natureOf('Indirect Income')).toBe('income');
    expect(sideOf('Income Tax')).toBe('cr');
  });

  it('marks the GST-relevant column', () => {
    const byName = new Map(flattenGroups().map((entry) => [entry.name, entry.node]));
    expect(byName.get('Stock-in-Hand')?.gstRelevant).toBe(true);
    expect(byName.get('Stock-in-Hand')?.gstNote).toBe('yes (valuation)');
    expect(byName.get('Cash-in-Hand')?.gstRelevant).toBe(false);
    expect(byName.get('Investments')?.gstRelevant).toBe(false);
  });
});

describe('user sub-groups (P-010)', () => {
  const userGroups = [
    { name: 'Delhi Sales', parent: 'Sales — GST taxable' },
    { name: 'Unit 3', parent: 'Delhi Sales' },
  ];

  it('inherits nature, group and Schedule III line from the parent', () => {
    expect(groupPath('Unit 3', userGroups)).toEqual([
      'Capital Account',
      'Direct Income',
      'Sales — GST taxable',
      'Delhi Sales',
      'Unit 3',
    ]);
    expect(resolveGroupLedger('Delhi Sales', userGroups)).toBe('sales');
    expect(scheduleOf('Unit 3', userGroups)).toBe('Revenue from operations');
    expect(natureOf('Unit 3', userGroups)).toBe('income');
    expect(sideOf('Unit 3', userGroups)).toBe('cr');
    expect(isUnderLeaf('Delhi Sales', userGroups)).toBe(false);
    expect(isUnderLeaf('Sales — GST taxable', userGroups)).toBe(false);
    expect(subGroupsUnder('Sales — GST taxable', userGroups)).toEqual(['Delhi Sales']);
  });

  it('leaves the predefined tree untouched when no user groups are passed', () => {
    expect(flattenGroups()).toHaveLength(36);
    expect(flattenGroups(userGroups)).toHaveLength(38);
    expect(withUserGroups([]).length).toBe(GROUP_TREE.length);
    expect(withUserGroups(userGroups).length).toBe(GROUP_TREE.length);
  });

  it('orders the picker by the tree, with depth', () => {
    const options = groupOptions(userGroups);
    expect(options[0]).toMatchObject({ name: 'Brands and Expenses', depth: 0, leaf: true });
    const sales = options.find((option) => option.name === 'Sales — GST taxable');
    const delhi = options.find((option) => option.name === 'Delhi Sales');
    expect(sales?.depth).toBe(2);
    expect(delhi?.depth).toBe(3);
    expect(delhi?.custom).toBe(true);
  });

  it('refuses duplicates, blank parents and unknown parents', () => {
    expect(validateUserGroup('', 'Current Assets', userGroups)).toMatch(/required/);
    expect(validateUserGroup('Provisions', 'Current Assets', userGroups)).toMatch(/already exists/);
    expect(validateUserGroup('Fresh', '', userGroups)).toMatch(/Pick the group/);
    expect(validateUserGroup('Fresh', 'Nowhere A/c', userGroups)).toMatch(/not a group/);
    expect(validateUserGroup('Fresh', 'Current Assets', userGroups)).toBe('');
    expect(validateUserGroup('Unit 3', 'Delhi Sales', userGroups)).toMatch(/already exists/);
  });
});

describe('ledgers against the tree', () => {
  it('places a flat-only ledger under its canonical node', () => {
    expect(ledgerGroupName(account)).toBe('Accounts Receivable');
    expect(ledgerGroupPath(account)).toBe('Capital Account › Current Assets › Accounts Receivable');
    expect(ledgerScheduleOf(account)).toBe('Trade receivables');
  });

  it('honours a stored sub-group, including a user sub-group', () => {
    const nested = { ...account, subGroup: 'Delhi Sales' };
    expect(ledgerGroupName(nested)).toBe('Accounts Receivable');
    expect(ledgerGroupName(nested, users())).toBe('Delhi Sales');
    expect(ledgerScheduleOf(nested, users())).toBe('Revenue from operations');
  });

  it('reports a side that disagrees with the group', () => {
    expect(sideConflict({ group: 'debtor', openingType: 'dr' })).toBe('');
    expect(sideConflict({ group: 'creditor', subGroup: 'Accounts Payable', openingType: 'dr' })).toMatch(
      /normally carries a CR balance/,
    );
  });
});

describe('master extras shared with the screens', () => {
  it('round-trips the extras the frozen schema has no column for', () => {
    const patched = withLedgerExtension(account, {
      xOpenDate: '2026-04-01',
      xInactive: false,
      xNativeName: 'મેહ્તા ગાર્મેન્ટ્સ',
      xAliases: ['Mehta', 'Ramesh Traders'],
      xFiscalCategory: 'Regular',
      xDefaultCostCentreId: 'cc-1',
      xCostCentreTracked: true,
    });
    expect(ledgerExtension(patched).xOpenDate).toBe('2026-04-01');
    expect(ledgerExtension(patched).xInactive).toBe(false);
    expect(aliasList(patched)).toEqual(['Mehta', 'Ramesh Traders']);
    const blank = withLedgerExtension(patched, { xNativeName: '  ' });
    expect(ledgerExtension(blank).xNativeName).toBeUndefined();
  });

  it('resolves a typed name or alias back to the master (P-219)', () => {
    const aliased = withLedgerExtension({ ...account, alias: 'Mehta' }, { xAliases: ['Ramesh Traders'] });
    expect(aliasList(aliased)).toEqual(['Mehta', 'Ramesh Traders']);
    const others: LedgerAccount[] = [
      aliased,
      { id: 'acc-2', name: 'Other Traders', group: 'creditor', openingBalance: 0, openingType: 'cr' },
    ];
    expect(resolveAlias('ramesh traders', others)?.id).toBe('acc-1');
    expect(resolveAlias('Mehta', others)?.id).toBe('acc-1');
    expect(resolveAlias('Other Traders', others)?.id).toBe('acc-2');
    expect(resolveAlias('nobody', others)).toBeNull();
  });
});

const account: LedgerAccount = {
  id: 'acc-1',
  name: 'Mehta Garments',
  group: 'debtor',
  openingBalance: 5000,
  openingType: 'dr',
};

function users() {
  return [
    { name: 'Delhi Sales', parent: 'Sales — GST taxable' },
    { name: 'Unit 3', parent: 'Delhi Sales' },
  ];
}
