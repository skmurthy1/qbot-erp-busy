'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { requireCaUser } from '@/lib/server/session';
import {
  createClientFirmWithMasters,
  issueUser,
  resetUserPassword,
  FirmError,
} from '@/lib/server/firmService';
import { restoreBundle, BackupError } from '@/lib/server/backupService';
import { toggleCompanyPin } from '@/lib/server/rollupService';
import { sendCredentialEmail, type CredentialMail } from '@/lib/server/mailer';
import type { Role } from '@/lib/domain/types';

const ISSUED_COOKIE = 'nexora_issued';

export interface IssuedCredential {
  label: string;
  email: string;
  role: string;
  password: string;
  /** Outcome of the Gmail hand-off; the screen always shows the password too. */
  delivery?: string;
}

/** One-time display of generated passwords: short-lived httpOnly cookie,
 *  cleared by the acknowledge action on /ca/issued. */
export async function showCredentialsOnce(issued: IssuedCredential[]): Promise<never> {
  const store = await cookies();
  store.set(ISSUED_COOKIE, JSON.stringify(issued), {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 120,
  });
  redirect('/ca/issued');
}

export async function acknowledgeIssuedAction(): Promise<void> {
  const store = await cookies();
  store.delete(ISSUED_COOKIE);
  redirect('/ca');
}

/** Server actions here round-trip through redirect(), so the error has to travel
 *  as a query parameter. `__back` carries the screen the form was posted from,
 *  including its own filters, and is pinned to /ca paths so a crafted form cannot
 *  bounce the user (or the message) off the practice. */
function caReturn(target: unknown, fallback = '/ca'): string {
  return typeof target === 'string' && target.startsWith('/ca') && !target.startsWith('//') ? target : fallback;
}

function withParam(target: string, key: string, value: string): string {
  const separator = target.includes('?') ? '&' : '?';
  return `${target}${separator}${key}=${encodeURIComponent(value)}`;
}

function fail(formData: FormData, error: string): never {
  redirect(withParam(caReturn(formData.get('__back')), 'error', error));
}

export async function createFirmAction(formData: FormData): Promise<void> {
  const user = await requireCaUser();
  // The one-time credential screen lives OUTSIDE the try: showCredentialsOnce
  // redirects, and redirect() throws NEXT_REDIRECT. Caught here, that throw turns
  // a successful create into "Could not create the firm" (and a duplicate firm on
  // retry). Same rule for the two actions below.
  let issued: IssuedCredential[];
  let mail: CredentialMail | null = null;
  try {
    const firm = await createClientFirmWithMasters(
      {
        caFirmId: user.caFirmId,
        name: String(formData.get('name') ?? ''),
        gstin: String(formData.get('gstin') ?? '').trim() || undefined,
        pan: String(formData.get('pan') ?? '').trim() || undefined,
        stateCode: String(formData.get('stateCode') ?? '27'),
        address: String(formData.get('address') ?? ''),
        email: String(formData.get('email') ?? ''),
        phone: String(formData.get('phone') ?? ''),
        bankOpening: Number(formData.get('bankOpening') ?? 0) || 0,
      },
      { userId: user.userId, name: user.name, role: user.role },
    );

    const ownerEmail = String(formData.get('ownerEmail') ?? '').trim();
    const ownerName = String(formData.get('ownerName') ?? firm.name);
    issued = [];
    if (ownerEmail) {
      const owner = await issueUser(
        {
          caFirmId: user.caFirmId,
          email: ownerEmail,
          name: ownerName,
          role: 'firm_owner',
          defaultClientFirmId: firm.id,
        },
        { userId: user.userId, name: user.name, role: user.role },
      );
      issued.push({ label: `${firm.name} — owner`, email: owner.email, role: owner.role, password: owner.password });
      mail = { to: owner.email, name: ownerName, password: owner.password, headline: `Your firm owner login for ${firm.name}` };
    }
    if (issued.length === 0) {
      issued = [{ label: `${firm.name} created`, email: '—', role: '—', password: '(no user issued)' }];
    }
  } catch (error) {
    if (!(error instanceof FirmError)) console.error('[ca] create firm failed', error);
    fail(formData, error instanceof FirmError ? error.message : 'Could not create the firm');
  }
  // Sending happens after the write is committed and outside the try: a slow or
  // refused mail must not turn a created firm into an error screen.
  if (mail) issued[0].delivery = (await sendCredentialEmail(mail)).detail;
  await showCredentialsOnce(issued);
}

