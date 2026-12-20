import { describe, expect, it } from 'vitest';
import {
  CLOUD_COPY,
  CLOUD_HOSTS,
  MAX_DOC_BYTES,
  asCloudError,
  cloudActive,
  cloudApiBase,
  cloudMessage,
  cloudReducer,
  decideBootSync,
  docBytes,
  gatesArea,
  gateForRoute,
  idleCloud,
  isCloudHost,
  mayPush,
  parsePendingLocal,
  rollConsolePin,
  sameAccount,
  sameDocument,
  shouldRefusePush,
  stageLabel,
  type CloudSnapshot,
  type PendingLocal,
} from '@/lib/cloud';
import type { PersistedState } from '@/types/state';

const live: CloudSnapshot = { ...idleCloud, stage: 'live', account: 'owner@firm.in', version: 4 };

describe('cloud host detection', () => {
  it('knows the deployed host and nothing else', () => {
    expect(CLOUD_HOSTS.length).toBeGreaterThan(0);
    expect(isCloudHost(CLOUD_HOSTS[0])).toBe(true);
    expect(isCloudHost(CLOUD_HOSTS[0].toUpperCase())).toBe(true);
    expect(isCloudHost(`${CLOUD_HOSTS[0]}:5173`)).toBe(true);
    expect(isCloudHost('localhost')).toBe(false);
    expect(isCloudHost('nexora-books-exj9xu2il7j.qoder.website.evil.test')).toBe(false);
    // The Oracle staging host is a first-class cloud host, so the account chip and
    // signup panel appear without a query override.
    expect(isCloudHost('staging.nexorasoftwares.space')).toBe(true);
    // cloudbills.in is the production host on both apex and www.
    expect(isCloudHost('cloudbills.in')).toBe(true);
    expect(isCloudHost('www.cloudbills.in')).toBe(true);
  });

  it('honours an explicit override in both directions', () => {
    expect(cloudActive('localhost', '1')).toBe(true);
    expect(cloudActive('localhost', 'true')).toBe(true);
    expect(cloudActive(CLOUD_HOSTS[0], '0')).toBe(false);
    expect(cloudActive(CLOUD_HOSTS[0], null)).toBe(true);
    expect(cloudActive('localhost', undefined)).toBe(false);
  });

  it('never doubles the /api prefix the service paths already carry', () => {
    // Self-hosted: the router is mounted at /api, so the base adds nothing.
    expect(cloudApiBase('cloudbills.in')).toBe('');
    expect(cloudApiBase('www.cloudbills.in:443')).toBe('');
    expect(`${cloudApiBase('cloudbills.in')}/api/me`).toBe('/api/me');
    // Platform: the Function prefix sits in front of the same /api paths.
    expect(cloudApiBase('nexora-books-exj9xu2il7j.qoder.website')).toBe('/functions/v1/app');
    expect(`${cloudApiBase('nexora-books-exj9xu2il7j.qoder.website')}/api/me`).toBe('/functions/v1/app/api/me');
  });
});

