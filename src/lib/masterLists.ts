import type {
  CustomLedgerGroup,
  ErpDataset,
  LedgerGroup,
  MasterLists,
  MasterListKind,
} from '@/types/erp';
import { LEDGER_GROUP_VALUES } from './groups';

export const EMPTY_MASTER_LISTS: MasterLists = {
  ledgerGroups: [],
  itemGroups: [],
  taxCategories: [],
  priceLists: [],
  dealerTypes: [],
};

function cleanStrings(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const rows: string[] = [];
  for (const value of values) {
    const name = typeof value === 'string' ? value.trim() : '';
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(name);
  }
  return rows;
}

/** A saved workspace may predate the slice or carry a half-written row; both are repaired. */
export function normalizeMasterLists(raw?: Partial<MasterLists> | null): MasterLists {
  const groups: CustomLedgerGroup[] = [];
  const seen = new Set<string>();
  for (const row of Array.isArray(raw?.ledgerGroups) ? raw.ledgerGroups : []) {
    if (!row || typeof row.name !== 'string') continue;
    const name = row.name.trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    if (!LEDGER_GROUP_VALUES.includes(row.base)) continue;
    seen.add(key);
    groups.push({
      id: typeof row.id === 'string' && row.id.trim() ? row.id : `grp-${groups.length + 1}`,
      name,
      base: row.base,
    });
  }
  return {
    ledgerGroups: groups,
    itemGroups: cleanStrings(raw?.itemGroups),
    taxCategories: cleanStrings(raw?.taxCategories),
    priceLists: cleanStrings(raw?.priceLists),
    dealerTypes: cleanStrings(raw?.dealerTypes),
  };
}

export function masterListsOf(dataset: Pick<ErpDataset, 'masterLists'>): MasterLists {
  return normalizeMasterLists(dataset.masterLists);
}

export function customGroup(
  lists: MasterLists,
  value: string,
): CustomLedgerGroup | undefined {
  const id = value.startsWith('custom:') ? value.slice('custom:'.length) : '';
  return id ? lists.ledgerGroups.find((row) => row.id === id) : undefined;
}

export function customGroupValue(group: CustomLedgerGroup): string {
  return `custom:${group.id}`;
}

/** The option values a group picker offers: the thirteen base groups, then custom rows. */
export function ledgerGroupChoices(
  lists: MasterLists,
  builtIn: { value: LedgerGroup; label: string }[],
): { value: string; label: string }[] {
  return [
    ...builtIn.map((row) => ({ value: row.value, label: row.label })),
    ...lists.ledgerGroups.map((row) => ({
      value: customGroupValue(row),
      label: `${row.name} · ${builtIn.find((entry) => entry.value === row.base)?.label ?? row.base}`,
    })),
  ];
}

/** Deduplicate option strings case-insensitively while keeping the caller's order. */
export function uniqueNames(...lists: (string[] | undefined)[]): string[] {
  const seen = new Set<string>();
  const rows: string[] = [];
  for (const list of lists) {
    for (const value of list ?? []) {
      const name = value.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(name);
    }
  }
  return rows;
}

export function masterKindLabel(kind: MasterListKind): string {
  switch (kind) {
    case 'ledgerGroup':
      return 'Group';
    case 'itemGroup':
      return 'Item group';
    case 'taxCategory':
      return 'Tax category';
    case 'priceList':
      return 'Price list';
    case 'dealerType':
      return 'Dealer type';
  }
}
