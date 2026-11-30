/**
 * P-218 — handing a voucher to the other party.
 *
 * There is no mailbox in this build: the app is a browser application and the server that
 * hosts it only serves files, so a document leaves through the operator's own mail client or
 * their WhatsApp. Both buttons share one message, built here, so the two channels cannot say
 * different things about the same bill.
 */

export interface DocumentSummary {
  /** The company the document is issued by. */
  from: string;
  /** The voucher type's own label, e.g. "Sales invoice". */
  label: string;
  number: string;
  date: string;
  /** The total, already formatted in the company's base currency. */
  amount: string;
  party: string;
}

/** One sentence naming the document: what it is, when, for how much and to whom. */
export function documentMessage(parts: DocumentSummary): string {
  return `${parts.from}: ${parts.label} ${parts.number} dated ${parts.date} for ${parts.amount} — ${parts.party}.`;
}

/**
 * A `mailto:` link that opens the operator's mail client with the subject and body filled in.
 * An empty recipient is allowed — the client lets them choose one — and a blank subject or
 * body is left out of the query rather than sent as an empty parameter.
 */
export function mailtoLink(input: { to?: string; subject?: string; body?: string }): string {
  const to = (input.to ?? '').trim();
  const subject = (input.subject ?? '').trim();
  const body = (input.body ?? '').trim();
  const query = [
    subject ? `subject=${encodeURIComponent(subject)}` : '',
    body ? `body=${encodeURIComponent(body)}` : '',
  ]
    .filter(Boolean)
    .join('&');
  return `mailto:${to}${query ? `?${query}` : ''}`;
}
