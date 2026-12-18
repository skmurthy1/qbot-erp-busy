import { describe, expect, it } from 'vitest';
import {
  CREDENTIAL_PREFIX,
  credentialProblems,
  digestCredential,
  looksLikeDigest,
  newCredentialSecret,
  sealCredential,
  seededCredential,
  verifyCredential,
} from './credentials';
import type { CaFirm, ClientUser, TenantClient } from '@/types/admin';
import {
  credentialOpens,
  credentialSheet,
  firmClaimsEmail,
  findLoginAccount,
  firmCapacity,
  firmClients,
  isValidCredentialPassword,
  isValidLoginId,
  loginIdTaken,
  makeCaFirm,
  makeClientUser,
  MAX_FIRM_CLIENTS,
  normalizeLoginId,
  ownedConsoleFirm,
  suggestClientLoginId,
} from '@/lib/cafirm';

const TODAY = '2026-11-17';

function firm(overrides: Partial<CaFirm> = {}): CaFirm {
  return {
    id: 'cf-test',
    name: 'Test & Co.',
    ownerName: 'CA Test',
    mobile: '9876543210',
    email: 'test@ca.in',
    loginId: 'TEST-CA',
    ...sealCredential('Test@26'),
    active: true,
    createdAt: TODAY,
    maxClients: MAX_FIRM_CLIENTS,
    ...overrides,
  };
}

function client(
  id: string,
  overrides: Partial<TenantClient> = {},
  users: ClientUser[] = [],
): TenantClient {
  return {
    id,
    businessName: `Client ${id}`,
    ownerName: 'Owner',
    mobile: '9000000000',
    email: '',
    gstin: '',
    stateCode: '27',
    planTier: 'starter',
    billingCycle: 'monthly',
    trialStartedAt: TODAY,
    trialEndsAt: TODAY,
    nextDueDate: null,
    lastPaidAt: null,
    amountDue: 499,
    paymentPending: false,
    autoRenew: true,
    isActive: true,
    createdAt: TODAY,
    credentials: {
      portalId: `NX-${id.toUpperCase()}`,
      ...sealCredential('Portal@26'),
      dbName: `nx_${id}`,
    },
    users,
    ...overrides,
  };
}

const user = (id: string, loginId: string): ClientUser => ({
  id,
  name: 'Client User',
  loginId,
  ...sealCredential('User@26'),
  createdAt: TODAY,
});