describe('sync state machine', () => {
  it('starts off and only wakes on boot', () => {
    expect(idleCloud.stage).toBe('off');
    expect(cloudReducer(idleCloud, { type: 'boot' }).stage).toBe('checking');
  });

  it('signing out forgets the account and the version', () => {
    const out = cloudReducer(live, { type: 'signed-out' });
    expect(out).toMatchObject({ stage: 'signed-out', account: null, version: 0, queued: false });
  });

  it('a loaded remote document lifts the version it carried', () => {
    const next = cloudReducer({ ...live, stage: 'loading', version: 0 }, { type: 'remote', version: 12 });
    expect(next).toMatchObject({ stage: 'live', version: 12, notice: null });
  });

  it('an absent document means the next save creates the row', () => {
    const next = cloudReducer({ ...live, stage: 'loading' }, { type: 'empty' });
    expect(next).toMatchObject({ stage: 'live', version: 0 });
  });

  it('a save advances the version and clears the queue', () => {
    const queued = cloudReducer(live, { type: 'queued', bytes: 4096 });
    expect(queued).toMatchObject({ queued: true, bytes: 4096 });
    const saved = cloudReducer(queued, { type: 'saved', version: 5, at: '2026-11-26T10:00:00.000Z' });
    expect(saved).toMatchObject({ stage: 'live', version: 5, queued: false, savedAt: '2026-11-26T10:00:00.000Z' });
  });

  it('a conflict parks the panel and reports the server version', () => {
    const conflict = cloudReducer(live, { type: 'refused', notice: 'write_conflict', version: 9 });
    expect(conflict).toMatchObject({ stage: 'conflict', notice: 'write_conflict', version: 9, queued: false });
    expect(mayPush(conflict)).toBe(false);
  });

  it('any other refusal leaves the browser copy usable', () => {
    const down = cloudReducer(live, { type: 'refused', notice: 'network_error' });
    expect(down).toMatchObject({ stage: 'unavailable', notice: 'network_error', version: 4 });
    expect(mayPush(down), 'an interrupted session may retry').toBe(true);
  });

  it('refuses to write before anyone is signed in', () => {
    expect(mayPush(idleCloud)).toBe(false);
    expect(mayPush(cloudReducer(idleCloud, { type: 'signed-out' }))).toBe(false);
    expect(mayPush(live)).toBe(true);
  });

  it('reset keeps the panel awake when the host is cloud-backed', () => {
    expect(cloudReducer(idleCloud, { type: 'reset' }).stage).toBe('off');
    expect(cloudReducer(live, { type: 'reset' }).stage).toBe('checking');
    expect(cloudReducer(live, { type: 'reset' }).account).toBeNull();
  });
});

describe('reload protection for unsynced local edits', () => {
  const pending: PendingLocal = {
    account: 'owner@firm.in',
    baseVersion: 4,
    at: '2026-12-20T10:00:00.000Z',
  };

  it('replaces the local copy only when nothing local is waiting to be saved', () => {
    expect(decideBootSync(null, 'owner@firm.in', 4, false)).toBe('use-remote');
    // A marker left by another account on this browser says nothing about this account's books.
    expect(decideBootSync(pending, 'other@firm.in', 4, false)).toBe('use-remote');
    // Identical documents need no recovery: the earlier write did land, only its reply was lost.
    expect(decideBootSync(pending, 'owner@firm.in', 4, true)).toBe('use-remote');
  });

  it('keeps a pending local copy built on the current server version and resumes its write', () => {
    expect(decideBootSync(pending, 'owner@firm.in', 4, false)).toBe('resume-local');
    expect(decideBootSync({ ...pending, account: ' Owner@Firm.in ' }, 'owner@firm.in', 4, false)).toBe(
      'resume-local',
    );
  });

  it('asks the operator when another device moved the cloud copy on', () => {
    expect(decideBootSync(pending, 'owner@firm.in', 5, false)).toBe('conflict');
    // A conflict the operator has not answered yet must not be auto-resolved by a reload.
    expect(decideBootSync({ ...pending, blocked: true }, 'owner@firm.in', 4, false)).toBe('conflict');
  });

  it('reads only a well-formed pending marker', () => {
    expect(parsePendingLocal(null)).toBeNull();
    expect(parsePendingLocal('')).toBeNull();
    expect(parsePendingLocal('not json')).toBeNull();
    expect(parsePendingLocal(JSON.stringify({ account: 'a@b.in' }))).toBeNull();
    expect(parsePendingLocal(JSON.stringify({ account: '', baseVersion: 1, at: 'x' }))).toBeNull();
    expect(parsePendingLocal(JSON.stringify({ account: 'a@b.in', baseVersion: -1, at: 'x' }))).toBeNull();
    expect(parsePendingLocal(JSON.stringify({ account: 'a@b.in', baseVersion: 1.5, at: 'x' }))).toBeNull();
    expect(parsePendingLocal(JSON.stringify({ account: 'a@b.in', baseVersion: 1 }))).toBeNull();
    expect(parsePendingLocal(JSON.stringify(pending))).toEqual({ ...pending, blocked: false });
    expect(parsePendingLocal(JSON.stringify({ ...pending, blocked: true }))?.blocked).toBe(true);
  });

  it('compares accounts and documents without caring about case or key order gaps', () => {
    expect(sameAccount('Owner@Firm.in', 'owner@firm.in')).toBe(true);
    expect(sameAccount(null, '')).toBe(false);
    expect(sameAccount('', '')).toBe(false);
    expect(sameDocument({ a: 1, b: [1, 2] }, { a: 1, b: [1, 2] })).toBe(true);
    expect(sameDocument({ a: 1, b: [1, 2] }, { a: 1, b: [1, 3] })).toBe(false);
  });
});

