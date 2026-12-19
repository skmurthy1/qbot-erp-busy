import { describe, expect, it } from 'vitest';
import {
  DRIVE_FOLDER_NAME,
  backupFileName,
  ensureBackupFolder,
  pushBackup,
  type DriveIO,
} from '@/lib/driveBackup';

/**
 * The Google Drive half of the backup feature.
 *
 * Everything here is pure transport: a token in, a Drive file out. What the file is, and when it is
 * worth writing one, stays in the screens. Two shapes matter. A company gets exactly one file per day,
 * so a practice that opens and closes its books ten times does not fill a Drive with nine near-identical
 * copies. And the upload is resumable rather than multipart, because Google documents multipart for
 * files of 5 MB or less while a year of vouchers in one firm serialises well past that.
 */

const TOKEN = 'ya29.test-token';
const NAME = 'nexora-sunrise-cl-sunrise-backup-2026-12-19.json';
const SESSION = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=x1';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function record(calls: Call[]) {
  return (input: string | URL | Request, init?: RequestInit): void => {
    calls.push({
      url: String(input),
      method: (init?.method ?? 'GET').toUpperCase(),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body,
    });
  };
}

const searchReturning = (files: Array<{ id: string }>) => Response.json({ files });

describe('backupFileName', () => {
  it('names the file after the company, its id and the day so a Drive listing reads as books', () => {
    expect(backupFileName({ id: 'cl-sunrise', businessName: 'Sunrise Traders' }, '2026-12-19')).toBe(
      'nexora-sunrise-traders-cl-sunrise-backup-2026-12-19.json',
    );
  });

  it('survives a trading name nothing can slug', () => {
    expect(backupFileName({ id: 'cl-x', businessName: '!!!' }, '2026-12-19')).toContain('cl-x');
  });

  it('cannot carry a quote a company name could smuggle into a Drive search', () => {
    const name = backupFileName({ id: "cl-x'or'1=1", businessName: "O'Brien & Sons" }, '2026-12-19');
    expect(name).not.toContain("'");
    expect(name.endsWith('-2026-12-19.json')).toBe(true);
  });
});

describe('ensureBackupFolder', () => {
  it('reuses the folder Drive already has instead of creating a second one', async () => {
    const calls: Call[] = [];
    const io: DriveIO = {
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        record(calls)(input, init);
        return searchReturning([{ id: 'folder-1' }]);
      }) as unknown as typeof fetch,
    };
    await expect(ensureBackupFolder(TOKEN, io)).resolves.toBe('folder-1');
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });

  it('creates the folder once when the account has never been backed up', async () => {
    const calls: Call[] = [];
    const io: DriveIO = {
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        record(calls)(input, init);
        return (init?.method ?? 'GET') === 'GET' ? searchReturning([]) : Response.json({ id: 'folder-9' });
      }) as unknown as typeof fetch,
    };
    await expect(ensureBackupFolder(TOKEN, io)).resolves.toBe('folder-9');
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    expect(JSON.parse(calls[1]!.body as string).mimeType).toBe('application/vnd.google-apps.folder');
  });
});

