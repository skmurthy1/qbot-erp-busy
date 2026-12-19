import { describe, expect, it } from 'vitest';
import { DRIVE_SCOPE } from '@/lib/driveBackup';
import { createDriveAuth, type DriveGis, type DriveAuthStatus } from '@/lib/driveAuth';

/**
 * The Google permission half of the backup feature: one access token, held in memory, good for about an
 * hour.
 *
 * Google's browser token client never issues a refresh token, and a new token needs a click. So the
 * screens need to know precisely one thing beyond "do we have a token": whether the next round can run at
 * all or whether the operator has to press a button. That answer is this file.
 */

interface Fake {
  gis: DriveGis;
  configs: Array<{ client_id: string; scope: string }>;
  prompts: Array<string | undefined>;
  revoked: string[];
  reply: (body: { access_token?: string; expires_in?: string; error?: string }) => void;
}

function fakeGis(): Fake {
  const out: Fake = {
    configs: [],
    prompts: [],
    revoked: [],
    gis: null as unknown as DriveGis,
    reply: () => {
      throw new Error('no token request was open');
    },
  };
  out.gis = {
    initTokenClient: (cfg) => {
      out.configs.push({ client_id: cfg.client_id, scope: cfg.scope });
      out.reply = cfg.callback as Fake['reply'];
      return {
        requestAccessToken: (opts) => {
          out.prompts.push(opts?.prompt);
        },
      };
    },
    revoke: (token) => {
      out.revoked.push(token);
    },
  };
  return out;
}

const HOUR = 3_600_000;

function setup(clock = { at: 1_700_000_000_000 }) {
  const drive = fakeGis();
  const seen: DriveAuthStatus[] = [];
  const auth = createDriveAuth({
    clientId: 'abc.apps.googleusercontent.com',
    gis: drive.gis,
    now: () => clock.at,
    onChange: (status) => seen.push(status),
  });
  return { auth, drive, clock, seen };
}

describe('createDriveAuth', () => {
  it('asks Google only for the per-file Drive scope, so the grant covers this product\'s own backups', async () => {
    const { auth, drive } = setup();
    auth.connect();
    expect(drive.configs).toEqual([
      { client_id: 'abc.apps.googleusercontent.com', scope: DRIVE_SCOPE },
    ]);
    expect(drive.prompts).toEqual(['consent']);
  });

  it('holds the token Google hands back and reports the permission as live', () => {
    const { auth, drive } = setup();
    auth.connect();
    drive.reply({ access_token: 'ya29.one', expires_in: '3599' });
    expect(auth.token()).toBe('ya29.one');
    expect(auth.status()).toBe('on');
  });

  it('refuses to use a token a minute before Google says it dies, so a round cannot stop mid-upload', () => {
    const clock = { at: 1_700_000_000_000 };
    const { auth, drive } = setup(clock);
    auth.connect();
    drive.reply({ access_token: 'ya29.one', expires_in: '120' });
    expect(auth.token()).toBe('ya29.one');
    clock.at += 70_000;
    expect(auth.token()).toBeNull();
    expect(auth.status()).toBe('again');
  });

  it('tries silently on load and only asks for a click when Google will not answer', () => {
    const { auth, drive } = setup();
    auth.restore();
    expect(drive.prompts).toEqual(['']);
    drive.reply({ error: 'access_denied' });
    expect(auth.status()).toBe('off');
    expect(auth.token()).toBeNull();
  });

  it('does not open a second Google window while one is already waiting', () => {
    const { auth, drive } = setup();
    auth.connect();
    auth.connect();
    auth.restore();
    expect(drive.prompts).toEqual(['consent']);
    drive.reply({ access_token: 'ya29.one', expires_in: '3599' });
    expect(auth.status()).toBe('on');
  });

  it('does not ask again when it already holds a live token', () => {
    const { auth, drive } = setup();
    auth.connect();
    drive.reply({ access_token: 'ya29.one', expires_in: '3599' });
    auth.restore();
    expect(drive.prompts).toEqual(['consent']);
  });

  it('tells Google the grant is over when the operator disconnects, and forgets the token', () => {
    const { auth, drive, seen } = setup();
    auth.connect();
    drive.reply({ access_token: 'ya29.one', expires_in: '3599' });
    auth.disconnect();
    expect(drive.revoked).toEqual(['ya29.one']);
    expect(auth.token()).toBeNull();
    expect(auth.status()).toBe('off');
    expect(seen).toEqual(['asking', 'on', 'off']);
  });

  it('shows a click again after a dead token, then goes back to live on the next answer', () => {
    const clock = { at: 1_700_000_000_000 };
    const { auth, drive } = setup(clock);
    auth.connect();
    drive.reply({ access_token: 'ya29.one', expires_in: '3600' });
    clock.at += HOUR * 2;
    expect(auth.status()).toBe('again');
    auth.connect();
    expect(auth.status()).toBe('asking');
    drive.reply({ access_token: 'ya29.two', expires_in: '3600' });
    expect(auth.token()).toBe('ya29.two');
    expect(auth.status()).toBe('on');
  });
});
