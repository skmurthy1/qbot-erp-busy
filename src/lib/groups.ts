import type { ISODate } from '@/types/admin';
import type { LedgerAccount, LedgerGroup } from '@/types/erp';

/**
 * The Tally group tree, reproduced verbatim from blueprint Appendix A
 * ("Standard group hierarchy", lines 4245-4288). The blueprint's point is that
 * migrating clerks expect *this* tree rather than a cleaner invention, so every
 * row below keeps Appendix A's level, group name, "our ledger kind", the raw
 * GST-relevant column and the Schedule III line (§23.1).
 *
 * Backward compatibility: `LedgerGroup` (schema 9) is a 13-value flat enum and
 * hundreds of stored rows already carry it. Every tree node therefore also
 * declares which flat group it resolves to, so an old ledger assigned to, say,
 * `debtor` lands under Accounts Receivable and keeps reporting unchanged.
 *
 * All of this file is pure data plus pure functions.
 */

export type GroupNature = 'asset' | 'liability' | 'income' | 'expense' | 'equity';
export type GroupSide = 'dr' | 'cr';

export interface GroupNode {
  /** Display name, verbatim from Appendix A. */
  name: string;
  /** "Our ledger kind" column of Appendix A — the machine-readable class. */
  kind: string;
  /** Flat 13-value group this node resolves to (schema-9 compatibility). */
  ledgerGroup: LedgerGroup;
  /** Appendix A closing note: nature decides where the closing balance goes. */
  nature: GroupNature;
  /** Normal balance side, inherited by child groups and ledgers. */
  side: GroupSide;
  /** GST-relevant column reduced to a boolean. */
  gstRelevant: boolean;
  /** GST-relevant column kept verbatim for the browser. */
  gstNote: string;
  /** Schedule III line (§23.1) that statements join on. */
  scheduleIII: string;
  note?: string;
  /** Import aliases — the old Tally.ERP names Appendix A tells us to keep. */
  aliases?: string[];
  /** True for groups created by the user (P-010). */
  custom?: boolean;
  children?: GroupNode[];
}

/** One Appendix A table row. `level` 0 marks the non-group (dimension) row. */
interface AppendixARow {
  level: 0 | 1 | 2 | 3;
  group: string;
  kind: string;
  ledgerGroup: LedgerGroup | null;
  nature: GroupNature;
  side: GroupSide;
  gst: string;
  scheduleIII: string;
  note?: string;
  aliases?: string[];
}

