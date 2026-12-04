import type { ISODate, ISODateTime } from '@/types/admin';
import type { AllowedOperations } from './voucherLifecycle';
import type { CompanyOperator, OperatorRole, Permission } from '@/types/erp';

/**
 * P-210 / P-211 — company security. Roles carry a default set of rights; an
 * operator may add or remove individual rights on top. A denial always wins, so
 * a manager taken off `data.export` cannot export however the role is edited
 * later.
 */
export const ROLES: { key: OperatorRole; label: string; means: string }[] = [
  { key: 'owner', label: 'Owner', means: 'Everything, including who else may work here.' },
  { key: 'manager', label: 'Manager', means: 'Runs the books and approves what the staff enters.' },
  { key: 'accountant', label: 'Accountant', means: 'Entries, masters, GST and TDS work, plus reports.' },
  { key: 'data_entry', label: 'Data entry', means: 'Types vouchers and stops.' },
  { key: 'cashier', label: 'Cashier', means: 'Receipts, payments and the day book only.' },
  { key: 'auditor', label: 'Auditor', means: 'Reads reports, changes nothing.' },
];

export const PERMISSIONS: {
  key: Permission;
  label: string;
  group: 'Vouchers' | 'Masters & stock' | 'Compliance' | 'Company';
  means: string;
}[] = [
  { key: 'voucher.create', label: 'Create vouchers', group: 'Vouchers', means: 'Any of the twelve types, including documents.' },
  { key: 'voucher.alter', label: 'Alter vouchers', group: 'Vouchers', means: 'Re-opens a saved voucher and writes the alteration to its history.' },
  { key: 'voucher.delete', label: 'Delete or void', group: 'Vouchers', means: 'A delete tombstones the voucher; the reason is required (SPEC-123).' },
  { key: 'voucher.post', label: 'Post and unpost', group: 'Vouchers', means: 'Moves a draft into the books and back out again.' },
  { key: 'voucher.approve', label: 'Approve entries', group: 'Vouchers', means: 'Works the maker-checker queue — a maker cannot approve their own entry.' },
  { key: 'payment.approve', label: 'Approve payments', group: 'Vouchers', means: 'Releases a payment or contra above the approval limit.' },
  { key: 'requisition.approve', label: 'Approve indents', group: 'Vouchers', means: 'Accepts or returns a purchase requisition before it becomes an order; the raiser cannot approve their own (P-054).' },
  { key: 'budget.approve', label: 'Release budgets', group: 'Company', means: 'Approves a requested budget or a proposed revision, which is what makes it bind spend (P-185).' },
  { key: 'masters.manage', label: 'Create and alter masters', group: 'Masters & stock', means: 'Ledgers, parties, groups and the chart of accounts.' },
  { key: 'stock.manage', label: 'Stock items and godowns', group: 'Masters & stock', means: 'Items, units, batches, opening stock and transfers.' },
  { key: 'gst.file', label: 'GST returns and e-invoicing', group: 'Compliance', means: 'Prepares a return, marks a period filed and pushes IRNs.' },
  { key: 'tds.manage', label: 'TDS & TCS', group: 'Compliance', means: 'Challans, the quarterly statement and the Form 26Q export.' },
  { key: 'payroll.run', label: 'Payroll', group: 'Compliance', means: 'Runs the monthly salary and issues payslips.' },
  { key: 'reports.view', label: 'Read reports', group: 'Company', means: 'Statements, reports and the audit trail.' },
  { key: 'period.lock', label: 'Lock a period', group: 'Company', means: 'Freezes a month or the whole year against back-dated entries.' },
  { key: 'security.manage', label: 'Manage operators', group: 'Company', means: 'Adds operators and changes what they may do.' },
  { key: 'data.export', label: 'Export and back up', group: 'Company', means: 'JSON backup, Excel exports and the migration tools.' },
  { key: 'data.restore', label: 'Restore a backup', group: 'Company', means: 'Replaces the books with a backup file, including the operator roster.' },
];

const ALL: Permission[] = PERMISSIONS.map((row) => row.key);

/** The rights each role ships with before any per-operator override. */
export const ROLE_RIGHTS: Record<OperatorRole, Permission[]> = {
  owner: ALL,
  manager: ALL.filter((key) => key !== 'security.manage'),
  accountant: [
    'voucher.create',
    'voucher.alter',
    'voucher.post',
    'masters.manage',
    'stock.manage',
    'gst.file',
    'tds.manage',
    'payroll.run',
    'reports.view',
    'data.export',
  ],
  data_entry: ['voucher.create', 'stock.manage'],
  cashier: ['voucher.create', 'voucher.post', 'reports.view'],
  auditor: ['reports.view'],
};

