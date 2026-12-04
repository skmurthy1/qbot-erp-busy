// Server-side permission vocabulary and change classification (phases 0–3).
//
// Nothing here blocks a request while PERMISSIONS_ENFORCE is off. The classifier
// turns a workspace diff into the permissions the change would need, so the shadow
// log can show what enforcement *would* have decided. Keep the role table in step
// with src/lib/security.ts; src/lib/permissionsParity.test.ts compares the two.
import { AppError } from './http.mjs';

export const PERMISSIONS = [
  'voucher.create',
  'voucher.alter',
  'voucher.delete',
  'voucher.post',
  'voucher.approve',
  'payment.approve',
  'requisition.approve',
  'budget.approve',
  'masters.manage',
  'stock.manage',
  'gst.file',
  'tds.manage',
  'payroll.run',
  'reports.view',
  'period.lock',
  'security.manage',
  'data.export',
  'data.restore',
];

const ALL = [...PERMISSIONS];

export const ROLE_RIGHTS = {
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

export function rightsFor({ role, allow = [], deny = [] }) {
  const out = new Set(ROLE_RIGHTS[role] ?? []);
  for (const key of Array.isArray(allow) ? allow : []) out.add(key);
  for (const key of Array.isArray(deny) ? deny : []) out.delete(key);
  return out;
}

export function operatorCan(operator, permission) {
  if (!operator) return true; // company login, exactly the client-side reading
  if (!operator.active) return false;
  return rightsFor(operator).has(permission);
}

/**
 * The client-side PIN digest, kept only so an existing workspace can be migrated
 * without asking every operator to choose a new PIN. New hashes never use this.
 */
export function legacyPinDigest(pin, loginId) {
  const salted = `${String(loginId).trim().toLowerCase()}::${pin}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < salted.length; i += 1) {
    const c = salted.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c + i, 0x85ebca6b) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).slice(0, 16);
}

const PBKDF2_ITERATIONS = 210_000;
const SALT_BYTES = 32;
const KEY_BYTES = 32;

function toBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value) {
  const padded = String(value).replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function equalBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function derivePin(pin, loginId, salt, iterations) {
  const material = new TextEncoder().encode(`${String(loginId).trim().toLowerCase()}::${pin}`);
  const key = await crypto.subtle.importKey('raw', material, 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    key,
    KEY_BYTES * 8,
  );
  return new Uint8Array(bits);
}

export async function hashPin(pin, loginId) {
  const salt = new Uint8Array(SALT_BYTES);
  crypto.getRandomValues(salt);
  const hash = await derivePin(pin, loginId, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toBase64Url(salt)}$${toBase64Url(hash)}`;
}

/**
 * Verify a stored credential. A legacy `fnv16$…` record reports needsUpgrade so the
 * caller can replace it with PBKDF2 the moment the PIN is available.
 */
export async function verifyPin(storedHash, pin, loginId) {
  const value = String(storedHash ?? '');
  if (value.startsWith('fnv16$')) {
    const digest = value.slice('fnv16$'.length);
    const ok = digest === legacyPinDigest(pin, loginId);
    return { ok, needsUpgrade: ok, isDefault: digest === legacyPinDigest('1234', loginId) };
  }
  const [scheme, iterations, salt, expected] = value.split('$');
  if (scheme !== 'pbkdf2' || !iterations || !salt || !expected) return { ok: false, needsUpgrade: false, isDefault: false };
  const count = Number(iterations);
  if (!Number.isSafeInteger(count) || count < 100_000 || count > 1_000_000) {
    return { ok: false, needsUpgrade: false, isDefault: false };
  }
  const derived = await derivePin(pin, loginId, fromBase64Url(salt), count);
  return { ok: equalBytes(derived, fromBase64Url(expected)), needsUpgrade: false, isDefault: false };
}

export function pinProblems(pin, loginId = '') {
  const out = [];
  if (typeof pin !== 'string') return ['A PIN is required.'];
  if (pin.length < 4) out.push('At least four characters.');
  if (pin.length > 32) out.push('No more than 32 characters.');
  if (/^(.)\1+$/.test(pin)) out.push('Not the same character over and over.');
  const lower = pin.toLowerCase();
  for (const run of ['0123', '1234', '2345', '3456', '4321', '9876', 'abcd', 'qwer']) {
    if (lower.includes(run)) out.push('Not a keyboard or number run.');
  }
  if (loginId && lower === String(loginId).trim().toLowerCase()) out.push('Not the login id itself.');
  return out;
}

const stable = (value) => {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stable(value[key]);
    return out;
  }
  return value;
};

