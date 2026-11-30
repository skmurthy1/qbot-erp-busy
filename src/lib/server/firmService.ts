// Tenancy write path — creating client firms and issuing users. The CA console
// and the seeder share this file so demo data and real data follow identical
// rules (blueprint ch7: one client firm belongs to exactly one CA firm; the
// 1,000-firm cap is enforced HERE, not in the UI).
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  accountGroups,
  caFirms,
  clientFirms,
  companyPins,
  items,
  ledgers,
  units,
  users,
} from '@/db/schema';
import { LEDGER_GROUPS, LEDGER_GROUP_LABEL, type LedgerGroup, type Role } from '@/lib/domain/types';
import { nowISO } from '@/lib/domain/date';
import { isValidGstin, isValidPan } from '@/lib/domain/validation';
import { generatePassword, hashPassword } from './password';
import { recordAudit } from './audit';

export const FIRM_CAP = 1000;

export class FirmError extends Error {}

export interface CreateClientFirmInput {
  caFirmId: number;
  name: string;
  gstin?: string;
  pan?: string;
  stateCode: string;
  address?: string;
  email?: string;
  phone?: string;
  isUtgst?: boolean;
  booksBeginFrom?: string;
  bankOpening?: number;
}

export interface CreatedClientFirm {
  id: number;
  code: string;
  name: string;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export async function createClientFirmWithMasters(
  input: CreateClientFirmInput,
  actor: { userId: number | null; name: string; role: string },
): Promise<CreatedClientFirm> {
  if (!input.name.trim()) throw new FirmError('Firm name is required');
  if (input.gstin && !isValidGstin(input.gstin)) throw new FirmError('GSTIN is not valid');
  if (input.pan && !isValidPan(input.pan)) throw new FirmError('PAN is not valid');

  const [ca] = await db.select().from(caFirms).where(eq(caFirms.id, input.caFirmId));
  if (!ca) throw new FirmError('CA firm not found');

  const existing = await db
    .select({ id: clientFirms.id })
    .from(clientFirms)
    .where(eq(clientFirms.caFirmId, input.caFirmId));
  if (existing.length >= FIRM_CAP) {
    throw new FirmError(
      `The ${FIRM_CAP}-firm cap for ${ca.name} is reached. Archive an inactive firm or upgrade the plan.`,
    );
  }

  // Unique code: slug, then -2, -3… until free.
  const taken = new Set(
    (await db.select({ code: clientFirms.code }).from(clientFirms)).map((row) => row.code),
  );
  const base = slugify(input.name) || 'firm';
  let code = base;
  for (let n = 2; taken.has(code); n++) code = `${base}-${n}`;

  const inserted = await db
    .insert(clientFirms)
    .values({
      caFirmId: input.caFirmId,
      name: input.name.trim(),
      code,
      gstin: input.gstin?.trim().toUpperCase() || null,
      pan: input.pan?.trim().toUpperCase() || null,
      stateCode: input.stateCode,
      address: input.address || null,
      email: input.email || null,
      phone: input.phone || null,
      registrationType: 'regular',
      isUtgst: input.isUtgst ? 1 : 0,
      booksBeginFrom: input.booksBeginFrom ?? '2026-04-01',
      createdAt: nowISO(),
    })
    .returning({ id: clientFirms.id, code: clientFirms.code, name: clientFirms.name });

  const firm = inserted[0];
  await seedFirmMasters(firm.id, input.bankOpening ?? 0);
  recordAudit({
    clientFirmId: firm.id,
    actorUserId: actor.userId,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'firm.create',
    entityType: 'client_firm',
    entityId: firm.id,
    detail: { name: firm.name, code: firm.code, stateCode: input.stateCode },
  });
  return firm;
}

/** The 13-group standard tree, system ledgers and default units — every new firm. */
export async function seedFirmMasters(clientFirmId: number, bankOpening = 0): Promise<void> {
  const groupId = new Map<LedgerGroup, number>();
  for (const group of LEDGER_GROUPS) {
    const inserted = await db
      .insert(accountGroups)
      .values({ clientFirmId, name: LEDGER_GROUP_LABEL[group], group, isSystem: 1 })
      .returning({ id: accountGroups.id });
    groupId.set(group, inserted[0].id);
  }

  const systemLedger = async (
    name: string,
    group: LedgerGroup,
    opening = 0,
    openingIsCredit = false,
  ) => {
    await db.insert(ledgers).values({
      clientFirmId,
      name,
      groupId: groupId.get(group)!,
      group,
      openingBalance: opening,
      openingIsCredit: openingIsCredit ? 1 : 0,
      isSystem: 1,
      createdAt: nowISO(),
    });
  };

  for (const name of ['Sales', 'Sales Returns']) await systemLedger(name, 'sales');
  for (const name of ['Purchases', 'Purchase Returns']) await systemLedger(name, 'purchase');
  for (const side of ['Output', 'Input']) {
    await systemLedger(`${side} CGST`, 'gst');
    await systemLedger(`${side} SGST`, 'gst');
    await systemLedger(`${side} UTGST`, 'gst');
    await systemLedger(`${side} IGST`, 'gst');
    await systemLedger(`${side} Cess`, 'gst');
  }
  await systemLedger('Round Off', 'liability');
  await systemLedger('Cash', 'cash');
  await systemLedger('HDFC Bank', 'bank', bankOpening, false);
  await systemLedger('Capital A/c', 'capital', bankOpening, true);
  await systemLedger('Rent', 'expense');
  await systemLedger('Salary', 'expense');
  await systemLedger('Furniture & Fixtures', 'asset');
  await systemLedger('Interest Received', 'income');

  for (const [name, uqc] of [['Nos', 'NOS'], ['Kg', 'KGS'], ['Box', 'BOX']] as const) {
    await db.insert(units).values({ clientFirmId, name, uqc });
  }
}

export interface IssueUserInput {
  caFirmId: number;
  email: string;
  name: string;
  role: Role;
  defaultClientFirmId?: number | null;
}

export interface IssuedUser {
  id: number;
  email: string;
  name: string;
  role: Role;
  password: string; // shown exactly once to the issuer
}

export async function issueUser(
  input: IssueUserInput,
  actor: { userId: number | null; name: string; role: string },
): Promise<IssuedUser> {
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new FirmError('Email is not valid');
  if (!input.name.trim()) throw new FirmError('Name is required');

  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (existing) throw new FirmError('A user with this email already exists');

  if (input.defaultClientFirmId) {
    const [firm] = await db
      .select()
      .from(clientFirms)
      .where(eq(clientFirms.id, input.defaultClientFirmId));
    if (!firm || firm.caFirmId !== input.caFirmId) {
      throw new FirmError('Client firm does not belong to this CA firm');
    }
  }

  const password = generatePassword();
  const inserted = await db
    .insert(users)
    .values({
      caFirmId: input.caFirmId,
      email,
      name: input.name.trim(),
      role: input.role,
      passwordHash: hashPassword(password),
      defaultClientFirmId: input.defaultClientFirmId ?? null,
      createdAt: nowISO(),
    })
    .returning({ id: users.id });

  recordAudit({
    clientFirmId: input.defaultClientFirmId ?? null,
    actorUserId: actor.userId,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'user.create',
    entityType: 'user',
    entityId: inserted[0].id,
    detail: { email, role: input.role },
  });

  return {
    id: inserted[0].id,
    email,
    name: input.name.trim(),
    role: input.role,
    password,
  };
}

/** Reset a user's password — the new value is shown once to the actor. */
export async function resetUserPassword(
  userId: number,
  actor: { userId: number | null; name: string; role: string; caFirmId: number },
): Promise<string> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user || user.caFirmId !== actor.caFirmId) throw new FirmError('User not found');
  const password = generatePassword();
  await db
    .update(users)
    .set({ passwordHash: hashPassword(password) })
    .where(eq(users.id, userId));
  recordAudit({
    clientFirmId: user.defaultClientFirmId ?? null,
    actorUserId: actor.userId,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'user.password_reset',
    entityType: 'user',
    entityId: userId,
    detail: { email: user.email },
  });
  return password;
}

/**
 * Switch To (blueprint UI-012) needs the company list on every screen, so it has
 * to be cheap — the rollup behind /ca aggregates vouchers, returns and users per
 * firm, which is the wrong query for a picker. Pinned companies come first because
 * that is the order the CA actually works in, and a firm the CA switched off is not
 * offered at all: opening it redirects, so listing it would be a dead row.
 */
export async function listPracticeCompanies(
  caFirmId: number,
  userId: number,
): Promise<{ code: string; name: string; gstin: string | null; pinned: boolean }[]> {
  const rows = await db
    .select({
      code: clientFirms.code,
      name: clientFirms.name,
      gstin: clientFirms.gstin,
      pinnedId: companyPins.id,
    })
    .from(clientFirms)
    .leftJoin(
      companyPins,
      and(eq(companyPins.clientFirmId, clientFirms.id), eq(companyPins.userId, userId)),
    )
    .where(and(eq(clientFirms.caFirmId, caFirmId), eq(clientFirms.isActive, 1)))
    .orderBy(sql`${companyPins.id} is null`, clientFirms.name);
  return rows.map((row) => ({
    code: row.code,
    name: row.name,
    gstin: row.gstin,
    pinned: row.pinnedId != null,
  }));
}
