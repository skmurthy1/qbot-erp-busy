// Retention: nothing in this app ever deletes a row on a schedule, so auth traffic is
// the only clock available. Each sweep runs lazily, at most once per interval inside a
// warm isolate, and removes exactly what can no longer be used:
//
//   sessions     — expired by TTL, or revoked longer than the forensic grace
//   auth_limiter — windows older than any limit could still be enforcing
//
// Every statement carries a filter; an unfiltered delete is never issued. Failures are
// swallowed on purpose: retention is housekeeping, and a dead table must not turn a
// correct password into a 500. The next sweep tries again.
const iso = (ms) => new Date(ms).toISOString();

export const SESSION_REVOKED_GRACE_MS = 24 * 60 * 60 * 1000;
export const LINK_REVOKED_GRACE_MS = 24 * 60 * 60 * 1000;
export const LIMITER_RETENTION_MS = 24 * 60 * 60 * 1000;
export const SWEEP_INTERVAL_MS = 10 * 60 * 1000;

// Per isolate, not per account. A cold start is allowed to sweep again; that costs a
// few empty DELETEs and keeps the clock free of another table.
let lastSweepAt = Number.NEGATIVE_INFINITY;

export function resetSweepClock() {
  lastSweepAt = Number.NEGATIVE_INFINITY;
}

async function settled(statement) {
  try {
    const result = await statement;
    return !result?.error;
  } catch {
    return false;
  }
}

export async function sweep(db, now = Date.now()) {
  if (now - lastSweepAt < SWEEP_INTERVAL_MS) return { ran: false, statements: [] };
  lastSweepAt = now;

  const statements = [
    { table: 'sessions', reason: 'expired', ok: await settled(db.from('sessions').delete().lt('expires_at', iso(now))) },
    {
      table: 'sessions',
      reason: 'revoked',
      ok: await settled(db.from('sessions').delete().lt('revoked_at', iso(now - SESSION_REVOKED_GRACE_MS))),
    },
    {
      table: 'auth_limiter',
      reason: 'stale window',
      ok: await settled(db.from('auth_limiter').delete().lt('window_started_at', iso(now - LIMITER_RETENTION_MS))),
    },
    {
      table: 'password_resets',
      reason: 'expired link',
      ok: await settled(db.from('password_resets').delete().lt('expires_at', iso(now))),
    },
    {
      table: 'password_resets',
      reason: 'spent link',
      ok: await settled(db.from('password_resets').delete().lt('used_at', iso(now - LINK_REVOKED_GRACE_MS))),
    },
    {
      table: 'email_verifications',
      reason: 'expired link',
      ok: await settled(db.from('email_verifications').delete().lt('expires_at', iso(now))),
    },
    {
      table: 'email_verifications',
      reason: 'spent link',
      ok: await settled(db.from('email_verifications').delete().lt('used_at', iso(now - LINK_REVOKED_GRACE_MS))),
    },
  ];

  return { ran: true, statements };
}
