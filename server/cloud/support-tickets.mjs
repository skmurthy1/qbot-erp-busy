// Support tickets for the super-admin console. Tickets are still written only through
// each account's own workspace save; this module reads every saved workspace on demand
// and hands the allowlisted super-admin a flattened, sanitised list. Nothing is stored
// here and no new table exists.
import { AppError, json, rows } from './http.mjs';

export const MAX_TICKET_IMAGES = 2;
/** Must match MAX_TICKET_IMAGE_CHARS in src/lib/ticketImages.ts. */
export const MAX_ATTACHMENT_CHARS = 240_000;
const ATTACHMENT_DATA_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_BODY_CHARS = 8000;
const MAX_SUBJECT_CHARS = 200;
const CATEGORIES = new Set(['billing', 'gst', 'technical', 'other']);
const STATUSES = new Set(['open', 'in_progress', 'resolved']);

export function parseAccountList(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(',');
  return [...new Set(list.map((entry) => String(entry ?? '').trim().toLowerCase()).filter(Boolean))];
}

export function isSuperAdminAccount(allowList, user) {
  const allow = Array.isArray(allowList) ? allowList : parseAccountList(allowList);
  if (allow.length === 0) return false;
  return [user?.account, user?.username, user?.email]
    .filter((name) => typeof name === 'string' && name.trim())
    .some((name) => allow.includes(name.trim().toLowerCase()));
}

const cleanText = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

function normalizeAttachment(raw, fallbackId) {
  if (!raw || typeof raw !== 'object') return null;
  const dataUrl = typeof raw.dataUrl === 'string' ? raw.dataUrl : '';
  if (dataUrl.length > MAX_ATTACHMENT_CHARS) return null;
  const match = dataUrl.match(ATTACHMENT_DATA_URL);
  if (!match) return null;
  const id = cleanText(raw.id).replace(/[^\w.-]/g, '').slice(0, 64) || fallbackId;
  const name = cleanText(raw.name).slice(0, 120) || 'screenshot.jpg';
  return { id, name, mime: `image/${match[1]}`, dataUrl };
}

function normalizeMessage(raw, fallbackId) {
  if (!raw || typeof raw !== 'object') return null;
  const attachments = Array.isArray(raw.attachments)
    ? raw.attachments
        .slice(0, 10)
        .map((attachment, index) => normalizeAttachment(attachment, `${fallbackId}_${index}`))
        .filter(Boolean)
        .slice(0, MAX_TICKET_IMAGES)
    : [];
  const message = {
    id: cleanText(raw.id).slice(0, 64) || fallbackId,
    author: raw.author === 'support' ? 'support' : 'client',
    body: typeof raw.body === 'string' ? raw.body.slice(0, MAX_BODY_CHARS) : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt.slice(0, 40) : '',
  };
  if (attachments.length > 0) message.attachments = attachments;
  return message;
}

function normalizeTicket(raw, meta) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanText(raw.id).slice(0, 80);
  const subject = cleanText(raw.subject).slice(0, MAX_SUBJECT_CHARS);
  if (!id || !subject) return null;
  const messages = Array.isArray(raw.messages)
    ? raw.messages
        .map((message, index) => normalizeMessage(message, `${id}_m${index}`))
        .filter(Boolean)
    : [];
  return {
    id,
    clientId: cleanText(raw.clientId).slice(0, 80),
    account: meta.account,
    businessName: meta.businessName,
    subject,
    category: CATEGORIES.has(raw.category) ? raw.category : 'other',
    priority: raw.priority === 'high' ? 'high' : 'normal',
    status: STATUSES.has(raw.status) ? raw.status : 'open',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt.slice(0, 40) : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt.slice(0, 40) : '',
    messages,
  };
}

/**
 * Flatten ticket lists from many workspaces. A ticket id seen twice is the same ticket
 * (demo clones carry identical seed tickets), so the copy with the newest updatedAt wins.
 */
export function collectSupportTickets(sources) {
  const byId = new Map();
  for (const source of sources ?? []) {
    let doc = source?.doc;
    if (doc === undefined) {
      const rawDoc = source?.rawDoc;
      if (typeof rawDoc !== 'string' || !rawDoc.includes('"tickets"')) continue;
      try {
        doc = JSON.parse(rawDoc);
      } catch {
        continue;
      }
    }
    const tickets = Array.isArray(doc?.tickets) ? doc.tickets : [];
    if (tickets.length === 0) continue;
    const names = new Map();
    for (const client of Array.isArray(doc?.clients) ? doc.clients : []) {
      if (client && typeof client.id === 'string') {
        names.set(client.id, cleanText(client.businessName).slice(0, 160));
      }
    }
    const account = cleanText(source?.account).slice(0, 200);
    for (const raw of tickets) {
      const clientId = typeof raw?.clientId === 'string' ? raw.clientId : '';
      const ticket = normalizeTicket(raw, { account, businessName: names.get(clientId) ?? '' });
      if (!ticket) continue;
      const previous = byId.get(ticket.id);
      if (!previous || ticket.updatedAt > previous.updatedAt) byId.set(ticket.id, ticket);
    }
  }
  return [...byId.values()].sort(
    (left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id),
  );
}

export async function adminTicketsRoute(db, session, allowlist) {
  const allow = parseAccountList(allowlist);
  const viewer = rows(await db.from('users').select('id,username,email').eq('id', session.userId).limit(1));
  if (viewer.length !== 1 || !isSuperAdminAccount(allow, { account: viewer[0].username, email: viewer[0].email })) {
    throw new AppError('not_allowed', 403);
  }
  const users = rows(await db.from('users').select('id,username,email'));
  const accounts = new Map();
  for (const user of users) {
    const label = typeof user.username === 'string' && user.username.trim()
      ? user.username
      : typeof user.email === 'string' ? user.email : '';
    if (label) accounts.set(user.id, label);
  }
  const workspaces = rows(await db.from('workspaces').select('user_id,doc'));
  const sources = [];
  for (const row of workspaces) {
    const account = accounts.get(row.user_id);
    if (!account) continue;
    if (typeof row.doc !== 'string' || !row.doc.includes('"tickets"')) continue;
    sources.push({ account, rawDoc: row.doc });
  }
  return json({ tickets: collectSupportTickets(sources), generatedAt: new Date().toISOString() });
}