const same = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));

const VOUCHER_IGNORED = new Set([
  'history', 'status', 'posting', 'postedAt', 'approval', 'deleted', 'deleteReason',
]);

function voucherFingerprint(voucher) {
  const copy = {};
  for (const [key, value] of Object.entries(voucher ?? {})) {
    if (!VOUCHER_IGNORED.has(key)) copy[key] = value;
  }
  return stable(copy);
}

const SECTION_RIGHTS = {
  accounts: 'masters.manage',
  ledgers: 'masters.manage',
  masterLists: 'masters.manage',
  currencies: 'masters.manage',
  fxRates: 'masters.manage',
  landedCosts: 'masters.manage',
  defaults: 'masters.manage',
  voucherClasses: 'masters.manage',
  printTemplates: 'masters.manage',
  invoicePrint: 'masters.manage',
  features: 'masters.manage',
  config: 'masters.manage',
  costCentres: 'masters.manage',
  projects: 'masters.manage',
  fixedAssets: 'masters.manage',
  interestSchemes: 'masters.manage',
  scenarios: 'masters.manage',
  cashPlans: 'masters.manage',
  reportViews: null,
  activeScenarioId: null,
  stockItems: 'stock.manage',
  units: 'stock.manage',
  attributes: 'stock.manage',
  godowns: 'stock.manage',
  orders: 'voucher.create',
  requisitions: 'requisition.approve',
  budgets: 'budget.approve',
  gstFilings: 'gst.file',
  gstr2b: 'gst.file',
  itcDecisions: 'gst.file',
  imsDecisions: 'gst.file',
  ewaySets: 'gst.file',
  tdsChallans: 'tds.manage',
  employees: 'payroll.run',
  salaryRuns: 'payroll.run',
  attendance: 'payroll.run',
  periodLock: 'period.lock',
  brs: 'voucher.alter',
  period: null,
  audit: null,
};

function classifyVouchers(previous, next, out) {
  const before = new Map((Array.isArray(previous) ? previous : []).map((row) => [row?.id, row]));
  const after = new Map((Array.isArray(next) ? next : []).map((row) => [row?.id, row]));
  for (const [id, voucher] of after) {
    if (!id) continue;
    const old = before.get(id);
    if (!old) {
      out.push({ permission: 'voucher.create', action: 'create', entity: 'voucher', entityId: id });
      continue;
    }
    if (!old.deleted && voucher.deleted) {
      out.push({ permission: 'voucher.delete', action: 'delete', entity: 'voucher', entityId: id });
      continue;
    }
    const oldDecision = old.approval?.decision ?? null;
    const newDecision = voucher.approval?.decision ?? null;
    if (oldDecision !== newDecision) {
      out.push({ permission: 'voucher.approve', action: 'approve', entity: 'voucher', entityId: id });
      continue;
    }
    if ((old.status ?? null) !== (voucher.status ?? null)) {
      if (voucher.status === 'approval') {
        out.push({ permission: 'voucher.create', action: 'submit', entity: 'voucher', entityId: id });
      } else if (voucher.status === 'posted' || old.status === 'posted' || voucher.status === 'unposted') {
        out.push({ permission: 'voucher.post', action: 'post', entity: 'voucher', entityId: id });
      } else {
        out.push({ permission: 'voucher.alter', action: 'alter', entity: 'voucher', entityId: id });
      }
      continue;
    }
    if (!same(voucherFingerprint(old), voucherFingerprint(voucher))) {
      out.push({ permission: 'voucher.alter', action: 'alter', entity: 'voucher', entityId: id });
    }
  }
  for (const id of before.keys()) {
    if (id && !after.has(id)) {
      out.push({ permission: 'voucher.delete', action: 'delete', entity: 'voucher', entityId: id });
    }
  }
}

