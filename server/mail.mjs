// Transactional mail for the Nexora Books cloud app.
//
// One purpose only: deliver the password-reset link. The Gmail account and app
// password live in the server environment (`NEXORA_SMTP_USER`, `NEXORA_SMTP_PASS`)
// and never in this repository.
import nodemailer from 'nodemailer';

const DEFAULT_SENDER = 'skmurthy1@gmail.com';
const SENDER_NAME = 'Nexora Books';

function settings() {
  const user = (process.env.NEXORA_SMTP_USER || DEFAULT_SENDER).trim();
  const pass = (process.env.NEXORA_SMTP_PASS || '').replace(/\s+/g, '');
  return { user, pass };
}

let transport = null;

function connection() {
  if (transport) return transport;
  const { user, pass } = settings();
  if (!pass) return null;
  transport = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user, pass },
  });
  return transport;
}

export function mailReady() {
  return Boolean(settings().pass);
}

function resetBody({ link, account, expiresMinutes }) {
  const text = [
    'Someone asked to reset the password for your Nexora Books account.',
    '',
    `Account: ${account}`,
    `Set a new password (valid for ${expiresMinutes} minutes):`,
    link,
    '',
    'If this was not you, ignore this email — nothing has changed, and the link expires on its own.',
    '',
    'Nexora Books · GST accounting, billing and reports',
  ].join('\n');

  const html = `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f6f5f1;font-family:Georgia,'Times New Roman',serif;color:#1c1b18">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #ddd8cc;border-radius:4px;padding:28px">
    <p style="margin:0 0 4px;font:600 11px/1.4 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.18em;text-transform:uppercase;color:#8a6d3b">Nexora Books</p>
    <h1 style="margin:0 0 12px;font-size:22px;line-height:1.25">Reset your password</h1>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.55">Someone asked to reset the password for <strong>${escapeHtml(account)}</strong>.</p>
    <p style="margin:0 0 22px">
      <a href="${link}" style="display:inline-block;background:#1c1b18;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:3px;font:600 14px/1 ui-sans-serif,system-ui,sans-serif">Set a new password</a>
    </p>
    <p style="margin:0 0 8px;font-size:13px;line-height:1.55;color:#5a564c">This link works once and expires in ${expiresMinutes} minutes.</p>
    <p style="margin:0;font-size:13px;line-height:1.55;color:#5a564c">If this was not you, ignore this email — nothing has changed.</p>
    <p style="margin:20px 0 0;padding-top:14px;border-top:1px solid #eee9dd;font-size:11px;color:#8b8779">Nexora Books · GST accounting, billing and reports</p>
  </div>
</body></html>`;

  return { text, html };
}

function verificationBody({ link, account, expiresMinutes }) {
  const text = [
    'Confirm the email address for your Nexora Books account.',
    '',
    `Account: ${account}`,
    `Confirm this address (valid for ${expiresMinutes} minutes):`,
    link,
    '',
    'If you did not create this account, ignore this email — nothing has changed.',
    '',
    'Nexora Books · GST accounting, billing and reports',
  ].join('\n');

  const html = `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f6f5f1;font-family:Georgia,'Times New Roman',serif;color:#1c1b18">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #ddd8cc;border-radius:4px;padding:28px">
    <p style="margin:0 0 4px;font:600 11px/1.4 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.18em;text-transform:uppercase;color:#8a6d3b">Nexora Books</p>
    <h1 style="margin:0 0 12px;font-size:22px;line-height:1.25">Confirm your email</h1>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.55">Confirm the address for <strong>${escapeHtml(account)}</strong>.</p>
    <p style="margin:0 0 22px">
      <a href="${link}" style="display:inline-block;background:#1c1b18;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:3px;font:600 14px/1 ui-sans-serif,system-ui,sans-serif">Confirm this email</a>
    </p>
    <p style="margin:0 0 8px;font-size:13px;line-height:1.55;color:#5a564c">This link works once and expires in ${expiresMinutes} minutes.</p>
    <p style="margin:0;font-size:13px;line-height:1.55;color:#5a564c">If you did not create this account, ignore this email.</p>
    <p style="margin:20px 0 0;padding-top:14px;border-top:1px solid #eee9dd;font-size:11px;color:#8b8779">Nexora Books · GST accounting, billing and reports</p>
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
  const { user } = settings();
  const { text, html } = resetBody({ link, account, expiresMinutes });
  return smtp.sendMail({
    from: `${SENDER_NAME} <${user}>`,
    to,
    subject: 'Reset your Nexora Books password',
    text,
    html,
  });
}

/** Sends the address-confirmation link. Throws when SMTP is not configured. */
export async function sendEmailVerification({ to, link, account, expiresMinutes = 24 * 60 }) {
  const smtp = connection();
  if (!smtp) throw new Error('smtp_not_configured');
  const { user } = settings();
  const { text, html } = verificationBody({ link, account, expiresMinutes });
  return smtp.sendMail({
    from: `${SENDER_NAME} <${user}>`,
    to,
    subject: 'Confirm your Nexora Books email',
    text,
    html,
  });
}
