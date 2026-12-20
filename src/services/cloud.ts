/**
 * Cloud transport (P-300). Same-origin calls to the deployed Function, with the
 * browser's own session cookie and nothing else — no tokens in storage, no owner id
 * in any body. Every failure collapses to a stable error code that `lib/cloud.ts`
 * can word, so raw provider text never reaches an operator.
 */
import { asCloudError, cloudApiBase, type CloudErrorCode } from '@/lib/cloud';
import type { AdminTicket } from '@/lib/adminTickets';
import { hydrate } from '@/services/storage';
import type { PersistedState } from '@/types/state';

export interface CloudResponse<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error: CloudErrorCode | null;
  /** Present on a version conflict: what the row actually holds now. */
  serverVersion: number | null;
}

const TIMEOUT_MS = 20_000;

function fail(status: number, error: CloudErrorCode, serverVersion: number | null = null): CloudResponse<never> {
  return { ok: false, status, data: null, error, serverVersion };
}

function apiBase(): string {
  return cloudApiBase(typeof window === 'undefined' ? '' : window.location.hostname);
}

export async function request<T>(path: string, init?: RequestInit): Promise<CloudResponse<T>> {
  let response: Response;
  try {
    response = await fetch(`${apiBase()}${path}`, {
      ...init,
      credentials: 'same-origin',
      signal: init?.signal ?? AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        ...(init?.body ? { 'content-type': 'application/json' } : {}),
        accept: 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    return fail(0, 'network_error');
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return fail(response.status, 'invalid_response');
  }

  const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (!response.ok) {
    const version = typeof record.currentVersion === 'number' ? record.currentVersion : null;
    return fail(response.status, asCloudError(record.error), version);
  }
  return { ok: true, status: response.status, data: record as T, error: null, serverVersion: null };
}

export interface CloudAccount {
  id: string;
  account: string;
}

export function cloudHealth() {
  return request<{ ok: boolean; service: string; release: number }>('/api/health');
}

export function cloudMe() {
  return request<{ user: CloudAccount }>('/api/me');
}

export function cloudRegister(account: string, password: string, email?: string) {
  return request<{ ok: true; verificationRequired: boolean }>('/api/register', {
    method: 'POST',
    body: JSON.stringify(email ? { account, password, email } : { account, password }),
  });
}

/** Always answers 200 when mail works; 503 when the deployment has no mail transport. */
export function cloudForgotPassword(account: string) {
  return request<{ ok: true }>('/api/password/forgot', { method: 'POST', body: JSON.stringify({ account }) });
}

export function cloudVerifyEmail(token: string) {
  return request<{ ok: true }>('/api/verify/email', { method: 'POST', body: JSON.stringify({ token }) });
}

export function cloudResendVerification(account: string) {
  return request<{ ok: true }>('/api/verify/resend', { method: 'POST', body: JSON.stringify({ account }) });
}

export function cloudResetPassword(token: string, password: string) {
  return request<{ ok: true; user: CloudAccount }>('/api/password/reset', {
    method: 'POST',
    body: JSON.stringify({ token, password }),
  });
}

export function cloudLogin(account: string, password: string) {
  return request<{ user: CloudAccount }>('/api/login', { method: 'POST', body: JSON.stringify({ account, password }) });
}

export function cloudLogout() {
  return request<{ ok: true }>('/api/logout', { method: 'POST', body: '{}' });
}

export interface CloudWorkspace {
  doc: PersistedState;
  version: number;
  updatedAt: string;
}

/** The stored document is run through the same migration chain as a local load. */
export async function cloudWorkspace(): Promise<CloudResponse<PersistedState> & { version: number }> {
  const result = await request<CloudWorkspace>('/api/workspace');
  if (result.status === 404 && result.error === 'no_workspace') {
    return { ok: false, status: 404, data: null, error: 'no_workspace', serverVersion: null, version: 0 };
  }
  if (!result.ok || !result.data) {
    return { ok: false, status: result.status, data: null, error: result.error, serverVersion: result.serverVersion, version: 0 };
  }
  const hydrated = hydrate(result.data.doc as Partial<PersistedState>);
  if (!hydrated) {
    return { ok: false, status: 200, data: null, error: 'invalid_document', serverVersion: null, version: result.data.version };
  }
  return { ok: true, status: 200, data: hydrated, error: null, serverVersion: null, version: result.data.version };
}

export function cloudPush(baseVersion: number, doc: PersistedState, keepalive = false) {
  return request<{ version: number; created: boolean; updatedAt: string }>('/api/workspace', {
    method: 'PUT',
    body: JSON.stringify({ baseVersion, doc }),
    keepalive,
  });
}

/** Super-admin only: every account's tickets, flattened and screenshots sanitised server-side. */
export function cloudAdminTickets() {
  return request<{ tickets: AdminTicket[]; generatedAt: string }>('/api/admin/tickets');
}
