import { describe, expect, it } from 'vitest';
import { sealCredential } from './credentials';
import type { TenantClient } from '@/types/admin';
import { DEFAULT_SETTINGS } from './constants';
import { autoDeactivate, daysRemaining, deriveStatus } from './subscription';

function client(patch: Partial<TenantClient> = {}): TenantClient {
  return {
    id: 'cl-test',
    businessName: 'Test Traders',
    ownerName: 'Test Owner',
    mobile: '9876543210',
    email: 'test@example.in',
    gstin: '27AABCS1429B1Z1',
    stateCode: '27',
    planTier: 'professional',
    billingCycle: 'monthly',
    trialStartedAt: null,
    trialEndsAt: null,
    nextDueDate: '2026-12-01',
    lastPaidAt: null,
    amountDue: 999,
    paymentPending: false,
    autoRenew: true,
    isActive: true,
    createdAt: '2026-01-01',
    credentials: { portalId: 'NX-1001', ...sealCredential('secret'), dbName: 'nx_test' },
    ...patch,
  };
}

describe('deriveStatus', () => {
  it('marks a client with a future due date active', () => {
    expect(deriveStatus(client(), '2026-11-16')).toBe('active');
  });

  it('marks a trial inside the window', () => {
    expect(
      deriveStatus(
        client({ trialEndsAt: '2026-11-26', nextDueDate: null }),
        '2026-11-16',
      ),
    ).toBe('trial');
  });

  it('marks a trial ending within three days expiring', () => {
    expect(
      deriveStatus(
        client({ trialEndsAt: '2026-11-18', nextDueDate: null }),
        '2026-11-16',
      ),
    ).toBe('expiring');
  });

  it('marks a lapsed trial expired', () => {
    expect(
      deriveStatus(
        client({ trialEndsAt: '2026-11-15', nextDueDate: null }),
        '2026-11-16',
      ),
    ).toBe('expired');
  });

  it('marks an overdue due date expired', () => {
    expect(deriveStatus(client({ nextDueDate: '2026-11-10' }), '2026-11-16')).toBe(
      'expired',
    );
  });

  it('gives payment pending precedence over dates', () => {
    expect(
      deriveStatus(
        client({ paymentPending: true, nextDueDate: '2026-11-01' }),
        '2026-11-16',
      ),
    ).toBe('payment_pending');
  });

  it('gives deactivation highest precedence', () => {
    expect(deriveStatus(client({ isActive: false }), '2026-11-16')).toBe('deactivated');
  });
});

describe('daysRemaining', () => {
  it('returns null without a due date', () => {
    expect(daysRemaining(null, '2026-11-16')).toBeNull();
  });

  it('counts forward and backward in local dates', () => {
    expect(daysRemaining('2026-11-19', '2026-11-16')).toBe(3);
    expect(daysRemaining('2026-11-14', '2026-11-16')).toBe(-2);
  });
});

describe('autoDeactivate', () => {
  it('deactivates a client overdue past the grace period', () => {
    const result = autoDeactivate(
      [client({ id: 'cl-a', nextDueDate: '2026-11-14' })],
      { ...DEFAULT_SETTINGS, gracePeriodDays: 0 },
      '2026-11-16',
    );
    expect(result.deactivatedIds).toEqual(['cl-a']);
    expect(result.clients[0].isActive).toBe(false);
  });

  it('respects the grace period', () => {
    const result = autoDeactivate(
      [client({ id: 'cl-a', nextDueDate: '2026-11-14' })],
      { ...DEFAULT_SETTINGS, gracePeriodDays: 3 },
      '2026-11-16',
    );
    expect(result.deactivatedIds).toEqual([]);
  });

  it('never deactivates payment-pending clients', () => {
    const result = autoDeactivate(
      [client({ id: 'cl-a', nextDueDate: '2026-10-01', paymentPending: true })],
      { ...DEFAULT_SETTINGS, autoDeactivateExpired: true },
      '2026-11-16',
    );
    expect(result.deactivatedIds).toEqual([]);
  });

  it('honours the trial expiry toggle', () => {
    const result = autoDeactivate(
      [
        client({
          id: 'cl-trial',
          nextDueDate: null,
          trialEndsAt: '2026-11-10',
        }),
      ],
      { ...DEFAULT_SETTINGS, autoTrialExpiry: false },
      '2026-11-16',
    );
    expect(result.deactivatedIds).toEqual([]);
  });

  it('does not deactivate on the due date itself', () => {
    const result = autoDeactivate(
      [client({ id: 'cl-a', nextDueDate: '2026-11-16' })],
      DEFAULT_SETTINGS,
      '2026-11-16',
    );
    expect(result.deactivatedIds).toEqual([]);
  });
});
