import { describe, expect, it } from 'vitest';
import { dueClients, emptyLog, latestRuns, parseLog, serializeLog, type DriveLog } from '@/lib/driveBackupLog';

/**
 * What an automatic Drive backup remembers between visits.
 *
 * This lives in the browser, beside the Google permission, and deliberately not inside the workspace
 * document — that document is uploaded to our server on every save, and nothing about a customer's
 * Google account belongs there. Corrupt or foreign text reads back as an empty log rather than
 * throwing, because the backup scheduler runs unattended and must not be taken down by a bad row.
 */

describe('parseLog / serializeLog', () => {
  it('round-trips a run', () => {
    const log = { 'cl-sunrise': { date: '2026-12-19', at: '2026-12-19T10:00:00.000Z', status: 'ok' as const, fileId: 'f-1', name: 'a.json' } };
    expect(parseLog(serializeLog(log))).toEqual(log);
  });

  it('reads nothing usable as an empty log', () => {
    expect(parseLog(null)).toEqual(emptyLog);
    expect(parseLog('not json')).toEqual(emptyLog);
    expect(parseLog('[1,2,3]')).toEqual(emptyLog);
    expect(parseLog('{"cl-x":{"status":"maybe"}}')).toEqual(emptyLog);
  });
});

describe('dueClients', () => {
  const clients = [{ id: 'cl-a' }, { id: 'cl-b' }, { id: 'cl-c' }];

  it('asks for every company that has no backup on the calendar day', () => {
    expect(dueClients(clients, { 'cl-a': { date: '2026-12-19', at: 'x', status: 'ok' } }, '2026-12-19')).toEqual([
      { id: 'cl-b' },
      { id: 'cl-c' },
    ]);
  });

  it('picks the whole list up again after midnight', () => {
    const log: DriveLog = { 'cl-a': { date: '2026-12-18', at: 'x', status: 'failed', code: 'quota' } };
    expect(dueClients(clients, log, '2026-12-19').map((c) => c.id)).toEqual(['cl-a', 'cl-b', 'cl-c']);
  });

  it('retries a company whose last attempt failed, so a dropped run does not silently become no backup', () => {
    const log: DriveLog = {
      'cl-a': { date: '2026-12-19', at: 'x', status: 'ok', fileId: 'f' },
      'cl-b': { date: '2026-12-19', at: 'x', status: 'failed', code: 'offline' },
    };
    expect(dueClients(clients, log, '2026-12-19').map((c) => c.id)).toEqual(['cl-b', 'cl-c']);
  });
});

describe('latestRuns', () => {
  it('lists the newest attempts first and stops at the requested length', () => {
    const log = {
      'cl-a': { date: '2026-12-17', at: '2026-12-17T09:00:00.000Z', status: 'ok' as const },
      'cl-b': { date: '2026-12-19', at: '2026-12-19T09:00:00.000Z', status: 'failed' as const, code: 'quota' as const },
      'cl-c': { date: '2026-12-18', at: '2026-12-18T09:00:00.000Z', status: 'ok' as const },
    };
    expect(latestRuns(log, 2).map((run) => run.clientId)).toEqual(['cl-b', 'cl-c']);
  });
});
