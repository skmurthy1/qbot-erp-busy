// One-time credential mail for the CA console.
//
// The practice already owns the mailbox, so mail goes out over Gmail SMTP with
// an app password. The password exists only in the server's env (APP_ROOT/
// env.secrets, chmod 600 — see deploy/RUNBOOK.md), never in git or the DB.
// With no password configured the app stays silent and the /ca/issued screen
// keeps working as before, so a missing secret can never block issuing a login.
import nodemailer from 'nodemailer';

export const DEFAULT_SENDER = 'skmurthy1@gmail.com';
const DEFAULT_SITE = 'https://nexorasoftwares.online';

export interface CredentialMail {
  to: string;
  name?: string;
  password: string;
  /** One line describing what arrived, e.g. "Your firm owner login for Acme Traders". */
  headline: string;
}

export interface MailResult {
  sent: boolean;
  /** Shown on the /ca/issued screen next to the credential. */
  detail: string;
}

export function smtpSettings(source: Record<string, string | undefined> = process.env) {
  const user = (source.NEXORA_SMTP_USER ?? DEFAULT_SENDER).trim();
  // Google shows the 16 characters in four groups; SMTP wants them unspaced.
  const pass = (source.NEXORA_SMTP_PASS ?? '').replace(/\s+/g, '');
  return { user, pass, configured: Boolean(user && pass) };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function credentialEmail(mail: CredentialMail, site = process.env.NEXORA_PUBLIC_URL || DEFAULT_SITE) {
  const name = (mail.name ?? '').trim();
  const greeting = name ? `Hello ${name},` : 'Hello,';
  const subject = `${mail.headline} — Nexora Books`;
  const text = [
    greeting,
    '',
    `${mail.headline}.`,
    '',
    `Sign-in page: ${site}/login`,
    `Email:        ${mail.to}`,
    `Password:     ${mail.password}`,
    '',
    'This password is shown once and stored only as a hash. Sign in and change it',
    'after your first login.',
    '',
    'If you did not expect this message, tell your CA firm and ignore it.',
  ].join('\n');
  const html = [
    `<p>${escapeHtml(greeting)}</p>`,
    `<p>${escapeHtml(mail.headline)}.</p>`,
    '<table cellpadding="4" style="font:14px/1.5 monospace;border-collapse:collapse">',
    `<tr><td>Sign-in page</td><td><a href="${escapeHtml(site)}/login">${escapeHtml(site)}/login</a></td></tr>`,
    `<tr><td>Email</td><td>${escapeHtml(mail.to)}</td></tr>`,
    `<tr><td>Password</td><td><strong>${escapeHtml(mail.password)}</strong></td></tr>`,
    '</table>',
    '<p>This password is shown once and stored only as a hash. Sign in and change it after your first login.</p>',
    '<p>If you did not expect this message, tell your CA firm and ignore it.</p>',
  ].join('');
  return { subject, text, html };
}

let transporter: nodemailer.Transporter | null = null;

function transport(user: string, pass: string) {
  transporter ??= nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user, pass },
  });
  return transporter;
}

/** Send one credential mail. Never throws: the caller reports the outcome on screen. */
export async function sendCredentialEmail(mail: CredentialMail): Promise<MailResult> {
  const to = mail.to.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return { sent: false, detail: 'no email address on file — share it yourself' };

  const { user, pass, configured } = smtpSettings();
  if (!configured) return { sent: false, detail: 'email is not configured on the server — share it yourself' };

  try {
    const { subject, text, html } = credentialEmail({ ...mail, to });
    await transport(user, pass).sendMail({
      from: `"Nexora Books" <${user}>`,
      to,
      subject,
      text,
      html,
    });
    return { sent: true, detail: `emailed to ${to}` };
  } catch (error) {
    // The address and the reason only; never the password.
    console.error('[mail] credential send failed', error instanceof Error ? error.message : error);
    return { sent: false, detail: 'the mail server refused it — share it yourself' };
  }
}