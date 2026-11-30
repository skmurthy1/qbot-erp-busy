// Login throttling (blueprint ch5, M4 security gate): fixed-window counters for
// a single credential+client, a single account (across IPs) and a single client
// IP. Counters live in process memory — the current deployment runs one pm2
// fork, and a restart only cuts an attacker's penalty short. Before running
// more than one instance, move this behind a shared store (DB rows or Redis).
//
// The clock is injectable so the policy is tested without sleeping.

export interface WindowPolicy {
  maxAttempts: number;
  windowMs: number;
}

export type LimitScope = 'identity' | 'account' | 'client';

export interface GuardDecision {
  allowed: boolean;
  /** Seconds until the blocking window resets; 0 when allowed. */
  retryAfterSeconds: number;
  /** Which counter blocked the request; null when allowed. */
  scope: LimitScope | null;
}

const MINUTE = 60_000;

export const DEFAULT_LOGIN_POLICY: Record<LimitScope, WindowPolicy> = {
  identity: { maxAttempts: 5, windowMs: 15 * MINUTE },
  account: { maxAttempts: 10, windowMs: 15 * MINUTE },
  client: { maxAttempts: 30, windowMs: 15 * MINUTE },
};

interface Counter {
  count: number;
  resetAt: number;
}

class FixedWindow {
  private readonly counters = new Map<string, Counter>();

  constructor(private readonly policy: WindowPolicy) {}

  inspect(key: string, now: number): { allowed: boolean; retryAfterSeconds: number } {
    const counter = this.counters.get(key);
    if (!counter || now >= counter.resetAt) return { allowed: true, retryAfterSeconds: 0 };
    if (counter.count < this.policy.maxAttempts) return { allowed: true, retryAfterSeconds: 0 };
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((counter.resetAt - now) / 1000)),
    };
  }

  fail(key: string, now: number): void {
    const counter = this.counters.get(key);
    if (!counter || now >= counter.resetAt) {
      this.counters.set(key, { count: 1, resetAt: now + this.policy.windowMs });
      return;
    }
    counter.count += 1;
  }

  clear(key: string): void {
    this.counters.delete(key);
  }

  prune(now: number): void {
    for (const [key, counter] of this.counters) {
      if (now >= counter.resetAt) this.counters.delete(key);
    }
  }

  get size(): number {
    return this.counters.size;
  }
}

/**
 * Three independent fixed windows:
 *  - identity: same email from the same client IP (stops password guessing)
 *  - account:  same email from any IP (stops IP rotation against one account)
 *  - client:   same IP across accounts (stops spraying many accounts)
 *
 * Only failures are counted; a successful sign-in clears the identity and
 * account windows for that email so a legitimate user is not punished for
 * earlier typos.
 */
export class LoginGuard {
  private readonly identity: FixedWindow;
  private readonly account: FixedWindow;
  private readonly client: FixedWindow;

  constructor(
    policy: Record<LimitScope, WindowPolicy> = DEFAULT_LOGIN_POLICY,
    private readonly clock: () => number = Date.now,
  ) {
    this.identity = new FixedWindow(policy.identity);
    this.account = new FixedWindow(policy.account);
    this.client = new FixedWindow(policy.client);
  }

  check(email: string, clientIp: string): GuardDecision {
    const now = this.clock();
    this.identity.prune(now);
    this.account.prune(now);
    this.client.prune(now);

    const normalized = email.trim().toLowerCase();
    const scopes: Array<[LimitScope, FixedWindow, string]> = [
      ['identity', this.identity, `${normalized}|${clientIp}`],
      ['account', this.account, normalized],
      ['client', this.client, clientIp],
    ];
    for (const [scope, window, key] of scopes) {
      const verdict = window.inspect(key, now);
      if (!verdict.allowed) {
        return { allowed: false, retryAfterSeconds: verdict.retryAfterSeconds, scope };
      }
    }
    return { allowed: true, retryAfterSeconds: 0, scope: null };
  }

  fail(email: string, clientIp: string): void {
    const now = this.clock();
    const normalized = email.trim().toLowerCase();
    this.identity.fail(`${normalized}|${clientIp}`, now);
    this.account.fail(normalized, now);
    this.client.fail(clientIp, now);
  }

  succeed(email: string, clientIp: string): void {
    const normalized = email.trim().toLowerCase();
    this.identity.clear(`${normalized}|${clientIp}`);
    this.account.clear(normalized);
  }

  /** Visible for tests; the singleton never needs it. */
  get trackedKeys(): number {
    return this.identity.size + this.account.size + this.client.size;
  }
}

/** Human wording for the login page — never reveals whether the account exists. */
export function tooManyAttemptsMessage(retryAfterSeconds: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `Too many sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

/** One guard per server process, shared by every login action invocation. */
export const loginGuard = new LoginGuard();