export const APPENDIX_A_ROWS: AppendixARow[] = [
  {
    level: 1,
    group: 'Brands and Expenses',
    kind: 'asset_tangible',
    ledgerGroup: 'asset',
    nature: 'asset',
    side: 'dr',
    gst: '—',
    scheduleIII: 'Non-current assets',
    note: 'tangible asset parent in older versions; retained as an alias so imported Tally.ERP 6 trees resolve',
  },
  {
    level: 1,
    group: 'Capital Account',
    kind: 'equity',
    ledgerGroup: 'capital',
    nature: 'equity',
    side: 'cr',
    gst: 'no',
    scheduleIII: 'Equity share capital / Reserves',
    note: "owner's capital, drawings beneath it",
  },
  {
    level: 2,
    group: 'Reserves & Surplus',
    kind: 'reserve',
    ledgerGroup: 'capital',
    nature: 'equity',
    side: 'cr',
    gst: 'no',
    scheduleIII: 'Other equity',
    note: 'SEC under Companies Act rides here with its own flag (§23.5)',
  },
  {
    level: 2,
    group: 'Current Liabilities',
    kind: 'liability_current',
    ledgerGroup: 'liability',
    nature: 'liability',
    side: 'cr',
    gst: 'no',
    scheduleIII: 'Current liabilities',
    note: 'parent for provisions, creditors, duty payables',
  },
  {
    level: 3,
    group: 'Accounts Payable',
    kind: 'party_payable',
    ledgerGroup: 'creditor',
    nature: 'liability',
    side: 'cr',
    gst: 'party',
    scheduleIII: 'Trade payables',
    note: 'bill-wise enabled (§20)',
  },
  {
    level: 3,
    group: 'Direct Payables',
    kind: 'party_payable',
    ledgerGroup: 'creditor',
    nature: 'liability',
    side: 'cr',
    gst: 'party',
    scheduleIII: 'Trade payables',
    note: 'alias kept for import',
    aliases: ['Sundry Creditors'],
  },
  {
    level: 3,
    group: 'Indirect Payables (Duties & Taxes)',
    kind: 'duty_payable',
    ledgerGroup: 'gst',
    nature: 'liability',
    side: 'cr',
    gst: 'tax',
    scheduleIII: 'Other current liabilities',
    note: 'CGST/SGST/IGST/cess/TDS/TCS payables are children, each with a tax head code (§24.2)',
  },
  {
    level: 3,
    group: 'Loans (Short-term)',
    kind: 'loan_short',
    ledgerGroup: 'liability',
    nature: 'liability',
    side: 'cr',
    gst: 'no',
    scheduleIII: 'Other current liabilities',
  },
  {
    level: 3,
    group: 'Provisions',
    kind: 'provision',
    ledgerGroup: 'liability',
    nature: 'liability',
    side: 'cr',
    gst: 'no',
    scheduleIII: 'Other current liabilities',
    note: 'gratuity, leave encashment; payroll accruals land here (§31.4)',
  },
  {
    level: 3,
    group: 'Suspense A/c',
    kind: 'suspense',
    ledgerGroup: 'liability',
    nature: 'liability',
    side: 'cr',
    gst: 'no',
    scheduleIII: 'disclosed separately',
    note: 'importer may use only with an explicit profile switch (§47, TC-647); a non-zero balance at period end is a red flag on the dashboard',
  },
  {
    level: 2,
    group: 'Current Assets',
    kind: 'asset_current',
    ledgerGroup: 'asset',
    nature: 'asset',
    side: 'dr',
    gst: 'no',
    scheduleIII: 'Current assets',
    note: 'parent for stock, debtors, bank, cash',
  },
  {
    level: 3,
    group: 'Accounts Receivable',
    kind: 'party_receivable',
    ledgerGroup: 'debtor',
    nature: 'asset',
    side: 'dr',
    gst: 'party',
    scheduleIII: 'Trade receivables',
    note: 'bill-wise + credit limit + ageing (§20)',
  },
  {
    level: 3,
    group: 'Direct Receivables',
    kind: 'party_receivable',
    ledgerGroup: 'debtor',
    nature: 'asset',
    side: 'dr',
    gst: 'party',
    scheduleIII: 'Trade receivables',
    note: 'alias kept for import',
    aliases: ['Sundry Debtors'],
  },
  {
    level: 3,
    group: 'Cash-in-Hand',
    kind: 'cash',
    ledgerGroup: 'cash',
    nature: 'asset',
    side: 'dr',
    gst: 'no',
    scheduleIII: 'Cash and cash equivalents',
    note: 'denomination counting screen (§21.1)',
  },
  {
    level: 3,
    group: 'Bank Accounts',
    kind: 'bank',
    ledgerGroup: 'bank',
    nature: 'asset',
    side: 'dr',
    gst: 'no',
    scheduleIII: 'Cash and cash equivalents',
    note: 'cheque printing and BRS rules attach here (§21); bank_account fields in §16.5',
  },
  {
    level: 3,
    group: 'Bank OD Account',
    kind: 'bank_od',
    ledgerGroup: 'liability',
    nature: 'liability',
    side: 'cr',
    gst: 'no',
    scheduleIII: 'Short-term borrowings',
    note: 'sits under Current Liabilities in statements despite the name — the classic parity trap',
  },
  {
    level: 3,
    group: 'Stock-in-Hand',
    kind: 'stock',
    ledgerGroup: 'stock',
    nature: 'asset',
    side: 'dr',
    gst: 'yes (valuation)',
    scheduleIII: 'Inventories',
    note: 'mandatory parent for stock items; a ledger here is auto-populated by the engine, never typed (§19.6)',
  },
  {
    level: 3,
    group: 'Deposits (Short-term)',
    kind: 'deposit_short',
    ledgerGroup: 'asset',
    nature: 'asset',
    side: 'dr',
    gst: 'no',
    scheduleIII: 'Other financial assets',
  },
  {
    level: 3,
    group: 'Loans and Advances (Short-term)',
    kind: 'loan_short_asset',
    ledgerGroup: 'asset',
    nature: 'asset',
    side: 'dr',
    gst: 'no',
    scheduleIII: 'Loans and advances',
    note: 'TDS/interest flags attach (§33.3)',
  },
  {
    level: 2,
    group: 'Fixed Assets',
    kind: 'asset_block_parent',
    ledgerGroup: 'asset',
    nature: 'asset',
    side: 'dr',
    gst: 'capital goods',
    scheduleIII: 'Non-current assets',
    note: 'block → asset ledger for the register (§31.5 / UI-603)',
  },
  {
    level: 3,
    group: 'Tangible Assets',
    kind: 'asset_tangible',
    ledgerGroup: 'asset',
    nature: 'asset',
    side: 'dr',
    gst: 'yes (RCM/capital goods)',
    scheduleIII: 'PPE',
    note: 'depreciation method and WDA inherited from the block (§23.6)',
  },
  {
    level: 3,
    group: 'Intangible Assets',
    kind: 'asset_intangible',
    ledgerGroup: 'asset',
    nature: 'asset',
    side: 'dr',
    gst: 'yes',
    scheduleIII: 'Intangibles',
  },
  {
    level: 3,
    group: 'Capital Work-in-Progress',
    kind: 'cwip',
    ledgerGroup: 'asset',
    nature: 'asset',
    side: 'dr',
    gst: 'yes',
    scheduleIII: 'CWIP',
    note: 'goods sent here are not yet depreciating but ITC may already be claimed — §29 edge case',
  },
  {
    level: 3,
    group: 'Investments',
    kind: 'investment',
    ledgerGroup: 'asset',
    nature: 'asset',
    side: 'dr',
    gst: 'no',
    scheduleIII: 'Investments',
    note: 'long/short distinction drives the statement split',
  },
  {
    level: 2,
    group: 'Direct Income',
    kind: 'income_direct',
    ledgerGroup: 'income',
    nature: 'income',
    side: 'cr',
    gst: 'yes',
    scheduleIII: 'P&L revenue from operations',
    note: 'sales accounts live here (old: Direct Expenses in income view)',
    aliases: ['Direct Expenses'],
  },
  {
    level: 3,
    group: 'Sales — GST taxable',
    kind: 'income_sales',
    ledgerGroup: 'sales',
    nature: 'income',
    side: 'cr',
    gst: 'yes',
    scheduleIII: 'Revenue from operations',
    note: 'HSN/nature-of-transaction validated on the voucher (§25.3)',
  },
  {
    level: 3,
    group: 'Sales — exempt / nil / non-GST',
    kind: 'income_sales_exempt',
    ledgerGroup: 'sales',
    nature: 'income',
    side: 'cr',
    gst: 'yes',
    scheduleIII: 'Revenue from operations',
    note: 'taxability code drives §27 Table 7 reporting',
  },
  {
    level: 3,
    group: 'Purchase — taxable',
    kind: 'expense_purchase',
    ledgerGroup: 'purchase',
    nature: 'expense',
    side: 'dr',
    gst: 'yes',
    scheduleIII: 'Cost of materials consumed',
    note: '2B matching source (§29)',
  },
  {
    level: 3,
    group: 'Purchase — exempt / composition',
    kind: 'expense_purchase_exempt',
    ledgerGroup: 'purchase',
    nature: 'expense',
    side: 'dr',
    gst: 'yes',
    scheduleIII: 'Cost of materials consumed',
    note: "a composition dealer's purchases never yield ITC (§24.6)",
  },
  {
    level: 3,
    group: 'Stock Adjustments / Purchase Accounts',
    kind: 'stock_adjustment',
    ledgerGroup: 'purchase',
    nature: 'expense',
    side: 'dr',
    gst: 'yes',
    scheduleIII: 'Inventory movement',
    note: 'engine-managed in our design; importers map it to the valuation entry (§19.7)',
    aliases: ['Purchase Accounts'],
  },
  {
    level: 2,
    group: 'Indirect Expenses',
    kind: 'expense_indirect',
    ledgerGroup: 'expense',
    nature: 'expense',
    side: 'dr',
    gst: 'yes',
    scheduleIII: 'Other expenses',
    note: 'rent, salaries, professional fees — each may carry a TDS section default (§30.2)',
  },
  {
    level: 2,
    group: 'Indirect Income',
    kind: 'income_indirect',
    ledgerGroup: 'income',
    nature: 'income',
    side: 'cr',
    gst: 'yes',
    scheduleIII: 'Other income',
    note: 'interest income triggers s.194A on the payer side (§30)',
  },
  {
    level: 2,
    group: 'Duties & Taxes (as a payable parent)',
    kind: 'duty_payable',
    ledgerGroup: 'gst',
    nature: 'liability',
    side: 'cr',
    gst: 'yes',
    scheduleIII: '—',
    note: 'see Current Liabilities; GST paid on purchases sits here until claimed (§29.3)',
  },
  {
    level: 2,
    group: 'Deposits [Asset] / Deposits [Liability]',
    kind: 'deposit_*',
    ledgerGroup: 'asset',
    nature: 'asset',
    side: 'dr',
    gst: 'no',
    scheduleIII: 'as applicable',
    note: 'Tally splits by side; our model stores side on the group (§16.2)',
  },
  {
    level: 2,
    group: 'Miscellaneous Expenses (asset) / Accumulated losses',
    kind: 'accumulated_loss',
    ledgerGroup: 'capital',
    nature: 'equity',
    side: 'dr',
    gst: 'no',
    scheduleIII: 'Other equity',
    note: 'year-close output of §23.7, never typed by hand',
  },
  {
    level: 1,
    group: 'Income Tax',
    kind: 'duty_payable',
    ledgerGroup: 'gst',
    nature: 'liability',
    side: 'cr',
    gst: 'no',
    scheduleIII: 'Current liabilities',
    note: 'TDS payable children per section (§30.3)',
    aliases: ['Duties & Taxes child'],
  },
  {
    level: 0,
    group: 'Cost Centres',
    kind: 'dimension',
    ledgerGroup: null,
    nature: 'expense',
    side: 'dr',
    gst: '—',
    scheduleIII: '—',
    note: 'not a ledger group — a parallel classification, not a ledger; the common migration error (§32.1)',
  },
];