export function roleLabel(role: OperatorRole): string {
  return ROLES.find((row) => row.key === role)?.label ?? role;
}

export function permissionLabel(key: Permission): string {
  return PERMISSIONS.find((row) => row.key === key)?.label ?? key;
}

/** Role defaults, plus the grants, minus the denials. */
export function operatorRights(operator: CompanyOperator | null | undefined): Set<Permission> {
  if (!operator) return new Set<Permission>();
  const out = new Set<Permission>(ROLE_RIGHTS[operator.role] ?? []);
  for (const key of operator.allow ?? []) out.add(key);
  for (const key of operator.deny ?? []) out.delete(key);
  return out;
}

/**
 * The one question every screen asks. With no operator recorded on the session —
 * a book opened before security existed, or a run with operators switched off —
 * the company is treated as unrestricted rather than locked out.
 */
export function can(
  operator: CompanyOperator | null | undefined,
  permission: Permission,
): boolean {
  if (!operator) return true;
  if (!operator.active) return false;
  return operatorRights(operator).has(permission);
}

/**
 * P-210 — the right each day-book action needs. The lifecycle state already says
 * whether a voucher may be touched; this says whether the person may touch it.
 */
export const OPERATION_RIGHTS: Record<keyof AllowedOperations, Permission | null> = {
  edit: 'voucher.alter',
  delete: 'voucher.delete',
  void: 'voucher.delete',
  reverse: 'voucher.alter',
  submit: 'voucher.create',
  approve: 'voucher.approve',
  reject: 'voucher.approve',
  post: 'voucher.post',
  unpost: 'voucher.post',
  repeat: 'voucher.create',
};

/**
 * Both halves of an action: a button is live only when the state allows it and
 * the operator holds the right. No operator on the session means the company
 * login itself, which carries every right (§17.3 + P-210).
 */
export function gateOperations(
  ops: AllowedOperations,
  operator: CompanyOperator | null | undefined,
): AllowedOperations {
  const out = { ...ops };
  (Object.keys(OPERATION_RIGHTS) as (keyof AllowedOperations)[]).forEach((key) => {
    const right = OPERATION_RIGHTS[key];
    out[key] = ops[key] && (!right || can(operator, right));
  });
  return out;
}

/** Two operators must not both be the boss — Tally allows several, but the audit gets murky. */
export function ownersOf(operators: CompanyOperator[]): CompanyOperator[] {
  return operators.filter((op) => op.role === 'owner' && op.active);
}

export function findOperator(
  operators: CompanyOperator[],
  idOrLogin: string,
): CompanyOperator | undefined {
  const needle = idOrLogin.trim().toLowerCase();
  return operators.find((op) => op.id === idOrLogin || op.loginId.toLowerCase() === needle);
}

/**
 * FNV-1a over the PIN with the login id as the salt, doubled to 16 hex digits.
 * Enough to prove the PIN is never read back in this demo; it is deliberately
 * not presented as the TallyVault encryption the blueprint asks for (P-211).
 */