describe('payload rules', () => {
  it('stops above the server body limit and lets normal books through', () => {
    expect(shouldRefusePush(MAX_DOC_BYTES)).toBe(false);
    expect(shouldRefusePush(MAX_DOC_BYTES + 1)).toBe(true);
    expect(shouldRefusePush(Number.POSITIVE_INFINITY)).toBe(true);
  });

  // Measured on the live account: one bill costs ~1,660 bytes (the voucher plus its ledger
  // rows), so 2,000 of them land near 3.4 MB. A cap under that strands the books in one
  // browser — the cloud copy silently stops updating while everything looks saved.
  it('cloud-saves a company with two thousand bills', () => {
    expect(shouldRefusePush(3_400_000)).toBe(false);
  });

  it('measures the document that would actually be sent', () => {
    const bytes = docBytes({ schemaVersion: 9, clients: [], erpData: {} } as unknown as PersistedState);
    expect(bytes).toBe(new Blob([JSON.stringify({ schemaVersion: 9, clients: [], erpData: {} })]).size);
  });
});

describe('error copy', () => {
  it('maps every code the Function can return to operator-facing text', () => {
    for (const code of Object.keys(CLOUD_COPY)) {
      expect(CLOUD_COPY[code as keyof typeof CLOUD_COPY].length).toBeGreaterThan(8);
    }
    expect(asCloudError('write_conflict')).toBe('write_conflict');
    expect(asCloudError('SomeProviderRawError')).toBe('unknown');
    expect(asCloudError(undefined)).toBe('unknown');
    expect(cloudMessage('unknown')).toBe(CLOUD_COPY.unknown);
    expect(cloudMessage(null)).toBe('');
  });

  it('never promises the copy will not make', () => {
    expect(cloudMessage('network_error')).toMatch(/this device/);
    expect(cloudMessage('invalid_password')).toMatch(/12 characters/);
  });
});

describe('account rules', () => {
  it('gates every area but the marketing page', () => {
    expect(gatesArea('landing')).toBe(false);
    for (const area of ['erp', 'admin', 'firm', 'marketing']) expect(gatesArea(area)).toBe(true);
  });

  it('lets the signup and sign-in routes render without the sign-in overlay', () => {
    expect(gateForRoute('erp', 'signup')).toBe(false);
    expect(gateForRoute('erp', 'login')).toBe(false);
    expect(gateForRoute('erp', 'dashboard')).toBe(true);
    expect(gateForRoute('firm', 'login')).toBe(true);
  });

  it('issues a four digit console PIN that is not a lazy pattern', () => {
    const seen = new Set<string>();
    for (let step = 0; step < 400; step += 1) {
      const pin = rollConsolePin();
      expect(pin).toMatch(/^\d{4}$/);
      expect(/^(.)\1+$/.test(pin)).toBe(false);
      seen.add(pin);
    }
    expect(seen.size, 'a spread of candidates, not one value').toBeGreaterThan(50);
    // A random source that only yields 0.5 collapses to 5555 (rejected) and must fall
    // back rather than loop forever.
    expect(rollConsolePin(() => 0.5)).toMatch(/^\d{4}$/);
  });

  it('labels the stage for the status chip', () => {
    expect(stageLabel(idleCloud)).toBe('Local demo');
    expect(stageLabel({ ...live, queued: true })).toBe('Saving…');
    expect(stageLabel({ ...live, version: 0 })).toBe('Not saved yet');
    expect(stageLabel({ ...live, savedAt: '2026-11-26T10:00:00.000Z' })).toMatch(/^Saved /);
    expect(stageLabel(cloudReducer(live, { type: 'signed-out' }))).toMatch(/sign in/i);
  });
});
