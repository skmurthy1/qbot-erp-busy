/**
 * Cloud workspace rules (P-300).
 *
 * The deployed site persists the books in the platform database behind
 * `/functions/v1/app`; this module holds the parts that must be reasoned about
 * without a network — which hosts are cloud-backed, how a server error is worded,
 * and what the sync state machine may do next. The transport lives in
 * `services/cloud.ts` and the only React surface is `components/cloud/CloudSync.tsx`,
 * so the demo build (plain `vite dev` on localhost) never talks to a server at all.
 */
import type { PersistedState } from '@/types/state';

export const CLOUD_API = '/api';

/**
 * The Qoder-hosted build keeps its Function behind `/functions/v1/app`; the
 * self-hosted build serves the same router at `/api`. Both speak the same wire
 * protocol. Service paths already begin with `/api`, so the self-hosted base is
 * empty — anything else would send `/api/api/me` and 404.
 */
export const CLOUD_PLATFORM_HOSTS = ['nexora-books-exj9xu2il7j.qoder.website'];

/** Hosts that are backed by a cloud application. Everything else stays local. */
export const CLOUD_HOSTS = [
  ...CLOUD_PLATFORM_HOSTS,
  'nexorabooks.in',
  'www.nexorabooks.in',
  'cloudbills.in',
  'www.cloudbills.in',
  'staging.nexorasoftwares.space',
];

const hostOf = (host: string) => host.trim().toLowerCase().replace(/:\d+$/, '');

/** Where the same-origin cloud application lives on the current host. */
export function cloudApiBase(host: string): string {
  return CLOUD_PLATFORM_HOSTS.includes(hostOf(host)) ? '/functions/v1/app' : '';
}

/**
 * The server refuses a document over its workspace body limit; stop short of it. This is the
 * browser's ceiling rather than ours — Chrome caps localStorage at ~5 MB per origin, so books
 * past this size need IndexedDB, not a bigger number here.
 */
export const MAX_DOC_BYTES = 4_500_000;

/** Debounce: a busy voucher entry writes once, not once per keystroke. */
export const SAVE_DEBOUNCE_MS = 2_500;

