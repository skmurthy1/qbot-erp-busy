// Transactional mail for the CloudBills cloud app.
//
// The account and password live in the server environment (`NEXORA_SMTP_HOST`,
// `NEXORA_SMTP_PORT`, `NEXORA_SMTP_USER`, `NEXORA_SMTP_PASS`) and never in this
// repository; with no host configured the old Gmail relay still stands.
import nodemailer from 'nodemailer';
import { PUBLIC_ORIGIN } from './cloud/http.mjs';

const DEFAULT_SENDER = 'skmurthy1@gmail.com';
const DEFAULT_HOST = 'smtp.gmail.com';
/** 465 is the only port served over implicit TLS, so it is also the TLS switch. */
const DEFAULT_PORT = 465;
const SENDER_NAME = 'CloudBills';
/** The hosted lockup is 2126x528, so a 44px tall render is 177px wide. */
const BRAND_LOGO = `${PUBLIC_ORIGIN}/brand/cloudbills-logo.png`;
const LOGO_IMG = `<img src="${BRAND_LOGO}" width="177" height="44" alt="CloudBills" style="display:block;width:177px;height:44px" />`;

export function smtpConfig() {
  const host = (process.env.NEXORA_SMTP_HOST || DEFAULT_HOST).trim();
  const port = Number(process.env.NEXORA_SMTP_PORT) || DEFAULT_PORT;
  return {
    host,
    port,
    secure: port === DEFAULT_PORT,
    user: (process.env.NEXORA_SMTP_USER || DEFAULT_SENDER).trim(),
    // A relay reached by IP or by the docker gateway needs the name its certificate
    // actually carries; empty means "verify the host you connected to".
    servername: (process.env.NEXORA_SMTP_SERVERNAME || '').trim() || null,
  };
}

function password() {
  return (process.env.NEXORA_SMTP_PASS || '').replace(/\s+/g, '');
}

let transport = null;

function connection() {
  if (transport) return transport;
  const pass = password();
  if (!pass) return null;
  const { host, port, secure, user, servername } = smtpConfig();
  transport = nodemailer.createTransport({
    host,
    port,
    secure,
    ...(servername ? { tls: { servername } } : {}),
    auth: { user, pass },
  });
  return transport;
}

export function mailReady() {
  return Boolean(password());
}

export function resetBody({ link, account, expiresMinutes }) {
  const text = [
    'Someone asked to reset the password for your CloudBills account.',
    '',
    `Account: ${account}`,
    `Set a new password (valid for ${expiresMinutes} minutes):`,
    link,
    '',
    'If this was not you, ignore this email — nothing has changed, and the link expires on its own.',
    '',
    'CloudBills · GST accounting, billing and reports',
  ].join('\n');

  const html = `<!doctype html>
<html><body style="margin:0;padding:24px;background:#eef4fa;font-family:Georgia,'Times New Roman',serif;color:#11192c">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #d8e4ef;border-radius:4px;padding:28px">
    ${LOGO_IMG}
    <h1 style="margin:0 0 12px;font-size:22px;line-height:1.25">Reset your password</h1>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.55">Someone asked to reset the password for <strong>${escapeHtml(account)}</strong>.</p>
    <p style="margin:0 0 22px">
      <a href="${link}" style="display:inline-block;background:#0682c5;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:3px;font:600 14px/1 ui-sans-serif,system-ui,sans-serif">Set a new password</a>
    </p>
    <p style="margin:0 0 8px;font-size:13px;line-height:1.55;color:#5b6b80">This link works once and expires in ${expiresMinutes} minutes.</p>
    <p style="margin:0;font-size:13px;line-height:1.55;color:#5b6b80">If this was not you, ignore this email — nothing has changed.</p>
    <p style="margin:20px 0 0;padding-top:14px;border-top:1px solid #e3edf6;font-size:11px;color:#7b8ca1">CloudBills · GST accounting, billing and reports</p>
  </div>
</body></html>`;

  return { text, html };
}

export function verificationBody({ link, account, expiresMinutes }) {
  const text = [
    'Confirm the email address for your CloudBills account.',
    '',
    `Account: ${account}`,
    `Confirm this address (valid for ${expiresMinutes} minutes):`,
    link,
    '',
    'If you did not create this account, ignore this email — nothing has changed.',
    '',
    'CloudBills · GST accounting, billing and reports',
  ].join('\n');

  const html = `<!doctype html>
<html><body style="margin:0;padding:24px;background:#eef4fa;font-family:Georgia,'Times New Roman',serif;color:#11192c">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #d8e4ef;border-radius:4px;padding:28px">
    ${LOGO_IMG}
    <h1 style="margin:0 0 12px;font-size:22px;line-height:1.25">Confirm your email</h1>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.55">Confirm the address for <strong>${escapeHtml(account)}</strong>.</p>
    <p style="margin:0 0 22px">
      <a href="${link}" style="display:inline-block;background:#0682c5;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:3px;font:600 14px/1 ui-sans-serif,system-ui,sans-serif">Confirm this email</a>
    </p>
    <p style="margin:0 0 8px;font-size:13px;line-height:1.55;color:#5b6b80">This link works once and expires in ${expiresMinutes} minutes.</p>
    <p style="margin:0;font-size:13px;line-height:1.55;color:#5b6b80">If you did not create this account, ignore this email.</p>
    <p style="margin:20px 0 0;padding-top:14px;border-top:1px solid #e3edf6;font-size:11px;color:#7b8ca1">CloudBills · GST accounting, billing and reports</p>
  </div>
</body></html>`;

  return { text, html };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

/**
 * Sends the reset link. Throws on transport failure so the caller can decide what to
 * log; the HTTP handler still answers the same way, so a bad address never tells an
 * attacker whether the account exists.
 */
export async function sendPasswordReset({ to, link, account, expiresMinutes = 60 }) {
  const smtp = connection();
  if (!smtp) throw new Error('smtp_not_configured');
  const { user } = smtpConfig();
  const { text, html } = resetBody({ link, account, expiresMinutes });
  return smtp.sendMail({
    from: `${SENDER_NAME} <${user}>`,
    to,
    subject: 'Reset your CloudBills password',
    text,
    html,
  });
}

/** Sends the address-confirmation link. Throws when SMTP is not configured. */
export async function sendEmailVerification({ to, link, account, expiresMinutes = 24 * 60 }) {
  const smtp = connection();
  if (!smtp) throw new Error('smtp_not_configured');
  const { user } = smtpConfig();
  const { text, html } = verificationBody({ link, account, expiresMinutes });
  return smtp.sendMail({
    from: `${SENDER_NAME} <${user}>`,
    to,
    subject: 'Confirm your CloudBills email',
    text,
    html,
  });
}
