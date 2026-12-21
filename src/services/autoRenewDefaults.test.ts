import { describe, expect, it } from 'vitest';
import { createTenantClient, type SignupInput } from '@/services/adminService';
import { createSeedState } from '@/services/seed';
import { hydrate } from '@/services/storage';

const TODAY = '2026-12-21';

function signupInput(): SignupInput {
  const plans = createSeedState(TODAY).plans;
  return {
    businessName: 'Acme Traders',
    ownerName: 'Asha Rao',
    mobile: '9800000000',
    email: 'asha@acme.in',
    gstin: '',
    stateCode: '29',
    plan: plans[0],
    billingCycle: 'monthly',
    trialDays: 7,
    existingClientCount: 0,
    today: TODAY,
    portalPassword: 'Portal!Pass1',
  };
}

describe('auto-renew defaults', () => {
  it('creates new tenant clients with auto-renew off', () => {
    const client = createTenantClient(signupInput());
    expect(client.autoRenew).toBe(false);
  });

  it('hydrates legacy payloads without an autoRenew field to off', () => {
    const parsed = JSON.parse(JSON.stringify(createSeedState(TODAY)));
    for (const client of parsed.clients) delete client.autoRenew;
    const result = hydrate(parsed);
    expect(result).not.toBeNull();
    for (const client of result!.clients) expect(client.autoRenew).toBe(false);
  });
});
