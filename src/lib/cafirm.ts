import type { CaFirm, ClientUser, ISODate, ISODateTime, TenantClient } from '@/types/admin';
import { sealCredential, isUsableCredential, verifyCredential } from './credentials';

export const MAX_FIRM_CLIENTS = 1000;

export function normalizeLoginId(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '-')
    .replace(/[^A-Z0-9._-]/g, '')
    .slice(0, 24);
}

export function isValidLoginId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{2,23}$/.test(value.trim());
}

/**
 * J-3 — six characters and nothing else is how a practice ends up with a client on `123456`, so the
 * rule moved into `credentials.ts` with the digest: length, both cases, a digit, and not the login ID
 * or a word somebody would guess. The reasons are returned by `credentialProblems` so the form can
 * say which one it failed rather than "invalid".
 */
export function isValidCredentialPassword(value: string): boolean {
  return isUsableCredential(value);
}

export function firmClients(clients: TenantClient[], firmId: string): TenantClient[] {
  return clients.filter((client) => client.caFirmId === firmId);
}

export function firmCapacity(
  firm: CaFirm,
  clients: TenantClient[],
): { count: number; max: number; remaining: number; atLimit: boolean } {
  const count = firmClients(clients, firm.id).length;
  const max = firm.maxClients || MAX_FIRM_CLIENTS;
  return { count, max, remaining: Math.max(0, max - count), atLimit: count >= max };
}

export function clientUsers(client: TenantClient): ClientUser[] {
  return client.users ?? [];
}

export interface LoginAccount {
  client: TenantClient;
  user?: ClientUser;
}

export function findLoginAccount(
  clients: TenantClient[],
  loginId: string,
): LoginAccount | undefined {
  const needle = loginId.trim().toLowerCase();
  if (!needle) return undefined;
  for (const client of clients) {
    const user = clientUsers(client).find(
      (candidate) => candidate.loginId.toLowerCase() === needle,
    );
    if (user) return { client, user };
    // A self-registered owner chose an email at sign-up, so that is the identity they will
    // try first. Matching it here keeps the portal-ID form honest for local workspaces.
    if (client.email && client.email.trim().toLowerCase() === needle) return { client };
    if (client.credentials.portalId.toLowerCase() === needle) return { client };
  }
  return undefined;
}

/**
 * Which console a signed-in account opens. The address on the firm record is the identity, so a
 * practice signs in with its CloudBills account and never with a second firm password. Ambiguity is
 * refused rather than resolved: two firms sharing an address, or a paused firm, open nothing.
 */
export function consoleFirmForEmail(firms: CaFirm[], email: string): CaFirm | null {
  const needle = email.trim().toLowerCase();
  if (!needle) return null;
  const claims = firms.filter(
    (firm) => firm.active && firm.email.trim().toLowerCase() === needle,
  );
  return claims.length === 1 ? claims[0] : null;
}

/**
 * The workspace an account is handed back when it is restored. The address on a firm record is the
 * practice's identity, so a books session sitting in that document — the seeded demo's, or one saved
 * before the address was written — must not reopen a client day book in place of the console. A visit
 * the console itself started is marked as impersonation and survives, because that is the CA choosing
 * to work inside a client.
 */
export function restoreForAccount<
  T extends { caFirms: CaFirm[]; erpSession: { impersonatedByAdmin?: boolean } | null },
>(doc: T, email: string): { firm: CaFirm | null; doc: T } {
  const firm = consoleFirmForEmail(doc.caFirms, email);
  if (!firm || !doc.erpSession || doc.erpSession.impersonatedByAdmin) return { firm, doc };
  return { firm, doc: { ...doc, erpSession: null } };
}

/**
 * The address on a firm record is how a practice signs in, and two firms sharing one address open
 * nothing — `consoleFirmForEmail` refuses to guess. The console therefore has to refuse the second
 * record while it is being written rather than leave the practice locked out.
 */
export function firmEmailTaken(firms: CaFirm[], email: string, exceptId?: string): boolean {
  const needle = email.trim().toLowerCase();
  if (!needle) return false;
  return firms.some((firm) => firm.id !== exceptId && firm.email.trim().toLowerCase() === needle);
}

