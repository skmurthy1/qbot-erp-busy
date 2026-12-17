export function normalizeIndianMobile(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) return `91${digits}`;
  if (/^91[6-9]\d{9}$/.test(digits)) return digits;
  if (/^0[6-9]\d{9}$/.test(digits)) return `91${digits.slice(1)}`;
  return null;
}

export function interpolate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => vars[key] ?? match);
}

export function buildWaLink(phone: string, message: string): string {
  const normalized = normalizeIndianMobile(phone);
  if (!normalized) return '';
  return `https://wa.me/${normalized}?text=${encodeURIComponent(message)}`;
}

/**
 * A share link that addresses the party when their mobile is known, and otherwise
 * opens WhatsApp's own contact picker. Never returns an empty string, so a share
 * button is never dead because a master lacks a number.
 */
export function waShareLink(phone: string | null | undefined, message: string): string {
  const addressed = phone ? buildWaLink(phone, message) : '';
  return addressed || `https://wa.me/?text=${encodeURIComponent(message)}`;
}

/** The mobile on a ledger master, matched by the name the voucher carries. */
export function partyPhone(
  accounts: ReadonlyArray<{ name: string; phone?: string }>,
  name: string | null | undefined,
): string | null {
  if (!name) return null;
  return accounts.find((account) => account.name === name)?.phone ?? null;
}

export function buildUpiLink(
  upiId: string,
  payeeName: string,
  amount: number,
  note: string,
): string {
  // Strict percent-encoding, not form encoding: UPI apps read `+` literally in a payee name.
  const part = (value: string) => encodeURIComponent(value);
  return `upi://pay?pa=${part(upiId)}&pn=${part(payeeName)}&am=${amount.toFixed(2)}&cu=INR&tn=${part(note)}`;
}