describe('CA firm helpers', () => {
  it('normalises and validates login IDs', () => {
    expect(normalizeLoginId('  vidya ca ')).toBe('VIDYA-CA');
    expect(isValidLoginId('VIDYA-CA')).toBe(true);
    expect(isValidLoginId('ab')).toBe(false);
    expect(isValidCredentialPassword('short')).toBe(false);
    // J-3 — six characters used to be the whole policy, which is how a practice ends up with a
    // client on `123456`. The rule is now length, mixed case, a digit, and not a guessable word.
    expect(isValidCredentialPassword('longer1')).toBe(false);
    expect(isValidCredentialPassword('Longer1!')).toBe(true);
    expect(isValidCredentialPassword('Password123')).toBe(false);
    expect(credentialProblems('abcdefg', 'ABCDEF')).toEqual([
      'At least 8 characters.',
      'Upper and lower case.',
      'At least one digit.',
    ]);
  });

  it('seals a credential so only the matching secret opens it', () => {
    const record = sealCredential('Sunrise@26', { mustChangePassword: true });
    expect(record.passwordDigest).not.toContain('Sunrise@26');
    expect(looksLikeDigest(record.passwordDigest)).toBe(true);
    expect(record.mustChangePassword).toBe(true);
    expect(credentialOpens(record, 'Sunrise@26')).toBe(true);
    expect(credentialOpens(record, 'sunrise@26')).toBe(false);
    expect(credentialOpens(record, '')).toBe(false);
    expect(credentialOpens(null, 'Sunrise@26')).toBe(false);
    // A digest is not a password: pasting the stored value back into the field must not work.
    expect(credentialOpens(record, record.passwordDigest)).toBe(false);
  });

  it('digests the same salt and secret to the same value and a different salt to another', () => {
    const a = digestCredential('Vidya@26', 'cafe0001');
    expect(digestCredential('Vidya@26', 'cafe0001')).toBe(a);
    expect(digestCredential('Vidya@26', 'cafe0002')).not.toBe(a);
    expect(verifyCredential('Vidya@26', a)).toBe(true);
  });

  it('never repeats a generated secret and always issues one the policy accepts', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const secret = newCredentialSecret();
      expect(secret.length).toBe(16);
      expect(isValidCredentialPassword(secret)).toBe(true);
      seen.add(secret);
    }
    expect(seen.size).toBe(200);
  });

  it('reports a malformed digest as a closed door instead of throwing', () => {
    expect(verifyCredential('anything', '')).toBe(false);
    expect(verifyCredential('anything', 'nx1$2048$ab$00')).toBe(false);
    expect(verifyCredential('anything', 'plaintext-looking')).toBe(false);
  });

  it('counts client firms and enforces the per-firm cap', () => {
    const ca = firm({ maxClients: 2 });
    const clients = [
      client('a', { caFirmId: ca.id }),
      client('b', { caFirmId: ca.id }),
      client('c'),
    ];
    expect(firmClients(clients, ca.id)).toHaveLength(2);
    expect(firmCapacity(ca, clients)).toEqual({
      count: 2,
      max: 2,
      remaining: 0,
      atLimit: true,
    });
  });

  it('finds client accounts by user ID or portal ID', () => {
    const clients = [
      client('a', { caFirmId: 'cf-test' }, [user('u1', 'KIRAN-TX')]),
      client('b', { email: 'owner@business.in' }),
    ];
    const byUser = findLoginAccount(clients, 'kiran-tx');
    expect(byUser?.client.id).toBe('a');
    expect(byUser?.user?.loginId).toBe('KIRAN-TX');

    const byPortal = findLoginAccount(clients, 'nx-b');
    expect(byPortal?.client.id).toBe('b');
    expect(byPortal?.user).toBeUndefined();

    // A self-registered owner typed this address at sign-up, so it opens the same company.
    const byEmail = findLoginAccount(clients, 'OWNER@BUSINESS.IN');
    expect(byEmail?.client.id).toBe('b');

    expect(findLoginAccount(clients, 'missing')).toBeUndefined();
  });

  it('detects duplicate login IDs across firms, clients and users', () => {
    const firms = [firm()];
    const clients = [client('a', {}, [user('u1', 'KIRAN-TX')])];
    expect(loginIdTaken(firms, clients, 'test-ca')).toBe(true);
    expect(loginIdTaken(firms, clients, 'kiran-tx')).toBe(true);
    expect(loginIdTaken(firms, clients, 'new-id')).toBe(false);
    expect(loginIdTaken(firms, clients, 'kiran-tx', { clientId: 'a', userId: 'u1' })).toBe(
      false,
    );
  });

  it('suggests a free client login ID from the business name', () => {
    const firms = [firm()];
    const clients = [client('a', {}, [user('u1', 'KIRANTEX-01')])];
    expect(suggestClientLoginId('Kiran Textiles', firms, clients)).toBe('KIRANTEX-02');
    expect(suggestClientLoginId('', firms, clients)).toBe('CLIENT-01');
  });

  it('builds firm and user records and a shareable credential sheet', () => {
    const ca = makeCaFirm(
      {
        name: ' Vidya & Associates ',
        ownerName: 'CA Vidya',
        mobile: '9886775544',
        email: '',
        loginId: ' vidya ca ',
        password: 'Vidya@26',
      },
      TODAY,
      'cf-1',
    );
    expect(ca.id).toBe('cf-1');
    expect(ca.loginId).toBe('VIDYA-CA');
    expect(ca.maxClients).toBe(MAX_FIRM_CLIENTS);

    const login = makeClientUser(
      { name: 'Kiran', loginId: 'kiran tx', password: 'Kiran@26' },
      TODAY,
      'usr-1',
    );
    expect(login.loginId).toBe('KIRAN-TX');

    const sheet = credentialSheet(ca, client('a'), [login]);
    // J-3 — the sheet is the thing that gets pasted into an e-mail, so it carries every login ID and
    // no secret. The password a user was issued lives only in the issue dialog.
    expect(sheet).toContain('KIRAN-TX');
    expect(sheet).toContain('NX-A');
    expect(sheet).toContain('Vidya & Associates');
    expect(sheet).not.toContain('Kiran@26');
    expect(sheet).not.toContain('Vidya@26');
    expect(sheet).not.toContain('Portal@26');
    expect(sheet).not.toContain(CREDENTIAL_PREFIX);
    expect(sheet).toContain('password');
  });
});