describe('pushBackup', () => {
  it('opens a resumable session in the backup folder, then sends the JSON body to it', async () => {
    const calls: Call[] = [];
    const io: DriveIO = {
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        record(calls)(input, init);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'GET') return searchReturning([]);
        if (method === 'POST') {
          return new Response('', { status: 200, headers: { location: SESSION } });
        }
        return Response.json({ id: 'file-9' });
      }) as unknown as typeof fetch,
    };

    await expect(pushBackup(TOKEN, { folderId: 'folder-1', name: NAME, text: '{"kind":4}' }, io)).resolves.toEqual({
      id: 'file-9',
      replaced: false,
    });

    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'PUT']);
    const search = decodeURIComponent(calls[0]!.url);
    expect(search).toContain(`name = '${NAME}'`);
    expect(search).toContain("'folder-1' in parents");
    expect(calls[1]!.url).toContain('upload/drive/v3/files?uploadType=resumable');
    expect(JSON.parse(calls[1]!.body as string)).toEqual({ name: NAME, parents: ['folder-1'] });
    expect(calls[2]!.url).toBe(SESSION);
    expect(calls[2]!.body).toBe('{"kind":4}');
  });

  it('attaches the token to every call and asks for JSON both times', async () => {
    const calls: Call[] = [];
    const io: DriveIO = {
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        record(calls)(input, init);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'GET') return searchReturning([]);
        if (method === 'POST') return new Response('', { status: 200, headers: { location: SESSION } });
        return Response.json({ id: 'file-9' });
      }) as unknown as typeof fetch,
    };
    await pushBackup(TOKEN, { folderId: 'folder-1', name: NAME, text: '{}' }, io);
    for (const c of calls) expect(c.headers.authorization).toBe('Bearer ya29.test-token');
    expect(calls[1]!.headers['content-type']).toContain('application/json');
    // Without this the file lands in Drive as application/octet-stream and will not open as text.
    expect(calls[1]!.headers['x-upload-content-type']).toBe('application/json');
  });

  it('replaces today\'s file in place when one already exists, rather than leaving two copies', async () => {
    const calls: Call[] = [];
    const io: DriveIO = {
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        record(calls)(input, init);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'GET') return searchReturning([{ id: 'file-3' }]);
        if (method === 'PATCH') return new Response('', { status: 200, headers: { location: SESSION } });
        return Response.json({ id: 'file-3' });
      }) as unknown as typeof fetch,
    };
    await expect(pushBackup(TOKEN, { folderId: 'folder-1', name: NAME, text: '{"kind":4}' }, io)).resolves.toEqual({
      id: 'file-3',
      replaced: true,
    });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'PATCH', 'PUT']);
    expect(calls[1]!.url).toContain('upload/drive/v3/files/file-3?uploadType=resumable');
  });

  it('says the token died so the screen can ask for the one click to reconnect', async () => {
    const io: DriveIO = {
      fetch: (async () =>
        new Response('{"error":{}}', { status: 401, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch,
    };
    await expect(pushBackup(TOKEN, { folderId: 'folder-1', name: 'a.json', text: '{}' }, io)).rejects.toMatchObject({
      code: 'auth',
    });
  });

  it('starts a fresh session when Drive says the old one expired', async () => {
    const calls: Call[] = [];
    let sessions = 0;
    const io: DriveIO = {
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        record(calls)(input, init);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'GET') return searchReturning([]);
        if (method === 'POST') {
          sessions += 1;
          return new Response('', { status: 200, headers: { location: `${SESSION}&try=${sessions}` } });
        }
        // First attempt: the session died between the two requests.
        if (sessions === 1) return new Response('', { status: 404 });
        return Response.json({ id: 'file-9' });
      }) as unknown as typeof fetch,
    };
    await expect(pushBackup(TOKEN, { folderId: 'folder-1', name: NAME, text: '{}' }, io)).resolves.toEqual({
      id: 'file-9',
      replaced: false,
    });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'PUT', 'POST', 'PUT']);
  });

  it('keeps Google\'s rate limit apart from a dead network', async () => {
    const io: DriveIO = {
      fetch: (async () =>
        new Response('{"error":{}}', { status: 429, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch,
    };
    await expect(pushBackup(TOKEN, { folderId: 'folder-1', name: 'a.json', text: '{}' }, io)).rejects.toMatchObject({
      code: 'quota',
    });
    const offline: DriveIO = {
      fetch: (async () => {
        throw new TypeError('Failed to fetch');
      }) as unknown as typeof fetch,
    };
    await expect(pushBackup(TOKEN, { folderId: 'folder-1', name: 'a.json', text: '{}' }, offline)).rejects.toMatchObject(
      { code: 'offline' },
    );
  });

  it('refuses to report a file Drive never named', async () => {
    const io: DriveIO = {
      fetch: (async (_input: string | URL | Request, init?: RequestInit) => {
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'GET') return searchReturning([]);
        if (method === 'POST') return new Response('', { status: 200, headers: { location: SESSION } });
        return Response.json({ name: 'no id' });
      }) as unknown as typeof fetch,
    };
    await expect(pushBackup(TOKEN, { folderId: 'folder-1', name: 'a.json', text: '{}' }, io)).rejects.toMatchObject({
      code: 'invalid',
    });
  });
});

describe('DRIVE_FOLDER_NAME', () => {
  it('is the folder an operator is asked to trust', () => {
    expect(DRIVE_FOLDER_NAME).toBe('CloudBills backups');
  });
});