/** Appendix A rows that really are groups (the Cost Centres row is a dimension). */
export const APPENDIX_A_GROUP_ROWS = APPENDIX_A_ROWS.filter((row) => row.level > 0);

function buildTree(rows: AppendixARow[]): GroupNode[] {
  const roots: GroupNode[] = [];
  const stack: { level: number; node: GroupNode }[] = [];

  for (const row of rows) {
    if (row.level === 0 || row.ledgerGroup === null) continue;
    const node: GroupNode = {
      name: row.group,
      kind: row.kind,
      ledgerGroup: row.ledgerGroup,
      nature: row.nature,
      side: row.side,
      gstRelevant: row.gst !== 'no' && row.gst !== '—',
      gstNote: row.gst,
      scheduleIII: row.scheduleIII,
      note: row.note,
      aliases: row.aliases,
      children: [],
    };
    while (stack.length > 0 && stack[stack.length - 1].level >= row.level) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) parent.node.children = [...(parent.node.children ?? []), node];
    else roots.push(node);
    stack.push({ level: row.level, node });
  }

  return roots;
}

/** The predefined chart-of-accounts tree (P-009). */
export const GROUP_TREE: GroupNode[] = buildTree(APPENDIX_A_ROWS);

/** A user-defined sub-group (P-010) hung under any node of the predefined tree. */
export interface UserGroup {
  name: string;
  parent: string;
}

