import { describe, expect, it } from 'vitest';
import { sealCredential } from './credentials';
import type { TenantClient } from '@/types/admin';
import {
  availableTransitions,
  companyStatusOf,
  isWorkable,
  shutBlock,
  shutSpan,
  transitionAudit,
  transitionProblem,
} from './companyLifecycle';

function client(patch: Partial<TenantClient> = {}): TenantClient {
  return {
    id: 'cl-1',
    businessName: 'Mehta Garments',
    ownerName: 'Anil Mehta',
    mobile: '9845012345',
    email: 'anil@mehta.test',
    gstin: '27AABCM1234K1Z5',
    stateCode: '27',
    planTier: 'professional',
    billingCycle: 'monthly',
    trialStartedAt: null,
    trialEndsAt: null,
    nextDueDate: null,
    lastPaidAt: null,
    amountDue: 0,
    paymentPending: false,
    autoRenew: true,
    isActive: true,
    createdAt: '2026-04-01',
    credentials: { portalId: 'mehta', ...sealCredential('x'), dbName: 'mehta_books' },
    ...patch,
  };
}

describe('company status (P-008 / P-197)', () => {
  it('treats a company written before the lifecycle existed as active', () => {
    expect(companyStatusOf(client())).toBe('active');
    expect(isWorkable(client())).toBe(true);
    expect(shutBlock(client())).toBeNull();
  });

  it('refuses to shut without a reason and explains why', () => {
    expect(transitionProblem(client(), 'shut', { reason: '' })).toEqual([
      'Shut company records a reason in the audit trail — a blank reason is refused.',
    ]);
    expect(transitionProblem(client(), 'shut', { reason: '  ' })).toHaveLength(1);
    expect(transitionProblem(client(), 'shut', { reason: 'Auditor visit' })).toEqual([]);
  });

  it('reopens only a shut company and archives only a shut one', () => {
    expect(transitionProblem(client(), 'reopen', {})).toHaveLength(1);
    expect(transitionProblem(client(), 'archive', { reason: 'Moved to BUSY' })).toHaveLength(1);
    expect(transitionProblem(client({ companyStatus: 'shut' }), 'reopen', {})).toEqual([]);
    expect(
      transitionProblem(client({ companyStatus: 'shut' }), 'archive', { reason: 'Moved to BUSY' }),
    ).toEqual([]);
  });

  it('keeps archiving and restoring with the owner', () => {
    const shut = client({ companyStatus: 'shut' });
    expect(
      transitionProblem(shut, 'archive', { reason: 'Handed over', isOwner: false }),
    ).toContain('Archive company is the owner\'s decision.');
    expect(
      transitionProblem(shut, 'archive', {
        reason: 'Handed over',
        isOwner: false,
        operatorName: 'Ravi Kumar',
      }),
    ).toContain('Archive company is the owner\'s decision — Ravi Kumar cannot take it.');
    expect(transitionProblem(shut, 'shut', { reason: 'Closed' })).toEqual([
      'Shut company needs the company to be active — it is shut now.',
    ]);
  });

  it('offers only the moves the current status allows', () => {
    expect(availableTransitions(client()).map((row) => row.id)).toEqual(['shut']);
    expect(availableTransitions(client({ companyStatus: 'shut' })).map((row) => row.id)).toEqual([
      'reopen',
      'archive',
    ]);
    expect(availableTransitions(client({ companyStatus: 'archived' })).map((row) => row.id)).toEqual(
      ['restore'],
    );
    expect(
      availableTransitions(client({ companyStatus: 'shut' }), false).map((row) => row.id),
    ).toEqual(['reopen']);
  });

  it('blocks entry with the reason on record while shut or archived', () => {
    expect(shutBlock(client({ companyStatus: 'shut', shutReason: 'Audit finalisation' }))).toBe(
      'This company is shut — Audit finalisation. Reopen it with Alt+F4 before posting anything.',
    );
    expect(shutBlock(client({ companyStatus: 'archived' }))).toContain('read-only');
    expect(isWorkable(client({ companyStatus: 'archived' }))).toBe(false);
  });

  it('reads the shut span back in hours and days', () => {
    expect(shutSpan('2026-11-23T09:00:00.000Z', '2026-11-23T09:20:00.000Z')).toBe(
      'shut 20 minutes ago',
    );
    expect(shutSpan('2026-11-23T09:00:00.000Z', '2026-11-23T15:00:00.000Z')).toBe(
      'shut 6 hours ago',
    );
    expect(shutSpan('2026-11-20T09:00:00.000Z', '2026-11-23T09:00:00.000Z')).toBe('shut 3 days ago');
    expect(shutSpan(undefined, '2026-11-23T09:00:00.000Z')).toBe('the books are closed');
  });

  it('writes the audit line from the status the company is leaving', () => {
    expect(transitionAudit('shut', client(), 'Year-end audit').detail).toBe(
      'active → shut · Year-end audit · §17.1 UI-015 / P-197',
    );
    expect(transitionAudit('restore', client({ companyStatus: 'archived' })).detail).toBe(
      'archived → active · §17.1 UI-213 / P-008',
    );
    expect(transitionAudit('shut', client()).label).toBe('Mehta Garments');
  });
});
