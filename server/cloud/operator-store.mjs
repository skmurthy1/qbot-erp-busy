// Server-side operator roster sync (phase 0–2). The workspace document remains the
// visible roster while enforcement is off; these rows are the authority a later
// gate reads. Sync is best-effort: a credential fault must never fail a workspace
// save, because shadow mode is not allowed to break the product.
import { AppError, rows } from './http.mjs';
import { hashPin, legacyPinDigest, pinProblems, rightsFor, verifyPin } from './permissions.mjs';

const text = (value) => (typeof value === 'string' ? value : '');
const flag = (value) => (value === true || value === 1 ? 1 : 0);

export function credentialKey(clientId, operatorId) {
  return `${clientId}\u0000${operatorId}`;
}

export function operatorsInDoc(doc, clientId = null) {
  const erpData = doc?.erpData && typeof doc.erpData === 'object' ? doc.erpData : {};
  const out = [];
  for (const [id, dataset] of Object.entries(erpData)) {
    if (clientId && id !== clientId) continue;
    const list = Array.isArray(dataset?.operators) ? dataset.operators : [];
    for (const row of list) {
      if (!row || typeof row !== 'object' || !row.id) continue;
      out.push({ clientId: id, operator: row });
    }
  }
  return out;
}

export function publicOperator(row, docOperator = null) {
  return {
    id: row.operator_id,
    name: docOperator?.name ?? row.name ?? row.login_id,
    loginId: row.login_id,
    role: row.role,
    active: Boolean(row.active),
    allow: safeArray(row.allow_json),
    deny: safeArray(row.deny_json),
    rights: [...rightsFor({ role: row.role, allow: safeArray(row.allow_json), deny: safeArray(row.deny_json) })],
    lastSeenAt: row.last_seen_at ?? null,
    pinIsDefault: Boolean(row.pin_is_default),
    upgraded: row.pin_algo === 'pbkdf2',
  };
}