function cloneInheriting(parent: GroupNode, name: string): GroupNode {
  return {
    name,
    kind: parent.kind,
    ledgerGroup: parent.ledgerGroup,
    nature: parent.nature,
    side: parent.side,
    gstRelevant: parent.gstRelevant,
    gstNote: parent.gstNote,
    scheduleIII: parent.scheduleIII,
    note: `User sub-group under ${parent.name}`,
    custom: true,
    children: [],
  };
}

function attach(root: GroupNode[], target: string, child: GroupNode): boolean {
  for (const node of root) {
    if (node.name === target) {
      node.children = [...(node.children ?? []), child];
      return true;
    }
    if (node.children && attach(node.children, target, child)) return true;
  }
  return false;
}

/**
 * GROUP_TREE plus the user sub-groups. A custom group inherits nature, side,
 * ledger kind, flat group and Schedule III line from its parent (Appendix A:
 * "A custom group inherits from its parent"), so nothing downstream has to
 * special-case them.
 */
export function withUserGroups(users: UserGroup[] = []): GroupNode[] {
  const tree: GroupNode[] = JSON.parse(JSON.stringify(GROUP_TREE)) as GroupNode[];
  const pending = users.filter((user) => user.name.trim() && user.parent.trim());
  let guard = pending.length + 1;
  while (pending.length > 0 && guard > 0) {
    guard -= 1;
    for (let index = pending.length - 1; index >= 0; index -= 1) {
      const user = pending[index];
      const name = user.name.trim();
      if (findNode(tree, name)) {
        pending.splice(index, 1);
        continue;
      }
      const parent = findNode(tree, user.parent.trim());
      if (!parent) continue;
      attach(tree, parent.name, cloneInheriting(parent, name));
      pending.splice(index, 1);
    }
  }
  return tree;
}

