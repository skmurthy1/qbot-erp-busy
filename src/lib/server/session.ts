// Cookie sessions (blueprint ch5): one credential per named user, scrypt
// hashes, httpOnly cookie, 30-day sliding expiry. CA-side users may enter any
// client workspace of their CA firm (impersonation, ch8) — client-side users
// can only ever see their own firm.
import { randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { and, eq, gt } from 'drizzle-orm';
import { db } from '@/db';
import { clientFirms, sessions, users } from '@/db/schema';
import { canWrite, type Role } from '@/lib/domain/types';
import { nowISO } from '@/lib/domain/date';
import { verifyPassword } from './password';
import { recordAudit } from './audit';

const COOKIE_NAME = 'nexora_session';
const SESSION_DAYS = 30;

export interface SessionUser {
  sessionId: string;
  userId: number;
  email: string;
  name: string;
  role: Role;
  caFirmId: number;
  defaultClientFirmId: number | null;
  /** Set while a CA-side user works inside a client workspace. */
  activeClientFirmId: number | null;
}

export async function getSession(): Promise<SessionUser | null> {
  const store = await cookies();
  const token = store.get(COOKIE_NAME)?.value;
  if (!token) return null;

  const [row] = await db
    .select({
      sessionId: sessions.id,
      expiresAt: sessions.expiresAt,
      activeClientFirmId: sessions.activeClientFirmId,
      userId: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      caFirmId: users.caFirmId,
      defaultClientFirmId: users.defaultClientFirmId,
      isActive: users.isActive,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, token), gt(sessions.expiresAt, nowISO())));

  if (!row || !row.isActive) return null;
  return {
    sessionId: row.sessionId,
    userId: row.userId,
    email: row.email,
    name: row.name,
    role: row.role as Role,
    caFirmId: row.caFirmId,
    defaultClientFirmId: row.defaultClientFirmId,
    activeClientFirmId: row.activeClientFirmId,
  };
}

export async function requireUser(): Promise<SessionUser> {
  const session = await getSession();
  if (!session) redirect('/login');
  return session;
}

/** CA console access — ca_admin and ca_staff only. */
export async function requireCaUser(): Promise<SessionUser> {
  const session = await requireUser();
  if (session.role !== 'ca_admin' && session.role !== 'ca_staff') {
    redirect('/');
  }
  return session;
}

export async function requireWrite(): Promise<SessionUser> {
  const session = await requireUser();
  if (!canWrite(session.role)) {
    throw new Error('Your role is read-only (viewer). Ask your CA for an accountant role.');
  }
  return session;
}

export interface FirmAccess {
  user: SessionUser;
  firm: { id: number; name: string; code: string; stateCode: string; isUtgst: boolean; gstin: string | null };
  /** True when a CA-side user is working inside a client workspace. */
  impersonating: boolean;
}

export async function requireFirmAccess(code: string): Promise<FirmAccess> {
  const session = await requireUser();
  const [firm] = await db
    .select({
      id: clientFirms.id,
      name: clientFirms.name,
      code: clientFirms.code,
      stateCode: clientFirms.stateCode,
      isUtgst: clientFirms.isUtgst,
      gstin: clientFirms.gstin,
      caFirmId: clientFirms.caFirmId,
      isActive: clientFirms.isActive,
    })
    .from(clientFirms)
    .where(eq(clientFirms.code, code));
  if (!firm || !firm.isActive) redirect('/');

  const caSide = session.role === 'ca_admin' || session.role === 'ca_staff';
  if (!caSide && firm.caFirmId !== session.caFirmId) redirect('/');
  if (!caSide && session.defaultClientFirmId !== firm.id) redirect('/');
  if (caSide && firm.caFirmId !== session.caFirmId) redirect('/');

  return {
    user: session,
    firm: {
      id: firm.id,
      name: firm.name,
      code: firm.code,
      stateCode: firm.stateCode,
      isUtgst: firm.isUtgst === 1,
      gstin: firm.gstin,
    },
    impersonating: caSide,
  };
}

export interface LoginResult {
  ok: boolean;
  error?: string;
}

export async function login(email: string, password: string): Promise<LoginResult> {
  const normalized = email.trim().toLowerCase();
  const [user] = await db.select().from(users).where(eq(users.email, normalized));
  if (!user || !user.isActive || !verifyPassword(password, user.passwordHash)) {
    return { ok: false, error: 'Email or password is incorrect' };
  }

  const token = randomUUID();
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await db.insert(sessions).values({
    id: token,
    userId: user.id,
    createdAt: nowISO(),
    expiresAt: expires.toISOString(),
  });
  await db.update(users).set({ lastLoginAt: nowISO() }).where(eq(users.id, user.id));

  const store = await cookies();
  store.set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires,
  });

  recordAudit({
    clientFirmId: user.defaultClientFirmId ?? null,
    actorUserId: user.id,
    actorName: user.name,
    actorRole: user.role,
    action: 'auth.login',
    entityType: 'session',
    entityId: token,
  });
  return { ok: true };
}

export async function logout(): Promise<void> {
  const store = await cookies();
  const token = store.get(COOKIE_NAME)?.value;
  if (token) {
    await db.delete(sessions).where(eq(sessions.id, token));
    store.delete(COOKIE_NAME);
  }
}

export async function enterClientWorkspace(sessionId: string, clientFirmId: number): Promise<void> {
  await db
    .update(sessions)
    .set({ activeClientFirmId: clientFirmId })
    .where(eq(sessions.id, sessionId));
}

export async function leaveClientWorkspace(sessionId: string): Promise<void> {
  await db.update(sessions).set({ activeClientFirmId: null }).where(eq(sessions.id, sessionId));
}
