import { describe, expect, it } from 'vitest';
import { sealCredential } from './credentials';
import type { NotificationSettings, PlanConfig, TenantClient } from '@/types/admin';
import { DEFAULT_PLANS, DEFAULT_RULES, DEFAULT_SETTINGS, DEFAULT_TEMPLATE } from './constants';
import {
  buildManualReminder,
  evaluateReminders,
  periodKey,
  reminderAmount,
} from './reminders';

const plan: PlanConfig = DEFAULT_PLANS[1];
const settings: NotificationSettings = { ...DEFAULT_SETTINGS, autoReminders: true };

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
    nextDueDate: '2026-11-19',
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

describe('evaluateReminders', () => {
  it('produces a candidate on the rule offset day', () => {
    const candidates = evaluateReminders(
      [client()],
      [plan],
      DEFAULT_RULES,
      DEFAULT_TEMPLATE.body,
      settings,
      '2026-11-16',
      [],
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0].rule.id).toBe('rule-before-3');
    expect(candidates[0].phone).toBe('919876543210');
    expect(candidates[0].message).toContain('Test Traders');
    expect(candidates[0].message).toContain('Professional');
    expect(candidates[0].message).toContain('₹999');
    expect(candidates[0].message).toContain('upi://pay?');
    expect(candidates[0].waUrl).toContain('https://wa.me/919876543210?text=');
  });

  it('dedupes candidates already sent for the period', () => {
    const dueDate = '2026-11-19';
    const key = periodKey('cl-test', 'rule-before-3', dueDate);
    const candidates = evaluateReminders(
      [client()],
      [plan],
      DEFAULT_RULES,
      DEFAULT_TEMPLATE.body,
      settings,
      '2026-11-16',
      [
        {
          id: 'log-1',
          clientId: 'cl-test',
          clientName: 'Test Traders',
          ruleId: 'rule-before-3',
          ruleLabel: '3 days before due',
          periodKey: key,
          phone: '919876543210',
          message: 'sent',
          waUrl: 'https://wa.me/919876543210',
          sentAt: '2026-11-16T09:00:00.000Z',
        },
      ],
    );
    expect(candidates).toHaveLength(0);
  });

  it('skips when automation is off', () => {
    const candidates = evaluateReminders(
      [client()],
      [plan],
      DEFAULT_RULES,
      DEFAULT_TEMPLATE.body,
      { ...settings, autoReminders: false },
      '2026-11-16',
      [],
    );
    expect(candidates).toHaveLength(0);
  });

  it('skips clients with unusable phone numbers', () => {
    const candidates = evaluateReminders(
      [client({ mobile: '12345' })],
      [plan],
      DEFAULT_RULES,
      DEFAULT_TEMPLATE.body,
      settings,
      '2026-11-16',
      [],
    );
    expect(candidates).toHaveLength(0);
  });

  it('skips deactivated clients', () => {
    const candidates = evaluateReminders(
      [client({ isActive: false })],
      [plan],
      DEFAULT_RULES,
      DEFAULT_TEMPLATE.body,
      settings,
      '2026-11-16',
      [],
    );
    expect(candidates).toHaveLength(0);
  });

  it('falls back to the plan price when amount due is zero', () => {
    expect(reminderAmount(client({ amountDue: 0 }), plan)).toBe(999);
    expect(reminderAmount(client({ amountDue: 0, billingCycle: 'yearly' }), plan)).toBe(
      9999,
    );
  });
});

describe('buildManualReminder', () => {
  it('builds a manual candidate with due date content', () => {
    const candidate = buildManualReminder(
      client(),
      plan,
      settings,
      DEFAULT_TEMPLATE.body,
      '2026-11-16',
    );
    expect(candidate.rule.id).toBe('manual');
    expect(candidate.dueDate).toBe('2026-11-19');
    expect(candidate.periodKey).toBe('cl-test:manual:2026-11-19');
    expect(candidate.message).toContain('₹999');
  });
});
