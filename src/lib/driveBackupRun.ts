/**
 * One automatic backup round over a practice's client firms.
 *
 * Pure orchestration: it is handed the companies, a way to build each backup file, and a token. Nothing
 * here touches storage or React, which is what lets a thirty-firm practice be tested with a fake fetch.
 *
 * Two failure shapes are deliberately treated apart. A company that Google rejects for its own reason
 * is recorded and the round moves on, because the other twenty-nine still deserve tonight's copy. A
 * permission that Google refuses, or a network that is gone, ends the round on the first company: every
 * following upload would fail for the same reason, and Google counts failed calls against the project.
 */
import { DriveError, ensureBackupFolder, pushBackup, type DriveCode, type DriveIO } from '@/lib/driveBackup';
import { dueClients, type DriveLog } from '@/lib/driveBackupLog';
import type { ISODate } from '@/types/admin';

export interface BackupRoundInput<T extends { id: string }> {
  clients: T[];
  today: ISODate;
  now: () => Date;
  log: DriveLog;
  io: DriveIO;
  getToken: () => Promise<string | null>;
  build: (client: T) => { name: string; text: string };
}

export interface BackupRoundResult {
  log: DriveLog;
  attempted: number;
  failed: number;
  stopped?: DriveCode;
}

/** Google's own codes when it answered, and `local` for a file this machine could not build. */
function codeOf(error: unknown): string {
  return error instanceof DriveError ? error.code : 'local';
}

export async function runBackupRound<T extends { id: string }>(
  input: BackupRoundInput<T>,
): Promise<BackupRoundResult> {
  const { clients, today, now, io, getToken, build } = input;
  const log: DriveLog = { ...input.log };
  const due = dueClients(clients, log, today);
  if (!due.length) return { log, attempted: 0, failed: 0 };
  const token = await getToken();
  if (!token) return { log, attempted: 0, failed: 0, stopped: 'auth' };

  let folderId: string | null = null;
  let attempted = 0;
  let failed = 0;
  for (const client of due) {
    attempted += 1;
    const at = now().toISOString();
    try {
      folderId ??= await ensureBackupFolder(token, io);
      const file = build(client);
      const { id } = await pushBackup(token, { folderId, name: file.name, text: file.text }, io);
      log[client.id] = { date: today, at, status: 'ok', fileId: id, name: file.name };
    } catch (error) {
      const code = codeOf(error);
      failed += 1;
      log[client.id] = { date: today, at, status: 'failed', code };
      if (code === 'auth' || code === 'offline') return { log, attempted, failed, stopped: code };
    }
  }
  return { log, attempted, failed };
}