function findNode(nodes: GroupNode[], name: string): GroupNode | null {
  for (const node of nodes) {
    if (node.name === name) return node;
    const nested = node.children ? findNode(node.children, name) : null;
    if (nested) return nested;
  }
  return null;
}

export interface FlatGroup {
  name: string;
  /** Display name of the parent, or null for a top-level group. */
  parent: string | null;
  /** Root → node chain of names. */
  path: string[];
  depth: number;
  /** Leaf nodes are the ones a ledger may be created under in Tally terms —
   *  every node may host ledgers, but leaves have no further drill. */
  leaf: boolean;
  node: GroupNode;
}

/** Depth-first walk of the tree with the parent chain resolved. */
export function flattenGroups(users: UserGroup[] = []): FlatGroup[] {
  const out: FlatGroup[] = [];
  const walk = (nodes: GroupNode[], parents: string[]) => {
    for (const node of nodes) {
      const path = [...parents, node.name];
      out.push({
        name: node.name,
        parent: parents.length > 0 ? parents[parents.length - 1] : null,
        path,
        depth: parents.length,
        leaf: !node.children || node.children.length === 0,
        node,
      });
      if (node.children && node.children.length > 0) walk(node.children, path);
    }
  };
  walk(withUserGroups(users), []);
  return out;
}

function groupIndex(users: UserGroup[] = []): Map<string, FlatGroup> {
  const index = new Map<string, FlatGroup>();
  for (const flat of flattenGroups(users)) {
    index.set(flat.name, flat);
    for (const alias of flat.node.aliases ?? []) if (!index.has(alias)) index.set(alias, flat);
  }
  return index;
}

function lookup(name: string, users: UserGroup[] = []): FlatGroup | null {
  if (!name) return null;
  const index = groupIndex(users);
  const exact = index.get(name);
  if (exact) return exact;
  const needle = name.trim().toLowerCase();
  for (const entry of index.values()) {
    if (entry.name.toLowerCase() === needle) return entry;
  }
  return null;
}

/** Root → node chain of names for a group, alias or flat `LedgerGroup`. */
export function groupPath(name: string, users: UserGroup[] = []): string[] {
  return lookup(name, users)?.path ?? [];
}

/** Direct children of a group (predefined plus user sub-groups). */
export function subGroupsUnder(name: string, users: UserGroup[] = []): string[] {
  const flat = lookup(name, users);
  if (!flat) return [];
  return (findNode(withUserGroups(users), flat.name)?.children ?? []).map((child) => child.name);
}

/** True when the group has no children — the tree stops here. */
export function isUnderLeaf(name: string, users: UserGroup[] = []): boolean {
  const flat = lookup(name, users);
  if (flat) return flat.leaf;
  // A ledger-level sub-group name that is not in the tree is a leaf by definition.
  return Boolean(name?.trim());
}

/** Schedule III line (§23.1) for a group name, alias or flat LedgerGroup. */
export function scheduleOf(name: string, users: UserGroup[] = []): string {
  const flat = lookup(name, users) ?? lookup(canonicalNameFor(name as LedgerGroup), users);
  return flat?.node.scheduleIII ?? '—';
}

/** Nature of the group — asset / liability / income / expense / equity. */
export function natureOf(name: string, users: UserGroup[] = []): GroupNature | null {
  return lookup(name, users)?.node.nature ?? null;
}

/** Normal balance side inherited by ledgers under the group. */
export function sideOf(name: string, users: UserGroup[] = []): GroupSide | null {
  return lookup(name, users)?.node.side ?? null;
}

/**
 * Resolve anything group-shaped to the flat `LedgerGroup` stored on schema-9
 * ledgers: a tree name, an import alias, a user sub-group or the flat value
 * itself. Returns null when the caller passed something unknown.
 */
export function resolveGroupLedger(name: string, users: UserGroup[] = []): LedgerGroup | null {
  if (!name) return null;
  const flat = lookup(name, users);
  if (flat) return flat.node.ledgerGroup;
  if (LEDGER_GROUP_VALUES.includes(name as LedgerGroup)) return name as LedgerGroup;
  return null;
}

