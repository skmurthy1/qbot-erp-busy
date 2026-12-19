/**
 * The Google permission behind the Drive backup: one access token, held in memory, good for about an hour.
 *
 * Google's browser token client never hands out a refresh token, and a fresh token needs a click. The
 * screens therefore need one answer beyond "is there a token": can the next round run by itself, or does
 * the operator have to press a button first? `status()` is that answer, and it is the reason this lives in
 * its own file instead of inside a component.
 *
 * Nothing here writes to storage. The workspace document is PUT to our server on every save, so a Google
 * credential placed anywhere React persists would end up on disk beside the books it protects.
 */
import { DRIVE_SCOPE } from '@/lib/driveBackup';

export interface DriveTokenResponse {
  access_token?: string;
  expires_in?: string;
  error?: string;
}

export interface DriveTokenClient {
  requestAccessToken: (opts?: { prompt?: string }) => void;
}

export interface DriveGis {
  initTokenClient: (cfg: {
    client_id: string;
    scope: string;
    callback: (response: DriveTokenResponse) => void;
  }) => DriveTokenClient;
  revoke: (token: string, done?: () => void) => void;
}

/** `off` never granted, `asking` a Google window is open, `on` a live token, `again` the grant needs one click. */
export type DriveAuthStatus = 'off' | 'asking' | 'on' | 'again';

const MARGIN_MS = 60_000;
const FALLBACK_LIFE_MS = 3_600_000;

export interface DriveAuth {
  status: () => DriveAuthStatus;
  token: () => string | null;
  /** The click path: Google may show the account picker and the consent card. */
  connect: () => void;
  /** The no-click path, used when a page opens on a machine that already granted the scope. */
  restore: () => void;
  disconnect: () => void;
}

export function createDriveAuth(input: {
  clientId: string;
  gis: DriveGis;
  now?: () => number;
  onChange?: (status: DriveAuthStatus) => void;
}): DriveAuth {
  const now = input.now ?? (() => Date.now());
  let status: DriveAuthStatus = 'off';
  let held: string | null = null;
  let diesAt = 0;
  let everGranted = false;
  let client: DriveTokenClient | null = null;

  function setStatus(next: DriveAuthStatus): void {
    if (next === status) return;
    status = next;
    input.onChange?.(status);
  }

  function alive(): boolean {
    return held !== null && now() < diesAt;
  }

  function settle(): DriveAuthStatus {
    if (status === 'on' && !alive()) {
      held = null;
      setStatus('again');
    }
    return status;
  }

  function accept(response: DriveTokenResponse): void {
    const value = typeof response.access_token === 'string' && response.access_token ? response.access_token : null;
    if (!value) {
      held = null;
      diesAt = 0;
      setStatus(everGranted ? 'again' : 'off');
      return;
    }
    const seconds = Number(response.expires_in);
    const life = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : FALLBACK_LIFE_MS;
    held = value;
    diesAt = now() + Math.max(0, life - MARGIN_MS);
    everGranted = true;
    setStatus('on');
  }

  function ask(prompt: string): void {
    if (status === 'asking') return;
    client ??= input.gis.initTokenClient({
      client_id: input.clientId,
      scope: DRIVE_SCOPE,
      callback: accept,
    });
    setStatus('asking');
    client.requestAccessToken({ prompt });
  }

  return {
    status: settle,
    token: () => (settle(), alive() ? held : null),
    connect: () => ask('consent'),
    restore: () => {
      if (!alive()) ask('');
    },
    disconnect: () => {
      const value = held;
      held = null;
      diesAt = 0;
      everGranted = false;
      if (value) input.gis.revoke(value);
      setStatus('off');
    },
  };
}
