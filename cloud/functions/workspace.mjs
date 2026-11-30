// The cloud workspace: one JSON document per account, protected by an integer row
// version. A save only lands when the version the client last read is still the
// version in the table, so a second device never silently overwrites the first.
import { AppError, rows } from './http.mjs';

export async function loadWorkspace(db, userId) {
  const found = rows(await db.from('workspaces')
    .select('doc,version,updated_at').eq('user_id', userId).limit(1));
  if (found.length !== 1) return null;
  const row = found[0];
  if (typeof row.doc !== 'string' || !Number.isSafeInteger(row.version)) {
    throw new AppError('document_unreadable', 503);
  }
  let doc;
  try {
    doc = JSON.parse(row.doc);
  } catch {
    throw new AppError('document_unreadable', 503);
  }
  return { doc, version: row.version, updatedAt: row.updated_at };
}

/**
 * baseVersion 0 means "create only if this account has no cloud copy yet". Any other
 * value is the version the client believes it edited.
 */
export async function saveWorkspace(db, userId, baseVersion, doc, now = Date.now()) {
  const stamp = new Date(now).toISOString();
  const payload = JSON.stringify(doc);

  if (baseVersion === 0) {
    const inserted = rows(await db.from('workspaces').insertIfAbsent({
      user_id: userId, doc: payload, version: 1, updated_at: stamp,
    }, { onConflict: 'user_id' }).select('version'));
    if (inserted.length === 1) return { version: 1, created: true };
    // Another tab or device created it first: fall through to the conditional update
    // so the caller gets an honest conflict with the real version instead of a lie.
  }

  const updated = rows(await db.from('workspaces')
    .update({ doc: payload, version: baseVersion + 1, updated_at: stamp })
    .eq('user_id', userId).eq('version', baseVersion).select('version'));
  if (updated.length === 1) return { version: baseVersion + 1, created: false };

  const current = rows(await db.from('workspaces').select('version').eq('user_id', userId).limit(1));
  if (current.length !== 1 || !Number.isSafeInteger(current[0].version)) {
    // The write did not take and its outcome cannot be confirmed: report that rather
    // than guessing, and let the client re-read before sending anything else.
    throw new AppError('write_unconfirmed', 503);
  }
  throw new AppError('write_conflict', 409, { currentVersion: current[0].version });
}