/** The 13 flat groups, kept locally so groups.ts has no constants.ts import cycle. */
export const LEDGER_GROUP_VALUES: LedgerGroup[] = [
  'debtor',
  'creditor',
  'sales',
  'purchase',
  'cash',
  'bank',
  'gst',
  'expense',
  'income',
  'asset',
  'liability',
  'capital',
  'stock',
];

/**
 * The canonical Appendix A node for a flat group — how an existing ledger keeps
 * its place in the tree without a migration. `bank_od` deliberately resolves to
 * a liability-side node only inside the tree; the flat `bank` value still means
 * a normal bank account.
 */
const CANONICAL_FOR_GROUP: Record<LedgerGroup, string> = {
  debtor: 'Accounts Receivable',
  creditor: 'Accounts Payable',
  sales: 'Sales — GST taxable',
  purchase: 'Purchase — taxable',
  cash: 'Cash-in-Hand',
  bank: 'Bank Accounts',
  gst: 'Indirect Payables (Duties & Taxes)',
  expense: 'Indirect Expenses',
  income: 'Indirect Income',
  asset: 'Tangible Assets',
  liability: 'Current Liabilities',
  capital: 'Capital Account',
  stock: 'Stock-in-Hand',
};

export function canonicalNameFor(group: LedgerGroup): string {
  return CANONICAL_FOR_GROUP[group] ?? '';
}

export function groupsForLedgerGroup(group: LedgerGroup, users: UserGroup[] = []): string[] {
  return flattenGroups(users)
    .filter((flat) => flat.node.ledgerGroup === group)
    .map((flat) => flat.name);
}

export interface GroupOption {
  name: string;
  /** Indent level for the tree picker. */
  depth: number;
  ledgerGroup: LedgerGroup;
  scheduleIII: string;
  leaf: boolean;
  custom: boolean;
}

/** Flattened, ordered picker source for "Under group" (tree, not enum). */
export function groupOptions(users: UserGroup[] = []): GroupOption[] {
  return flattenGroups(users).map((flat) => ({
    name: flat.name,
    depth: flat.depth,
    ledgerGroup: flat.node.ledgerGroup,
    scheduleIII: flat.node.scheduleIII,
    leaf: flat.leaf,
    custom: Boolean(flat.node.custom),
  }));
}

/**
 * Where a ledger sits in the tree: the stored `subGroup` when it resolves,
 * otherwise the canonical Appendix A node for its flat group.
 */
export function ledgerGroupName(account: LedgerAccount, users: UserGroup[] = []): string {
  const stored = account.subGroup?.trim();
  if (stored && lookup(stored, users)) return stored;
  return canonicalNameFor(account.group);
}

/** Full "Current Liabilities › Accounts Payable" chain for a ledger. */
export function ledgerGroupPath(account: LedgerAccount, users: UserGroup[] = []): string {
  return groupPath(ledgerGroupName(account, users), users).join(' › ');
}

/** Schedule III line for a ledger — statements can join on this later. */
export function ledgerScheduleOf(account: LedgerAccount, users: UserGroup[] = []): string {
  return scheduleOf(ledgerGroupName(account, users), users);
}

/**
 * Group-side guard used by the create/alter dialog and by the tree browser:
 * a ledger's normal side should follow the group unless the firm overrode it
 * (Appendix A closing paragraph).
 */
export function sideConflict(
  account: Pick<LedgerAccount, 'group' | 'subGroup' | 'openingType'>,
  users: UserGroup[] = [],
): string {
  const expected = sideOf(ledgerGroupName(account as LedgerAccount, users), users);
  if (!expected) return '';
  if (expected === account.openingType) return '';
  return `Group ${ledgerGroupName(account as LedgerAccount, users)} normally carries a ${expected.toUpperCase()} balance.`;
}

/**
 * Validate a new sub-group before it is written (P-010). Returns '' when the
 * name is usable.
 */
export function validateUserGroup(name: string, parent: string, users: UserGroup[] = []): string {
  const trimmed = name.trim();
  if (!trimmed) return 'Sub-group name is required.';
  if (trimmed.length > 60) return 'Keep the sub-group name under 60 characters.';
  if (!parent.trim()) return 'Pick the group this sub-group sits under.';
  const tree = withUserGroups(users);
  if (findNode(tree, trimmed)) return `${trimmed} already exists in the group tree.`;
  if (!findNode(tree, parent.trim())) return `${parent.trim()} is not a group in the tree.`;
  return '';
}

