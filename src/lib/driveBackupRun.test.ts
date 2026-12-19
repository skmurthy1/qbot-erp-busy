import { describe, expect, it } from 'vitest';
import type { DriveIO } from '@/lib/driveBackup';
import { runBackupRound } from '@/lib/driveBackupRun';
import type { DriveLog } from '@/lib/driveBackupLog';

/**
 * One automatic Drive round: the companies still needing a copy today, their backup files, one Drive
 * upload each.
 *
 * The rule that matters when a practice has thirty client firms is what happens on the third failure.
 * A dead Google permission stops the round, because every following upload would fail the same way and
 * Google counts the attempts against the project. A company that fails for its own reason — Google
 * throttling, one firm's data rejected — must not stop the other twenty-nine.
 */

const SESSION = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=x1';

const io = (
  handle: (url: string, init?: RequestInit) => Promise<Response> | Response,
): DriveIO => ({ fetch: handle as unknown as typeof fetch });

const folder = () => Response.json({ id: 'folder-1' });
const list = () => Response.json({ files: [] });
const session = () => new Response('', { status: 200, headers: { location: SESSION } });

/** A healthy Drive: the folder exists, every push lands, and the nth push can be made to fail. */
function drive(opts: { failOnNthPush?: number } = {}) {
  let pushed = 0;
  return io(async (url, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'GET') return list();
    if (method === 'PUT') {
      pushed += 1;
      if (opts.failOnNthPush === pushed) return new Response('{"error":{}}', { status: 500 });
      return Response.json({ id: `file-${pushed}` });
    }
    return String(url).includes('uploadType=resumable') ? session() : folder();
  });
}

const clients = [{ id: 'cl-a' }, { id: 'cl-b' }, { id: 'cl-c' }];

const build = (client: { id: string }) => ({
  name: `nexora-${client.id}-backup-2026-12-19.json`,
  text: `{"client":"${client.id}"}`,
});

async function run(log: DriveLog = {}, handler?: DriveIO, token: string | null = 'token') {
  return runBackupRound({
    clients,
    today: '2026-12-19',
    now: () => new Date('2026-12-19T10:00:00.000Z'),
    log,
    io: handler ?? drive(),
    getToken: async () => token,
    build,
  });
}

describe('runBackupRound', () => {
  it('writes the companies that have no backup yet and reports each one', async () => {
    const result = await run();
    expect(Object.keys(result.log).sort()).toEqual(['cl-a', 'cl-b', 'cl-c']);
    expect(result.attempted).toBe(3);
    expect(result.failed).toBe(0);
    expect(result.log['cl-a']).toMatchObject({
      status: 'ok',
      date: '2026-12-19',
      fileId: 'file-1',
      name: 'nexora-cl-a-backup-2026-12-19.json',
    });
  });

  it('leaves today\'s finished companies alone', async () => {
    const result = await run({ 'cl-a': { date: '2026-12-19', at: 'earlier', status: 'ok', fileId: 'f' } });
    expect(result.attempted).toBe(2);
    expect(result.log['cl-a']?.fileId).toBe('f');
  });

  it('keeps the rest of the practice backed up when one company fails', async () => {
    const result = await run({}, drive({ failOnNthPush: 2 }));
    expect(result.attempted).toBe(3);
    expect(result.failed).toBe(1);
    expect(result.log['cl-b']).toMatchObject({ status: 'failed', code: 'rejected' });
    expect(result.log['cl-c']?.status).toBe('ok');
  });

  it('stops the round on a dead Google permission instead of retrying every company against it', async () => {
    let calls = 0;
    const handler = io(async (_url, init) => {
      calls += 1;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'GET') return list();
      return new Response('{"error":{}}', { status: 401 });
    });
    const result = await run({}, handler);
    expect(calls).toBe(2);
    expect(result.stopped).toBe('auth');
    expect(result.log['cl-a']?.status).toBe('failed');
    expect(result.log['cl-b']).toBeUndefined();
  });

  it('stops the round when the network dies rather than failing every company for one cause', async () => {
    let pushes = 0;
    const handler = io(async (url, init) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'PUT') {
        pushes += 1;
        throw new TypeError('Failed to fetch');
      }
      if (method === 'POST' && String(url).includes('uploadType=resumable')) return session();
      return method === 'GET' ? list() : folder();
    });
    const result = await run({}, handler);
    expect(pushes).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.stopped).toBe('offline');
    expect(result.log['cl-a']?.code).toBe('offline');
    expect(result.log['cl-b']).toBeUndefined();
  });

  it('asks for the Google connection before it touches Drive', async () => {
    let calls = 0;
    const handler = io(async () => {
      calls += 1;
      return list();
    });
    const result = await run({}, handler, null);
    expect(calls).toBe(0);
    expect(result.attempted).toBe(0);
    expect(result.failed).toBe(0);
    expect(result.stopped).toBe('auth');
    expect(result.log).toEqual({});
  });

  it('records a company whose file could not be built here without stopping the practice', async () => {
    const broken = { id: 'cl-b' };
    const builds = (client: { id: string }) => {
      if (client.id === broken.id) throw new Error('this machine cannot hash');
      return build(client);
    };
    const result = await runBackupRound({
      clients,
      today: '2026-12-19',
      now: () => new Date('2026-12-19T10:00:00.000Z'),
      log: {},
      io: drive(),
      getToken: async () => 'token',
      build: builds,
    });
    expect(result.log['cl-b']).toMatchObject({ status: 'failed', code: 'local' });
    expect(result.log['cl-c']?.status).toBe('ok');
    expect(result.failed).toBe(1);
    expect(result.stopped).toBeUndefined();
  });

  it('carries an old successful run forward untouched', async () => {
    const result = await run({ 'cl-a': { date: '2026-12-18', at: 'x', status: 'ok', fileId: 'old' } });
    expect(result.log['cl-a']).toMatchObject({ date: '2026-12-19', status: 'ok' });
    expect(result.log['cl-a']?.fileId).not.toBe('old');
  });
});
