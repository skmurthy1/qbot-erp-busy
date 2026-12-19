import { describe, expect, it } from 'vitest';
import {
  BUILD_RELOAD_KEY,
  BUILD_RELOAD_MIN_MS,
  canReloadNow,
  fetchLatestBuild,
  isStaleBuild,
  recordReloadAttempt,
  runningBuildEntry,
  shouldAttemptReload,
} from './buildWatch';

function memoryStorage(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    dump: () => Object.fromEntries(data),
  };
}

describe('runningBuildEntry', () => {
  it('reads the entry hash from the module script the page loaded', () => {
    expect(
      runningBuildEntry([
        'https://cloudbills.in/assets/react-AbCdEf12.js',
        'https://cloudbills.in/assets/index-Du-SzBiA.js',
      ]),
    ).toBe('index-Du-SzBiA.js');
  });

  it('accepts a relative script source', () => {
    expect(runningBuildEntry(['/assets/index-C7RFMiLH.js'])).toBe('index-C7RFMiLH.js');
  });

  it('ignores scripts that are not the entry bundle', () => {
    expect(runningBuildEntry(['https://cloudbills.in/assets/ErpPortal-nRsf86bV.js'])).toBeNull();
    expect(runningBuildEntry(['https://accounts.google.com/gsi/client'])).toBeNull();
    expect(runningBuildEntry([])).toBeNull();
  });
});

describe('isStaleBuild', () => {
  it('is stale only when both names are known and differ', () => {
    expect(isStaleBuild('index-old.js', 'index-new.js')).toBe(true);
    expect(isStaleBuild('index-same.js', 'index-same.js')).toBe(false);
    expect(isStaleBuild(null, 'index-new.js')).toBe(false);
    expect(isStaleBuild('index-old.js', null)).toBe(false);
    expect(isStaleBuild('index-old.js', '')).toBe(false);
  });
});

describe('canReloadNow', () => {
  it('allows a reload when nothing is being edited or confirmed', () => {
    expect(canReloadNow(null, false)).toBe(true);
    expect(canReloadNow({ tagName: 'BODY' }, false)).toBe(true);
    expect(canReloadNow({ tagName: 'BUTTON' }, false)).toBe(true);
  });

  it('waits while a form control or rich-text surface has focus', () => {
    expect(canReloadNow({ tagName: 'INPUT' }, false)).toBe(false);
    expect(canReloadNow({ tagName: 'TEXTAREA' }, false)).toBe(false);
    expect(canReloadNow({ tagName: 'SELECT' }, false)).toBe(false);
    expect(canReloadNow({ tagName: 'DIV', isContentEditable: true }, false)).toBe(false);
  });

  it('never pulls a reload out from under an open modal dialog', () => {
    expect(canReloadNow(null, true)).toBe(false);
    expect(canReloadNow({ tagName: 'BODY' }, true)).toBe(false);
  });
});

describe('reload loop guard', () => {
  const at = 1_800_000_000_000;

  it('permits the first attempt', () => {
    expect(shouldAttemptReload(memoryStorage(), 'index-old.js', 'index-new.js', at)).toBe(true);
  });

  it('records the attempt and refuses to repeat it for the same build pair', () => {
    const storage = memoryStorage();
    recordReloadAttempt(storage, 'index-old.js', 'index-new.js', at);
    expect(JSON.parse(storage.dump()[BUILD_RELOAD_KEY])).toMatchObject({
      from: 'index-old.js',
      to: 'index-new.js',
    });
    expect(shouldAttemptReload(storage, 'index-old.js', 'index-new.js', at + 60_000)).toBe(false);
    expect(shouldAttemptReload(storage, 'index-old.js', 'index-new.js', at + 86_400_000)).toBe(false);
  });

  it('allows another attempt for a newer build once the cooldown has passed', () => {
    const storage = memoryStorage();
    recordReloadAttempt(storage, 'index-old.js', 'index-B.js', at);
    expect(shouldAttemptReload(storage, 'index-old.js', 'index-C.js', at + 5_000)).toBe(false);
    expect(
      shouldAttemptReload(storage, 'index-old.js', 'index-C.js', at + BUILD_RELOAD_MIN_MS + 1),
    ).toBe(true);
  });

  it('tolerates a corrupt record', () => {
    const storage = memoryStorage({ [BUILD_RELOAD_KEY]: 'not json' });
    expect(shouldAttemptReload(storage, 'index-old.js', 'index-new.js', at)).toBe(true);
  });
});

describe('fetchLatestBuild', () => {
  const reply = (status: number, body: unknown) =>
    ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    }) as unknown as Response;

  it('asks without cache and returns the announced entry', async () => {
    const seen: Array<{ url: string; cache?: string }> = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      seen.push({ url, cache: init?.cache });
      return reply(200, { build: 'index-new.js' });
    }) as unknown as typeof fetch;
    expect(await fetchLatestBuild(fakeFetch)).toBe('index-new.js');
    expect(seen).toEqual([{ url: '/api/version', cache: 'no-store' }]);
  });

  it('returns null for a missing or empty answer', async () => {
    expect(
      await fetchLatestBuild((async () => reply(200, { build: null })) as unknown as typeof fetch),
    ).toBeNull();
    expect(
      await fetchLatestBuild((async () => reply(404, {})) as unknown as typeof fetch),
    ).toBeNull();
  });
});