export function loginIdTaken(
  caFirms: CaFirm[],
  clients: TenantClient[],
  loginId: string,
  except?: { firmId?: string; clientId?: string; userId?: string },
): boolean {
  const needle = loginId.trim().toLowerCase();
  if (!needle) return false;
  if (
    caFirms.some(
      (firm) => firm.loginId.toLowerCase() === needle && firm.id !== except?.firmId,
    )
  ) {
    return true;
  }
  return clients.some((client) => {
    if (client.credentials.portalId.toLowerCase() === needle) return false;
    return clientUsers(client).some(
      (user) =>
        user.loginId.toLowerCase() === needle &&
        !(client.id === except?.clientId && user.id === except?.userId),
    );
  });
}

export function suggestClientLoginId(
  businessName: string,
  caFirms: CaFirm[],
  clients: TenantClient[],
): string {
  const base =
    normalizeLoginId(businessName)
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 8) || 'CLIENT';
  let sequence = 1;
  let candidate = `${base}-${String(sequence).padStart(2, '0')}`;
  while (loginIdTaken(caFirms, clients, candidate)) {
    sequence += 1;
    candidate = `${base}-${String(sequence).padStart(2, '0')}`;
  }
  return candidate;
}

export function makeCaFirm(
  input: {
    name: string;
    ownerName: string;
    mobile: string;
    email: string;
    loginId: string;
    /** The plaintext is digested here and returned nowhere. */
    password: string;
    mustChangePassword?: boolean;
  },
  today: ISODate,
  id: string,
): CaFirm {
  return {
    id,
    name: input.name.trim(),
    ownerName: input.ownerName.trim(),
    mobile: input.mobile.trim(),
    email: input.email.trim(),
    loginId: normalizeLoginId(input.loginId),
    ...sealCredential(input.password, {
      mustChangePassword: input.mustChangePassword,
      at: `${today}T00:00:00.000Z`,
    }),
    active: true,
    createdAt: today,
    maxClients: MAX_FIRM_CLIENTS,
  };
}

export function makeClientUser(
  input: { name: string; loginId: string; password: string; mustChangePassword?: boolean },
  today: ISODate,
  id: string,
): ClientUser {
  return {
    id,
    name: input.name.trim(),
    loginId: normalizeLoginId(input.loginId),
    ...sealCredential(input.password, { mustChangePassword: input.mustChangePassword }),
    createdAt: today,
  };
}

/** A stored portal credential for a client that has just been created. */
export function makePortalCredential(
  portalId: string,
  dbName: string,
  password: string,
  options?: { mustChangePassword?: boolean },
): TenantClient['credentials'] {
  return {
    portalId,
    dbName,
    ...sealCredential(password, { mustChangePassword: options?.mustChangePassword }),
  };
}

/**
 * J-3 — what the person signing in actually has to satisfy. A record already carries a digest, so
 * this answers "does this typed secret open this account", and it is the only place the comparison
 * happens: the five login screens used to each write `typed === stored` themselves.
 */
export function credentialOpens(
  record: { passwordDigest: string; passwordSetAt?: ISODateTime } | null | undefined,
  typed: string,
): boolean {
  if (!record) return false;
  return verifyCredential(typed, record.passwordDigest);
}

/**
 * The sheet a firm pastes into an e-mail. It carries every login ID the client has and no secret at
 * all, because a digest in a message is useless to the client and a password in a clipboard dump is
 * the thing that gets shared onward. The plaintext is handed over by the issue dialog, once.
 */
export function credentialSheet(firm: CaFirm, client: TenantClient, users: ClientUser[]): string {
  const lines = [
    `${firm.name} · client login`,
    `Client firm: ${client.businessName}`,
    `Portal ID: ${client.credentials.portalId}`,
    '',
  ];
  for (const user of users) {
    lines.push(
      `${user.name || 'User'} · ID ${user.loginId} · password ${
        user.mustChangePassword ? 'issued separately, must be changed at first sign-in' : 'already set by the user'
      }`,
    );
  }
  lines.push('', 'Sign in at #/erp/login with User ID and password.');
  return lines.join('\n');
}