/** Every node of the predefined tree, keyed by name and alias. */
export function groupNames(users: UserGroup[] = []): string[] {
  return flattenGroups(users).map((flat) => flat.name);
}

/* --------------------------------------------------------------------------
 * Ledger master attributes the frozen schema has no column for.
 *
 * Schema 9 (types/erp.ts) is off-limits to this work-stream and carries no
 * opening as-on date (P-011), no inactive flag (P-033), no multi-lingual name
 * (P-220), no party fiscal category (P-017), no list of extra aliases (P-219)
 * and no cost-centre binding on the ledger (P-016 / P-162). Rather than invent a
 * second table the reducer does not know about, the masters screen keeps them as
 * `x_`-prefixed extras on the ledger object itself: `normalizeDataset` spreads
 * `{ ...account }` and `account/update` spreads `{ ...existing, ...incoming }`,
 * so the extras survive both a reducer write and a localStorage round-trip.
 * ----------------------------------------------------------------------- */

export interface LedgerMasterExtras {
  /** Opening balance as-on date (P-011). */
  xOpenDate?: ISODate;
  /** Inactivated masters hide from pickers but keep their history (P-033). */
  xInactive?: boolean;
  /** Party fiscal category (P-017). */
  xFiscalCategory?: string;
  /** Multi-lingual name (P-220). */
  xNativeName?: string;
  /** Additional aliases beyond the single `alias` column (P-219). */
  xAliases?: string[];
  xPan?: string;
  xPaymentTermsDays?: number;
  /** Cost centre a ledger's postings default to, and whether it is tracked. */
  xDefaultCostCentreId?: string;
  xCostCentreTracked?: boolean;
  /** §32.1 per-ledger cost-category percentages. */
  xCategoryShares?: { category: string; percent: number }[];
  /** Absorbed target when this master was merged away (§16.3 merge). */
  xMergedInto?: string;
  xNotes?: string;
}

export type ExtendedLedgerAccount = LedgerAccount & LedgerMasterExtras;

export function ledgerExtension(account: LedgerAccount): LedgerMasterExtras {
  return account as LedgerMasterExtras;
}

/** Merge an extras patch into a ledger, dropping blanks so the JSON stays clean. */
export function withLedgerExtension(
  account: LedgerAccount,
  patch: LedgerMasterExtras,
): LedgerAccount {
  const next: ExtendedLedgerAccount = { ...(account as ExtendedLedgerAccount) };
  for (const [key, value] of Object.entries(patch) as [keyof LedgerMasterExtras, unknown][]) {
    if (value === undefined) continue;
    if (typeof value === 'string' && !value.trim()) {
      delete next[key];
      continue;
    }
    if (Array.isArray(value) && value.length === 0) {
      delete next[key];
      continue;
    }
    (next[key] as unknown) = value;
  }
  return next as LedgerAccount;
}

/** Every alias a ledger answers to: the stored column plus the extras list. */
export function aliasList(account: LedgerAccount): string[] {
  const extras = ledgerExtension(account);
  const names = [account.alias ?? '', ...(extras.xAliases ?? [])]
    .map((name) => name.trim())
    .filter(Boolean);
  return Array.from(new Set(names));
}

/**
 * The mechanism behind "the clerk types 'Ramesh' and means Ramesh Traders"
 * (§16.2 Identity row): resolve a typed name or alias back to a master.
 */
export function resolveAlias(name: string, accounts: LedgerAccount[]): LedgerAccount | null {
  const needle = (name ?? '').trim().toLowerCase();
  if (!needle) return null;
  const exact = accounts.find((account) => account.name.trim().toLowerCase() === needle);
  if (exact) return exact;
  return (
    accounts.find((account) =>
      aliasList(account).some((alias) => alias.trim().toLowerCase() === needle),
    ) ?? null
  );
}

/** Group-side sanity for a ledger: which tree node and flat group it lands in. */
export function ledgerGroupSummary(
  account: LedgerAccount,
  users: UserGroup[] = [],
): { groupName: string; path: string; scheduleIII: string; nature: GroupNature | null } {
  const groupName = ledgerGroupName(account, users);
  return {
    groupName,
    path: ledgerGroupPath(account, users),
    scheduleIII: ledgerScheduleOf(account, users),
    nature: natureOf(groupName, users),
  };
}

