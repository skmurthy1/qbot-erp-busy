/**
 * The browser-side memory of which companies still need a Drive backup today.
 *
 * Kept out of the workspace document on purpose: that document is PUT to our server on every save, so
 * putting a customer's Google account details or a backup schedule in it would send them to us as well.
 */
import type { ISODate } from '@/types/admin';

export interface DriveRun {
  date: ISODate;
  at: string;
  status: 'ok' | 'failed';
  fileId?: string;
  name?: string;
  code?: string;
}

export type DriveLog = Record<string, DriveRun>;

export const emptyLog: DriveLog = {};

function looksLikeRun(value: unknown): value is DriveRun {
  if (typeof value !== 'object' || value === null) return false;
  const run = value as Record<string, unknown>;
  return (
    typeof run.date === 'string' &&
    typeof run.at === 'string' &&
    (run.status === 'ok' || run.status === 'failed') &&
    (run.code === undefined || typeof run.code === 'string') &&
    (run.fileId === undefined || typeof run.fileId === 'string') &&
    (run.name === undefined || typeof run.name === 'string')
  );
}

export function parseLog(raw: string | null): DriveLog {
  if (!raw) return emptyLog;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyLog;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return emptyLog;
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.some(([key, value]) => !key || !looksLikeRun(value))) return emptyLog;
  return Object.fromEntries(entries) as DriveLog;
}

export function serializeLog(log: DriveLog): string {
  return JSON.stringify(log);
}

/**
 * Once per company per calendar day, and again whenever the last attempt failed — a practice that left
 * the office while Google was rate-limiting should not end the week with no copy at all.
 */
export function dueClients<T extends { id: string }>(clients: T[], log: DriveLog, today: ISODate): T[] {
  return clients.filter((client) => {
    const run = log[client.id];
    return !run || run.date !== today || run.status === 'failed';
  });
}

export function latestRuns(log: DriveLog, limit: number): Array<DriveRun & { clientId: string }> {
  return Object.entries(log)
    .map(([clientId, run]) => ({ clientId, ...run }))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, Math.max(0, limit));
}