function safeArray(value) {
  try {
    const parsed = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function sameArray(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Make operator_credentials match the document roster. Existing PBKDF2 hashes are
 * preserved unless the document's client-side digest changed (a new PIN typed into
 * Security); that new PIN can only be stored as a legacy digest until it is used.
 */
export async function syncOperatorCredentials(db, userId, doc, now = Date.now()) {
  const stamp = new Date(now).toISOString();
  let existing;
  try {
    existing = rows(await db.from('operator_credentials').select('*').eq('user_id', userId));
  } catch {
    return { ok: false, synced: 0, removed: 0 };
  }
  const byKey = new Map(existing.map((row) => [credentialKey(row.client_id, row.operator_id), row]));
  const wanted = new Set();
  let synced = 0;

  for (const { clientId, operator } of operatorsInDoc(doc)) {
    const operatorId = String(operator.id);
    const loginId = text(operator.loginId).trim().toLowerCase();
    if (!loginId) continue;
    const key = credentialKey(clientId, operatorId);
    if (wanted.has(key)) continue;
    wanted.add(key);
    const role = text(operator.role) || 'data_entry';
    const allow = Array.isArray(operator.allow) ? operator.allow : [];
    const deny = Array.isArray(operator.deny) ? operator.deny : [];
    const active = flag(operator.active !== false);
    const digest = text(operator.pinDigest);
    const row = byKey.get(key);

    try {
      if (!row) {
        await db.from('operator_credentials').insertIfAbsent({
          user_id: userId,
          client_id: clientId,
          operator_id: operatorId,
          login_id: loginId,
          pin_hash: digest ? `fnv16$${digest}` : 'fnv16$',
          pin_algo: 'fnv16',
          legacy_digest: digest || null,
          pin_is_default: digest && digest === legacyPinDigest('1234', loginId) ? 1 : 0,
          role,
          active,
          allow_json: JSON.stringify(allow),
          deny_json: JSON.stringify(deny),
          rights_version: 1,
          created_at: text(operator.createdAt) || stamp,
          updated_at: stamp,
          last_seen_at: text(operator.lastSeenAt) || null,
        }, { onConflict: 'user_id,client_id,operator_id' });
        synced += 1;
      } else {
        const pinChanged = Boolean(digest) && digest !== row.legacy_digest;
        const rightsChanged = row.role !== role
          || Boolean(row.active) !== Boolean(active)
          || !sameArray(safeArray(row.allow_json), allow)
          || !sameArray(safeArray(row.deny_json), deny);
        const loginChanged = row.login_id !== loginId;
        const seenChanged = (row.last_seen_at ?? null) !== (operator.lastSeenAt ?? null);
        if (pinChanged || rightsChanged || loginChanged || seenChanged) {
          await db.from('operator_credentials').update({
            login_id: loginId,
            ...(pinChanged ? {
              pin_hash: `fnv16$${digest}`,
              pin_algo: 'fnv16',
              legacy_digest: digest,
              pin_is_default: digest === legacyPinDigest('1234', loginId) ? 1 : 0,
            } : {}),
            role,
            active,
            allow_json: JSON.stringify(allow),
            deny_json: JSON.stringify(deny),
            ...(rightsChanged || pinChanged ? { rights_version: Number(row.rights_version ?? 1) + 1 } : {}),
            updated_at: stamp,
            last_seen_at: text(operator.lastSeenAt) || null,
          }).eq('user_id', userId).eq('client_id', clientId).eq('operator_id', operatorId);
          synced += 1;
        }
      }
    } catch {
      // A duplicate login id or a transient write fault is logged by the caller; the
      // save itself is not failed while enforcement is off.
    }
  }

  let removed = 0;
  for (const row of existing) {
    if (wanted.has(credentialKey(row.client_id, row.operator_id))) continue;
    try {
      await db.from('operator_credentials').delete()
        .eq('user_id', userId).eq('client_id', row.client_id).eq('operator_id', row.operator_id);
      removed += 1;
    } catch {
      // keep the row; the next sync retries
    }
  }
  return { ok: true, synced, removed };
}

export async function findCredentialByLogin(db, userId, clientId, loginId) {
  const rowsFound = rows(await db.from('operator_credentials').select('*')
    .eq('user_id', userId).eq('client_id', clientId).eq('login_id', String(loginId).trim().toLowerCase())
    .limit(1));
  return rowsFound[0] ?? null;
}

export async function findCredential(db, userId, clientId, operatorId) {
  const rowsFound = rows(await db.from('operator_credentials').select('*')
    .eq('user_id', userId).eq('client_id', clientId).eq('operator_id', operatorId).limit(1));
  return rowsFound[0] ?? null;
}

/**
 * Verify a PIN and opportunistically replace the legacy digest. Returns null for any
 * failure so the route can answer one generic code (no login-id enumeration).
 */
export async function verifyOperatorPin(db, { userId, clientId, loginId, pin, now = Date.now() }) {
  const row = await findCredentialByLogin(db, userId, clientId, loginId);
  if (!row || !row.active) return null;
  const verdict = await verifyPin(row.pin_hash, pin, row.login_id);
  if (!verdict.ok) return null;
  const stamp = new Date(now).toISOString();
  const patch = { last_seen_at: stamp, updated_at: stamp };
  if (verdict.needsUpgrade) {
    patch.pin_hash = await hashPin(pin, row.login_id);
    patch.pin_algo = 'pbkdf2';
    patch.legacy_digest = row.legacy_digest ?? null;
    patch.pin_is_default = verdict.isDefault ? 1 : 0;
    patch.rights_version = Number(row.rights_version ?? 1) + 1;
  }
  try {
    await db.from('operator_credentials').update(patch)
      .eq('user_id', userId).eq('client_id', clientId).eq('operator_id', row.operator_id);
  } catch {
    // A failed upgrade still leaves a valid legacy credential; the session can start.
  }
  return {
    ...row,
    ...patch,
    pin_is_default: patch.pin_is_default ?? row.pin_is_default,
    rights_version: patch.rights_version ?? row.rights_version,
    pinDefault: Boolean(patch.pin_is_default ?? row.pin_is_default),
  };
}

export function validateOperatorInput(input, { requirePin = false } = {}) {
  const name = text(input?.name).trim();
  const loginId = text(input?.loginId).trim().toLowerCase();
  const role = text(input?.role);
  const pin = text(input?.pin);
  if (!name) throw new AppError('invalid_operator', 400);
  if (!loginId) throw new AppError('invalid_operator', 400);
  if (!['owner', 'manager', 'accountant', 'data_entry', 'cashier', 'auditor'].includes(role)) {
    throw new AppError('invalid_operator', 400);
  }
  if (requirePin || pin) {
    const problems = pinProblems(pin, loginId);
    if (problems.length) throw new AppError('invalid_pin', 400);
  }
  return {
    name,
    loginId,
    role,
    pin,
    active: input?.active !== false,
    allow: Array.isArray(input?.allow) ? input.allow : [],
    deny: Array.isArray(input?.deny) ? input.deny : [],
  };
}