export async function issueUserAction(formData: FormData): Promise<void> {
  const user = await requireCaUser();
  let credential: IssuedCredential;
  let mail: CredentialMail | null = null;
  try {
    const issued = await issueUser(
      {
        caFirmId: user.caFirmId,
        email: String(formData.get('email') ?? ''),
        name: String(formData.get('name') ?? ''),
        role: String(formData.get('role') ?? 'firm_owner') as Role,
        defaultClientFirmId: Number(formData.get('defaultClientFirmId')) || null,
      },
      { userId: user.userId, name: user.name, role: user.role },
    );
    credential = { label: 'New user', email: issued.email, role: issued.role, password: issued.password };
    mail = { to: issued.email, name: issued.name, password: issued.password, headline: 'Your Nexora Books login' };
  } catch (error) {
    if (!(error instanceof FirmError)) console.error('[ca] issue user failed', error);
    fail(formData, error instanceof FirmError ? error.message : 'Could not issue the user');
  }
  credential.delivery = (await sendCredentialEmail(mail)).detail;
  await showCredentialsOnce([credential]);
}

export async function resetPasswordAction(formData: FormData): Promise<void> {
  const user = await requireCaUser();
  const email = String(formData.get('email') ?? '');
  let password: string;
  try {
    password = await resetUserPassword(Number(formData.get('userId')), {
      userId: user.userId,
      name: user.name,
      role: user.role,
      caFirmId: user.caFirmId,
    });
  } catch (error) {
    if (!(error instanceof FirmError)) console.error('[ca] password reset failed', error);
    fail(formData, error instanceof FirmError ? error.message : 'Could not reset the password');
  }
  const delivery = (
    await sendCredentialEmail({
      to: email,
      name: String(formData.get('name') ?? ''),
      password,
      headline: 'Your Nexora Books password has been reset',
    })
  ).detail;
  await showCredentialsOnce([
    { label: 'Password reset — new password', email, role: '', password, delivery },
  ]);
}

/** F-10 column 1 — the star. Pinning is the CA's own view state, so it needs no
 *  firm permission token and returns to the same filtered grid it was clicked from. */
export async function togglePinAction(formData: FormData): Promise<void> {
  const user = await requireCaUser();
  const back = caReturn(formData.get('__back'), '/ca');
  const firmId = Number(formData.get('firmId')) || 0;
  if (!firmId) redirect(withParam(back, 'error', 'No firm selected'));
  try {
    await toggleCompanyPin(user.userId, user.caFirmId, firmId);
  } catch (error) {
    redirect(
      withParam(back, 'error', error instanceof Error ? error.message : 'Could not update your shortlist'),
    );
  }
  redirect(back);
}

export async function restoreBackupAction(formData: FormData): Promise<void> {
  const user = await requireCaUser();
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) {
    redirect('/ca/restore?error=' + encodeURIComponent('Choose a backup bundle (.json) to restore'));
  }
  let summary: string;
  try {
    const raw = await file.text();
    const result = await restoreBundle(user.caFirmId, raw, {
      userId: user.userId,
      name: user.name,
      role: user.role,
    });
    summary =
      `Restored "${result.name}" (${result.code}) — ` +
      `${result.counts.ledgers} ledgers, ${result.counts.vouchers} vouchers, ` +
      `${result.counts.postings} postings, balanced ✓`;
  } catch (error) {
    redirect('/ca/restore?error=' + encodeURIComponent(error instanceof BackupError ? error.message : 'Restore failed'));
  }
  redirect('/ca/restore?ok=' + encodeURIComponent(summary));
}
