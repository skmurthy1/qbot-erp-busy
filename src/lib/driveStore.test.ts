import { describe, expect, it } from 'vitest';
import {
  DRIVE_LOG_KEY,
  DRIVE_SETTINGS_KEY,
  loadLog,
  loadSettings,
  saveLog,
  saveSettings,
  type DriveStorage,
} from '@/lib/driveStore';

/**
 * Where the Drive backup keeps its own two notes: whether automatic copies are switched on, and what the
 * last rounds did.
 *
 * Both live in their own keys rather than inside `nexora.state.v1`, because that document is PUT to our
 * server on every save. A practice's Google habits and the names of the files sitting in its own Drive are
 * not ours to hold.
 */

function mem(initial: Record<string, string> = {}): DriveStorage & { dump: () => Record<string, string> } {
  const data = { ...initial };
  return {
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
    removeItem: (key) => {
      delete data[key];
    },
    dump: () => ({ ...data }),
  };
}

describe('drive settings', () => {
  it('starts with automatic copies off, so nothing uploads before anyone asks', () => {
    expect(loadSettings(mem())).toEqual({ auto: false });
  });

  it('round-trips the switch and writes only its own key', () => {
    const store = mem();
    expect(saveSettings(store, { auto: true })).toBe(true);
    expect(loadSettings(store)).toEqual({ auto: true });
    expect(Object.keys(store.dump())).toEqual([DRIVE_SETTINGS_KEY]);
  });

  it('falls back to the default instead of trusting a damaged note', () => {
    expect(loadSettings(mem({ 'cloudbills.drive.settings.v1': 'not json' }))).toEqual({ auto: false });
    expect(loadSettings(mem({ 'cloudbills.drive.settings.v1': '{"auto":"yes"}' }))).toEqual({ auto: false });
  });

  it('reports a write that storage refused instead of throwing at the screen', () => {
    const blocked: DriveStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {},
    };
    expect(saveSettings(blocked, { auto: true })).toBe(false);
    expect(saveLog(blocked, {})).toBe(false);
  });
});

describe('drive log', () => {
  it('reads back the runs a round wrote', () => {
    const store = mem();
    const log = { 'cl-a': { date: '2026-12-19', at: '2026-12-19T10:00:00.000Z', status: 'ok' as const, fileId: 'f1' } };
    expect(saveLog(store, log)).toBe(true);
    expect(loadLog(store)).toEqual(log);
    expect(Object.keys(store.dump())).toEqual([DRIVE_LOG_KEY]);
  });

  it('is empty when the browser has never run a round', () => {
    expect(loadLog(mem())).toEqual({});
  });
});
