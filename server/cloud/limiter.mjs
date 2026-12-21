// Per-account, database-backed fixed-window limiter for login and registration.
// The counter survives instances and restarts, and every increment is a real
// compare-and-set: the window start and count that were read are reused as the
// predicates of the same write, so a zero-row result proves another writer won the
// race. When a write outcome is unknown nothing is replayed — the request fails
// closed instead of being waved through.
import { AppError, rows } from './http.mjs';

export const LIMITS = {
  login: { maxAttempts: 10, windowMs: 15 * 60 * 1000 },
  // The account window stops one mailbox being guessed at; the address window stops
  // one host minting hundreds of accounts so every login attempt pays PBKDF2.
  // A shared front door or the browser suite signs many real accounts in from one address;
  // this ceiling is raisable, the `login` account window above is not.
  loginIp: {
    maxAttempts: Number(process.env.NEXORA_LOGIN_IP_LIMIT) || 30,
    windowMs: 15 * 60 * 1000,
  },
  register: { maxAttempts: 5, windowMs: 60 * 60 * 1000 },
  // The browser suite signs up a fresh workspace per test from one loopback address;
  // a deployment can raise this ceiling without changing the account window above.
  registerIp: {
    maxAttempts: Number(process.env.NEXORA_REGISTER_IP_LIMIT) || 10,
    windowMs: 60 * 60 * 1000,
  },
  // Password-reset requests are counted per account so a mailbox cannot be flooded
  // and the endpoint cannot be used to enumerate accounts by volume.
  reset: { maxAttempts: 5, windowMs: 60 * 60 * 1000 },
  resetIp: { maxAttempts: 20, windowMs: 60 * 60 * 1000 },
  verify: { maxAttempts: 5, windowMs: 60 * 60 * 1000 },
  verifyIp: { maxAttempts: 10, windowMs: 60 * 60 * 1000 },
  // A PIN is short, so guessing is bounded per operator and per address. The
  // counter never blocks a workspace save while enforcement is off.
  operatorUnlock: { maxAttempts: 10, windowMs: 15 * 60 * 1000 },
  operatorUnlockIp: { maxAttempts: 40, windowMs: 15 * 60 * 1000 },
};

// Sized for "one burst can reach 2x the window cap": within budget a caller gets a
// definite 429, and under pathological contention the bounded loop fails closed.
const MAX_CAS_ATTEMPTS = 24;

const bucketKey = (scope, account) => `${scope}:${account}`;
const iso = (ms) => new Date(ms).toISOString();

async function readBucket(db, key) {
  return rows(await db.from('auth_limiter')
    .select('key,window_started_at,attempt_count').eq('key', key).limit(1));
}

export async function consume(db, scope, account, now = Date.now()) {
  const limit = LIMITS[scope];
  if (!limit) throw new AppError('limiter_unavailable', 503);
  const key = bucketKey(scope, account);

  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    const found = await readBucket(db, key);

    if (found.length === 0) {
      // First sight of this key: insert-or-ignore on a unique primary key is the
      // atomic decision, so only one concurrent writer starts the window.
      const inserted = rows(await db.from('auth_limiter').insertIfAbsent({
        key, window_started_at: iso(now), attempt_count: 1,
      }, { onConflict: 'key' }).select('key'));
      if (inserted.length === 1) return { allowed: true, remaining: limit.maxAttempts - 1 };
      continue;
    }

    const row = found[0];
    const startedAt = Date.parse(row.window_started_at);
    const count = row.attempt_count;
    if (typeof row.window_started_at !== 'string' || !Number.isSafeInteger(count) || count < 0) {
      throw new AppError('limiter_unavailable', 503);
    }

    if (!Number.isFinite(startedAt) || now - startedAt >= limit.windowMs) {
      // Expired window: reset against the window start we actually observed, so a
      // concurrent writer that already rolled it is not overwritten.
      const reset = rows(await db.from('auth_limiter')
        .update({ window_started_at: iso(now), attempt_count: 1 })
        .eq('key', key).eq('window_started_at', row.window_started_at).select('key'));
      if (reset.length === 1) return { allowed: true, remaining: limit.maxAttempts - 1 };
      continue;
    }

    if (count >= limit.maxAttempts) {
      return { allowed: false, retryAfterMs: Math.max(0, startedAt + limit.windowMs - now) };
    }

    const incremented = rows(await db.from('auth_limiter')
      .update({ attempt_count: count + 1 })
      .eq('key', key).eq('window_started_at', row.window_started_at).eq('attempt_count', count)
      .select('key'));
    if (incremented.length === 1) return { allowed: true, remaining: limit.maxAttempts - (count + 1) };
  }

  throw new AppError('limiter_busy', 503);
}

// Deliberately no "clear the counter on successful login": that could only be
// predicated on the window start, so it would clobber a concurrent increment and it
// would let an attacker trade successful logins for unlimited guesses.
// Accumulating the fixed window is simpler and stricter.