export function docBytes(state: PersistedState): number {
  try {
    return new Blob([JSON.stringify(state)]).size;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export function isCloudHost(host: string): boolean {
  return CLOUD_HOSTS.includes(hostOf(host));
}

/**
 * `?cloud=1` forces the cloud panel on a dev machine, `?cloud=0` forces it off on a
 * deployed host. Neither is set, the answer is simply "am I the deployed site?".
 */
export function cloudActive(host: string, override: string | null | undefined = null): boolean {
  if (override === '1' || override === 'on' || override === 'true') return true;
  if (override === '0' || override === 'off' || override === 'false') return false;
  return isCloudHost(host);
}

export type CloudErrorCode =
  | 'login_required'
  | 'invalid_credentials'
  | 'account_taken'
  | 'invalid_account'
  | 'invalid_password'
  | 'rate_limited'
  | 'origin_forbidden'
  | 'no_workspace'
  | 'write_conflict'
  | 'payload_too_large'
  | 'invalid_document'
  | 'invalid_token'
  | 'email_required'
  | 'email_unverified'
  | 'mail_unavailable'
  | 'database_unavailable'
  | 'service_unavailable'
  | 'network_error'
  | 'invalid_response'
  | 'not_allowed'
  | 'unknown';

const KNOWN: CloudErrorCode[] = [
  'login_required',
  'invalid_credentials',
  'account_taken',
  'invalid_account',
  'invalid_password',
  'rate_limited',
  'origin_forbidden',
  'no_workspace',
  'write_conflict',
  'payload_too_large',
  'invalid_document',
  'invalid_token',
  'email_required',
  'email_unverified',
  'mail_unavailable',
  'database_unavailable',
  'service_unavailable',
  'network_error',
  'invalid_response',
  'not_allowed',
  'unknown',
];

export function asCloudError(code: unknown): CloudErrorCode {
  return typeof code === 'string' && (KNOWN as string[]).includes(code) ? (code as CloudErrorCode) : 'unknown';
}

/** Operator-facing copy. Raw server text is never surfaced. */
export const CLOUD_COPY: Record<CloudErrorCode, string> = {
  login_required: 'Sign in to open the cloud books.',
  invalid_credentials: 'That account or password is not right.',
  account_taken: 'That account is already registered. Sign in instead.',
  invalid_account: 'Use an email address, or 3-32 letters, digits, dot, dash or underscore.',
  invalid_password: 'Use at least 12 characters with a letter and a number.',
  rate_limited: 'Too many attempts. Wait a few minutes and try again.',
  origin_forbidden: 'This browser was not allowed to write. Reload the page and retry.',
  no_workspace: 'This account has no cloud books yet.',
  write_conflict: 'Another device saved newer books.',
  payload_too_large: 'These books are too large for cloud save. Export a backup and prune.',
  invalid_document: 'The saved document was rejected. Nothing was written.',
  invalid_token: 'That reset link has expired or was already used. Ask for a new one.',
  email_required: 'This site requires an email address when you create an account.',
  email_unverified: 'Verify your email before signing in. Check your inbox for the link.',
  mail_unavailable: 'Password email is unavailable right now. Ask the site owner to configure mail, then try again.',
  database_unavailable: 'The database is not answering. Work continues on this device.',
  service_unavailable: 'Cloud save is busy. Try again in a moment.',
  network_error: 'No connection. Changes stay on this device until it returns.',
  invalid_response: 'The cloud reply could not be read. Re-open the books to check.',
  not_allowed: 'That action is not available right now.',
  unknown: 'Cloud save did not complete.',
};

export function cloudMessage(code: CloudErrorCode | null): string {
  return code ? CLOUD_COPY[code] : '';
}

export type CloudStage =
  | 'off'
  | 'checking'
  | 'signed-out'
  | 'loading'
  | 'live'
  | 'conflict'
  | 'unavailable';

export interface CloudSnapshot {
  stage: CloudStage;
  account: string | null;
  /** Row version the server last confirmed for this account (0 = no cloud copy). */
  version: number;
  savedAt: string | null;
  notice: CloudErrorCode | null;
  /** A save is waiting for the debounce window to close. */
  queued: boolean;
  bytes: number;
}

export type CloudEvent =
  | { type: 'boot' }
  | { type: 'signed-out' }
  | { type: 'account'; account: string }
  | { type: 'loading' }
  | { type: 'remote'; version: number }
  | { type: 'empty' }
  | { type: 'queued'; bytes: number }
  | { type: 'saved'; version: number; at: string }
  | { type: 'refused'; notice: CloudErrorCode; version?: number }
  | { type: 'unavailable'; notice: CloudErrorCode }
  | { type: 'reset' };

export const idleCloud: CloudSnapshot = {
  stage: 'off',
  account: null,
  version: 0,
  savedAt: null,
  notice: null,
  queued: false,
  bytes: 0,
};

/**
 * The machine is deliberately boring: only `live` may push, only a confirmed write
 * advances the version, and any transport failure parks the panel in `unavailable`
 * while the browser copy keeps working. `conflict` needs an explicit human choice.
 */
export function cloudReducer(snapshot: CloudSnapshot, event: CloudEvent): CloudSnapshot {
  switch (event.type) {
    case 'boot':
      return { ...snapshot, stage: 'checking', notice: null };
    case 'signed-out':
      return { ...snapshot, stage: 'signed-out', account: null, version: 0, savedAt: null, queued: false, notice: null };
    case 'account':
      return { ...snapshot, stage: snapshot.stage === 'signed-out' ? 'loading' : snapshot.stage, account: event.account, notice: null };
    case 'loading':
      return { ...snapshot, stage: 'loading', notice: null };
    case 'remote':
      return { ...snapshot, stage: 'live', version: event.version, notice: null };
    case 'empty':
      // No cloud copy yet: version 0 means the next save creates it.
      return { ...snapshot, stage: 'live', version: 0, notice: null };
    case 'queued':
      return { ...snapshot, queued: true, bytes: event.bytes };
    case 'saved':
      return { ...snapshot, stage: 'live', version: event.version, savedAt: event.at, queued: false, notice: null };
    case 'refused':
      return event.notice === 'write_conflict'
        ? { ...snapshot, stage: 'conflict', notice: event.notice, queued: false, version: event.version ?? snapshot.version }
        : { ...snapshot, stage: 'unavailable', notice: event.notice, queued: false };
    case 'unavailable':
      return { ...snapshot, stage: 'unavailable', notice: event.notice, queued: false };
    case 'reset':
      return { ...idleCloud, stage: snapshot.stage === 'off' ? 'off' : 'checking' };
    default:
      return snapshot;
  }
}

/** Only a signed-in, non-conflicted session may write; conflicts wait for a decision. */
export function mayPush(snapshot: CloudSnapshot): boolean {
  return (snapshot.stage === 'live' || snapshot.stage === 'unavailable') && snapshot.account !== null;
}

/** Above the Function's body limit the document is never sent — local save stands. */
export function shouldRefusePush(bytes: number): boolean {
  return bytes > MAX_DOC_BYTES;
}

/**
 * The browser's marker for edits the cloud has not confirmed yet. Written while a change
 * waits for (or retries) its cloud write, cleared only once the server accepts it, so a
 * reload can tell a stale server copy apart from a newer browser copy.
 */
export interface PendingLocal {
  account: string;
  /** Server row version the unconfirmed local copy was built on. */
  baseVersion: number;
  at: string;
  /** The last write ended on a version conflict that needs a human choice. */
  blocked?: boolean;
}

export type BootDecision = 'use-remote' | 'resume-local' | 'conflict';

export function sameAccount(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const left = (a ?? '').trim().toLowerCase();
  const right = (b ?? '').trim().toLowerCase();
  return left.length > 0 && left === right;
}

export function parsePendingLocal(raw: string | null): PendingLocal | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<PendingLocal>;
    if (
      typeof value.account !== 'string' ||
      !value.account.trim() ||
      typeof value.baseVersion !== 'number' ||
      !Number.isInteger(value.baseVersion) ||
      value.baseVersion < 0 ||
      typeof value.at !== 'string'
    ) {
      return null;
    }
    return {
      account: value.account,
      baseVersion: value.baseVersion,
      at: value.at,
      blocked: value.blocked === true,
    };
  } catch {
    return null;
  }
}