describe('ownedConsoleFirm', () => {
  const claim = 'cafirm@cloudbills.in';

  it('opens the firm that claims the signed-in account', () => {
    const mine = firm({ id: 'cf-mine', ownerEmail: claim });
    expect(ownedConsoleFirm([firm({ id: 'cf-other' }), mine], claim)).toBe(mine);
  });

  it('ignores case and stray spaces on either side of the claim', () => {
    const mine = firm({ ownerEmail: ' CAFIRM@cloudbooks.in ' });
    expect(ownedConsoleFirm([mine], 'cafirm@cloudbooks.in')).toBe(mine);
    expect(ownedConsoleFirm([mine], 'Cafirm@CloudBooks.IN')).toBe(mine);
  });

  it('returns null when no firm claims the account', () => {
    expect(ownedConsoleFirm([firm(), firm({ id: 'cf-2' })], claim)).toBeNull();
  });

  it('returns null for a paused firm', () => {
    expect(ownedConsoleFirm([firm({ ownerEmail: claim, active: false })], claim)).toBeNull();
  });

  it('returns null while the firm still has to replace its issued password', () => {
    expect(ownedConsoleFirm([firm({ ownerEmail: claim, mustChangePassword: true })], claim)).toBeNull();
  });

  it('refuses a seeded firm, by default and with demo mode off', () => {
    const seeded = firm({
      ...seededCredential('Test@26', 'TEST-CA'),
      ownerEmail: claim,
    });
    expect(ownedConsoleFirm([seeded], claim)).toBeNull();
    expect(ownedConsoleFirm([seeded], claim, { demoMode: false })).toBeNull();
  });

  it('accepts a seeded firm in demo mode, which is where the sample consoles live', () => {
    const seeded = firm({
      ...seededCredential('Test@26', 'TEST-CA'),
      ownerEmail: claim,
    });
    expect(ownedConsoleFirm([seeded], claim, { demoMode: true })).toBe(seeded);
  });

  it('returns null when two firms claim the same account', () => {
    expect(
      ownedConsoleFirm(
        [firm({ id: 'cf-a', ownerEmail: claim }), firm({ id: 'cf-b', ownerEmail: claim })],
        claim,
      ),
    ).toBeNull();
  });

  it('returns null for a blank account', () => {
    expect(ownedConsoleFirm([firm({ ownerEmail: claim })], '   ')).toBeNull();
  });
});

describe('firmClaimsEmail', () => {
  const claim = 'cafirm@cloudbills.in';

  it('says a claim exists even when that firm cannot open', () => {
    expect(firmClaimsEmail([firm({ ownerEmail: claim, active: false })], claim)).toBe(true);
    expect(
      firmClaimsEmail([firm({ ownerEmail: claim, mustChangePassword: true })], claim),
    ).toBe(true);
  });

  it('is false when the email belongs to no firm', () => {
    expect(firmClaimsEmail([firm(), firm({ id: 'cf-2' })], claim)).toBe(false);
    expect(firmClaimsEmail([], claim)).toBe(false);
    expect(firmClaimsEmail([firm({ ownerEmail: claim })], '   ')).toBe(false);
  });
});
