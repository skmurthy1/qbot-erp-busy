/**
 * Operator session transport (phases 1–2). A PIN unlock is an extra credential on
 * top of the account session; while enforcement is off it grants nothing and never
 * blocks a save, so callers may ignore a failure and keep working exactly as today.
 */
import type { Permission } from '@/types/erp';
import { request } from './cloud';

export interface ServerOperator {
  id: string;
  loginId: string;
  name: string | null;
  role: string;
  rights: Permission[];
}

export interface OperatorSessionPayload {
  operator: ServerOperator | null;
  state?: 'valid' | 'missing' | 'invalid' | 'expired';
  pinChangeRequired?: boolean;
  expiresAt?: string;
  idleMinutes?: number;
  enforcement?: boolean;
  shadow?: boolean;
}

export interface ServerRosterEntry {
  id: string;
  name: string;
  loginId: string;
  role: string;
  active: boolean;
  allow: Permission[];
  deny: Permission[];
  createdAt?: string;
  lastSeenAt?: string | null;
}

export function operatorUnlock(clientId: string, loginId: string, pin: string) {
  return request<OperatorSessionPayload>('/api/operator/session', {
    method: 'POST',
    body: JSON.stringify({ clientId, loginId, pin }),
  });
}

export function operatorSession() {
  return request<OperatorSessionPayload>('/api/operator/session');
}

export function operatorLock() {
  return request<{ ok: true }>('/api/operator/session', { method: 'DELETE', body: '{}' });
}

export function operatorRoster(clientId: string) {
  return request<{ clientId: string; operators: ServerRosterEntry[]; version: number }>(
    `/api/operators?clientId=${encodeURIComponent(clientId)}`,
  );
}

export function operatorCreate(clientId: string, operator: Record<string, unknown>) {
  return request<{ ok: true; operatorId: string; version: number }>('/api/operators', {
    method: 'POST',
    body: JSON.stringify({ clientId, operator }),
  });
}

export function operatorUpdate(clientId: string, operatorId: string, operator: Record<string, unknown>) {
  return request<{ ok: true; operatorId: string; version: number }>('/api/operators/update', {
    method: 'POST',
    body: JSON.stringify({ clientId, operatorId, operator }),
  });
}

export function operatorDelete(clientId: string, operatorId: string) {
  return request<{ ok: true; version: number }>('/api/operators/delete', {
    method: 'POST',
    body: JSON.stringify({ clientId, operatorId }),
  });
}