export function digestPin(pin: string, loginId: string): string {
  const salted = `${loginId.trim().toLowerCase()}::${pin}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < salted.length; i += 1) {
    const c = salted.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c + i, 0x85ebca6b) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).slice(0, 16);
}

export function pinMatches(operator: CompanyOperator, pin: string): boolean {
  return operator.pinDigest === digestPin(pin, operator.loginId);
}

const SEQUENCES = ['0123', '1234', '2345', '3456', '4321', '9876', 'abcd', 'qwer'];

/** What is wrong with a PIN, in the order the form should report it. */
export function pinProblems(pin: string, loginId = ''): string[] {
  const out: string[] = [];
  if (pin.length < 4) out.push('At least four characters.');
  if (pin.length > 32) out.push('No more than 32 characters.');
  if (/^(.)\1+$/.test(pin)) out.push('Not the same character over and over.');
  const lower = pin.toLowerCase();
  if (SEQUENCES.some((run) => lower.includes(run))) out.push('Not a keyboard or number run.');
  if (loginId && lower === loginId.trim().toLowerCase()) out.push('Not the login id itself.');
  return out;
}

export type PostureRow = {
  id: string;
  severity: 'error' | 'warn' | 'info';
  text: string;
  fix: string;
};

/**
 * The security summary panel: what a CA would flag before handing the company
 * to staff. Checks the roster, not the vouchers.
 */
export function securityPosture(
  operators: CompanyOperator[],
  options?: { today?: ISODate },
): PostureRow[] {
  const today = options?.today;
  const out: PostureRow[] = [];
  const active = operators.filter((op) => op.active);

  if (operators.length === 0) {
    out.push({
      id: 'no_operators',
      severity: 'warn',
      text: 'No operators yet — anyone holding the company password can do anything.',
      fix: 'Add an owner',
    });
    return out;
  }
  if (active.length === 0) {
    out.push({
      id: 'all_inactive',
      severity: 'error',
      text: 'Every operator is switched off, so nobody can be recorded against an entry.',
      fix: 'Switch one back on',
    });
  }
  const owners = ownersOf(operators);
  if (owners.length === 0) {
    out.push({
      id: 'no_owner',
      severity: 'error',
      text: 'No active owner — security, period locks and backups have nobody to answer for them.',
      fix: 'Make one operator the owner',
    });
  } else if (owners.length > 1) {
    out.push({
      id: 'many_owners',
      severity: 'info',
      text: `${owners.length} operators hold the owner role: ${owners.map((op) => op.name).join(', ')}.`,
      fix: 'Review the roster',
    });
  }

  const seen = new Map<string, CompanyOperator[]>();
  for (const op of operators) {
    const key = op.loginId.trim().toLowerCase();
    seen.set(key, [...(seen.get(key) ?? []), op]);
  }
  for (const [key, rows] of seen) {
    if (rows.length > 1) {
      out.push({
        id: `duplicate_login_${key}`,
        severity: 'error',
        text: `“${rows[0].loginId}” is used by ${rows.length} operators — the audit trail cannot say who acted.`,
        fix: 'Rename one login',
      });
    }
  }

  for (const op of active) {
    const rights = operatorRights(op);
    if (rights.has('voucher.delete') && !rights.has('voucher.approve') && op.role !== 'owner') {
      out.push({
        id: `unchecked_delete_${op.id}`,
        severity: 'warn',
        text: `${op.name} may delete a voucher that nobody can approve.`,
        fix: 'Take delete away',
      });
    }
    if (pinMatches(op, '1234')) {
      out.push({
        id: `weak_pin_${op.id}`,
        severity: 'error',
        text: `${op.name} is still on the PIN issued when the operator was created.`,
        fix: 'Reset the PIN',
      });
    }
    if (op.role === 'auditor' && rights.has('voucher.create')) {
      out.push({
        id: `auditor_writes_${op.id}`,
        severity: 'warn',
        text: `${op.name} is an auditor but can still create vouchers.`,
        fix: 'Remove the grant',
      });
    }
    if (today && op.lastSeenAt && daysBetween(op.lastSeenAt.slice(0, 10), today) > 90) {
      out.push({
        id: `stale_${op.id}`,
        severity: 'info',
        text: `${op.name} has not signed in for ${daysBetween(op.lastSeenAt.slice(0, 10), today)} days.`,
        fix: 'Switch off if they have left',
      });
    }
  }
  return out;
}

function daysBetween(from: ISODate, to: ISODate): number {
  const a = Date.parse(from);
  const b = Date.parse(to);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

/**
 * The roster a new company starts with: the owner plus one data-entry operator,
 * so the security screen has something to demonstrate on the first open.
 */
export function defaultOperators(
  ownerName: string,
  loginId: string,
  today: ISODate,
): CompanyOperator[] {
  const ownerLogin = (loginId || 'owner').toLowerCase();
  return [
    {
      id: 'opr-owner',
      name: ownerName || 'Owner',
      loginId: ownerLogin,
      pinDigest: digestPin('1234', ownerLogin),
      role: 'owner',
      active: true,
      createdAt: today,
    },
    {
      id: 'opr-entry',
      name: 'Data entry desk',
      loginId: `${ownerLogin}.entry`,
      pinDigest: digestPin('2580', `${ownerLogin}.entry`),
      role: 'data_entry',
      active: true,
      createdAt: today,
    },
  ];
}

export type OperatorSeed = {
  name: string;
  loginId: string;
  role: OperatorRole;
  active?: boolean;
  allow?: Permission[];
  deny?: Permission[];
  lastSeenAt?: ISODateTime;
  createdAt?: ISODate;
  /** Only used to build the stored digest; the seed is demo data. */
  pin?: string;
};

/** Build a roster from a compact seed — used by the demo data. */
export function operatorsFromSeed(seed: OperatorSeed[], fallbackLogin: string): CompanyOperator[] {
  return seed.map((row, index) => {
    const loginId = (row.loginId || `${fallbackLogin}-${index + 1}`).toLowerCase();
    return {
      id: `opr-${loginId.replace(/[^a-z0-9]+/g, '-')}`,
      name: row.name,
      loginId,
      pinDigest: digestPin(row.pin ?? '1234', loginId),
      role: row.role,
      active: row.active ?? true,
      allow: row.allow,
      deny: row.deny,
      createdAt: row.createdAt ?? '2026-04-01',
      lastSeenAt: row.lastSeenAt,
    } satisfies CompanyOperator;
  });
}