function classifyOperators(previous, next, out) {
  const strip = (row) => {
    const copy = { ...(row ?? {}) };
    delete copy.lastSeenAt;
    return copy;
  };
  const before = new Map((Array.isArray(previous) ? previous : []).map((row) => [row?.id, strip(row)]));
  const after = new Map((Array.isArray(next) ? next : []).map((row) => [row?.id, strip(row)]));
  for (const [id, row] of after) {
    if (!id) continue;
    if (!before.has(id) || !same(before.get(id), row)) {
      out.push({
        permission: 'security.manage',
        action: before.has(id) ? 'update' : 'create',
        entity: 'operator',
        entityId: id,
      });
    }
  }
  for (const id of before.keys()) {
    if (id && !after.has(id)) {
      out.push({ permission: 'security.manage', action: 'delete', entity: 'operator', entityId: id });
    }
  }
}

function newAuditActions(previous, next) {
  const before = Array.isArray(previous) ? previous.length : 0;
  const rows = Array.isArray(next) ? next.slice(before) : [];
  return rows.map((row) => String(row?.action ?? ''));
}

/**
 * What a save changed, in permissions. `clientId` scopes the comparison: an
 * operator session is unlocked for one company, so a change elsewhere is a separate
 * finding (`scope`) rather than mixed into this list.
 */
export function classifyChange(previousDoc, nextDoc, clientId) {
  const out = [];
  const previous = previousDoc?.erpData?.[clientId];
  const next = nextDoc?.erpData?.[clientId];
  if (!previous && !next) return out;
  if (!previous) {
    out.push({ permission: 'masters.manage', action: 'create_company', entity: 'client', entityId: clientId });
    return out;
  }
  if (!next) {
    out.push({ permission: 'data.restore', action: 'delete_company', entity: 'client', entityId: clientId });
    return out;
  }
  const audit = newAuditActions(previous.audit, next.audit);
  if (audit.some((action) => /books restored/i.test(action))) {
    out.push({ permission: 'data.restore', action: 'restore', entity: 'books', entityId: clientId });
  }
  classifyVouchers(previous.vouchers, next.vouchers, out);
  classifyOperators(previous.operators, next.operators, out);

  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  for (const key of keys) {
    if (key === 'vouchers' || key === 'operators' || key === 'audit') continue;
    if (same(previous[key], next[key])) continue;
    const permission = SECTION_RIGHTS[key];
    if (!permission) continue;
    out.push({ permission, action: 'update', entity: key, entityId: null });
  }

  const seen = new Set();
  return out.filter((row) => {
    const key = `${row.permission}\u0000${row.entity}\u0000${row.entityId ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** True when the incoming document changed anything outside the unlocked company. */
export function changedOutsideClient(previousDoc, nextDoc, clientId) {
  const ids = new Set([
    ...Object.keys(previousDoc?.erpData ?? {}),
    ...Object.keys(nextDoc?.erpData ?? {}),
  ]);
  for (const id of ids) {
    if (id === clientId) continue;
    if (!same(previousDoc?.erpData?.[id], nextDoc?.erpData?.[id])) return true;
  }
  return !same(previousDoc?.clients, nextDoc?.clients);
}

export function requiredPermissions(entries) {
  return [...new Set(entries.map((row) => row.permission))];
}

export function assertOperatorPin(pin) {
  const problems = pinProblems(pin);
  if (problems.length) throw new AppError('invalid_pin', 400);
  return pin;
}
