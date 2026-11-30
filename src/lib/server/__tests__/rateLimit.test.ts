// M4 security gate: password guessing must hit a wall. These tests pin the
// three windows (identity, account, client), the reset behaviour and the fact
// that a successful sign-in clears the earlier failures for that account.
import { describe, expect, it } from 'vitest';
import { LoginGuard, tooManyAttemptsMessage, type WindowPolicy } from '../rateLimit';

const POLICY: Record<'identity' | 'account' | 'client', WindowPolicy> = {
  identity: { maxAttempts: 3, windowMs: 60_000 },
  account: { maxAttempts: 5, windowMs: 60_000 },
  client: { maxAttempts: 8, windowMs: 60_000 },
};

function makeGuard() {
  let now = 1_000_000;
  const guard = new LoginGuard(POLICY, () => now);
  return {
    guard,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('LoginGuard', () => {
  it('allows attempts below the identity cap', () => {
    const { guard } = makeGuard();
    expect(guard.check('a@x.test', '1.1.1.1').allowed).toBe(true);
    guard.fail('a@x.test', '1.1.1.1');
    guard.fail('a@x.test', '1.1.1.1');
    expect(guard.check('a@x.test', '1.1.1.1').allowed).toBe(true);
  });

  it('blocks the same email from the same IP after the identity cap', () => {
    const { guard } = makeGuard();
    for (let i = 0; i < 3; i += 1) guard.fail('a@x.test', '1.1.1.1');
    const decision = guard.check('a@x.test', '1.1.1.1');
    expect(decision.allowed).toBe(false);
    expect(decision.scope).toBe('identity');
    expect(decision.retryAfterSeconds).toBe(60);
  });

  it('blocks the same account from a new IP once the account cap is hit', () => {
    const { guard } = makeGuard();
    for (let i = 0; i < 5; i += 1) guard.fail('a@x.test', `10.0.0.${i}`);
    const decision = guard.check('a@x.test', '10.0.0.99');
    expect(decision.allowed).toBe(false);
    expect(decision.scope).toBe('account');
  });

  it('blocks an IP spraying many accounts once the client cap is hit', () => {
    const { guard } = makeGuard();
    for (let i = 0; i < 8; i += 1) guard.fail(`user${i}@x.test`, '9.9.9.9');
    const decision = guard.check('fresh@x.test', '9.9.9.9');
    expect(decision.allowed).toBe(false);
    expect(decision.scope).toBe('client');
  });

  it('releases the block when the window expires', () => {
    const { guard, advance } = makeGuard();
    for (let i = 0; i < 3; i += 1) guard.fail('a@x.test', '1.1.1.1');
    expect(guard.check('a@x.test', '1.1.1.1').allowed).toBe(false);
    advance(60_001);
    expect(guard.check('a@x.test', '1.1.1.1').allowed).toBe(true);
  });

  it('clears identity and account counters on a successful sign-in', () => {
    const { guard } = makeGuard();
    for (let i = 0; i < 3; i += 1) guard.fail('a@x.test', '1.1.1.1');
    expect(guard.check('a@x.test', '1.1.1.1').allowed).toBe(false);
    guard.succeed('a@x.test', '1.1.1.1');
    expect(guard.check('a@x.test', '1.1.1.1').allowed).toBe(true);
  });

  it('treats email case and surrounding space as one identity', () => {
    const { guard } = makeGuard();
    for (let i = 0; i < 3; i += 1) guard.fail('  A@X.test ', '1.1.1.1');
    expect(guard.check('a@x.test', '1.1.1.1').allowed).toBe(false);
  });

  it('prunes expired counters instead of growing forever', () => {
    const { guard, advance } = makeGuard();
    guard.fail('a@x.test', '1.1.1.1');
    expect(guard.trackedKeys).toBe(3);
    advance(60_001);
    guard.check('b@x.test', '2.2.2.2');
    expect(guard.trackedKeys).toBe(0);
  });

  it('words the refusal in whole minutes without leaking account existence', () => {
    expect(tooManyAttemptsMessage(1)).toBe('Too many sign-in attempts. Try again in 1 minute.');
    expect(tooManyAttemptsMessage(61)).toBe('Too many sign-in attempts. Try again in 2 minutes.');
    expect(tooManyAttemptsMessage(900)).not.toMatch(/email|account|exist/i);
  });
});