export function sameDocument(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * What boot does with the browser copy now that the server copy is in hand. A pending
 * local copy is never replaced silently: resume its write when the server row is still
 * the version it was built on, otherwise park the conflict for the operator to settle.
 */
export function decideBootSync(
  pending: PendingLocal | null,
  account: string,
  remoteVersion: number,
  localMatchesRemote: boolean,
): BootDecision {
  if (!pending || !sameAccount(pending.account, account)) return 'use-remote';
  if (localMatchesRemote) return 'use-remote';
  if (pending.blocked) return 'conflict';
  if (pending.baseVersion === remoteVersion) return 'resume-local';
  return 'conflict';
}

/** A signed-out visitor is gated everywhere except the marketing page. */
export function gatesArea(area: string): boolean {
  return area !== 'landing';
}

/** The two auth screens are public: they render their own form instead of the gate. */
export function gateForRoute(area: string, erpScreen?: string): boolean {
  if (area === 'erp' && (erpScreen === 'signup' || erpScreen === 'login')) return false;
  // /admin is the staff console's own page; its 4-digit PIN is the gate there.
  if (area === 'admin') return false;
  return gatesArea(area);
}

/**
 * The company an account opens after sign-in: the one it last worked in, then the
 * company registered under its own email, then its first active company. Both sign-in
 * forms use it so the gate panel and the sign-in card land on the same books.
 */
export function pickSignInClient<T extends { id: string; email?: string; isActive?: boolean }>(
  clients: T[],
  account: string,
  sessionClientId?: string,
): T | undefined {
  const email = account.trim().toLowerCase();
  return (
    clients.find((entry) => entry.id === sessionClientId && entry.isActive) ??
    clients.find((entry) => (entry.email ?? '').trim().toLowerCase() === email) ??
    clients.find((entry) => entry.isActive) ??
    clients[0]
  );
}

/**
 * A brand new cloud account gets its own console PIN instead of the built-in default.
 * The PIN is this application's own confirmation step — the real boundary is the
 * account password, which the Function verifies with PBKDF2 — so it only has to be
 * unpredictable to someone already signed in as the owner. `random` is injected so the
 * shape rules can be tested.
 */
export function rollConsolePin(random: () => number = Math.random): string {
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const pin = String(Math.floor(random() * 10_000)).padStart(4, '0');
    if (!/^(.)\1+$/.test(pin) && !/0123|1234|2345|3456|4567|5678|6789|9876/.test(pin)) return pin;
  }
  return '2580';
}

export function stageLabel(snapshot: CloudSnapshot): string {
  switch (snapshot.stage) {
    case 'off':
      return 'Local demo';
    case 'checking':
    case 'loading':
      return 'Connecting…';
    case 'signed-out':
      return 'Cloud: sign in';
    case 'conflict':
      return 'Cloud: newer copy exists';
    case 'unavailable':
      return 'Cloud unavailable';
    case 'live':
      if (snapshot.queued) return 'Saving…';
      if (snapshot.version === 0) return 'Not saved yet';
      return snapshot.savedAt ? `Saved ${shortTime(snapshot.savedAt)}` : 'Cloud copy active';
    default:
      return 'Cloud';
  }
}

export function shortTime(iso: string | null): string {
  if (!iso) return '';
  const stamp = Date.parse(iso);
  if (!Number.isFinite(stamp)) return '';
  return new Date(stamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
