import type { AdminSession } from '@/types/admin';

export const ADMIN_IDLE_MS = 15 * 60 * 1000;

export function isAdminSessionLive(session: AdminSession | null, now: number): boolean {
  return Boolean(session && session.expiresAt > now);
}

export function nextAdminExpiry(now: number): number {
  return now + ADMIN_IDLE_MS;
}

export function formatCountdown(expiresAt: number, now: number): string {
  const remaining = Math.max(0, expiresAt - now);
  const minutes = Math.floor(remaining / 60_000);
  const seconds = Math.floor((remaining % 60_000) / 1000);
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}
