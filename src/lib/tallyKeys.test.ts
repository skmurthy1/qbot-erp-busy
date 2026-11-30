import { describe, expect, it } from 'vitest';
import {
  TALLY_KEY_AUDIT,
  TALLY_MODULE_GAPS,
  VOUCHER_META,
  VOUCHER_ORDER,
} from './constants';

describe('Tally shortcut audit', () => {
  it('lists a key for every voucher type', () => {
    const keys = TALLY_KEY_AUDIT.map((entry) => entry.key);
    for (const type of VOUCHER_ORDER) {
      expect(keys).toContain(VOUCHER_META[type].shortcut);
    }
  });

  it('has no duplicate key entries', () => {
    const keys = TALLY_KEY_AUDIT.map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('covers the core Tally navigation keys', () => {
    const keys = TALLY_KEY_AUDIT.map((entry) => entry.key);
    for (const key of [
      'F1',
      'F2',
      'Alt+F2',
      'F3',
      'Alt+F3',
      'F4',
      'F5',
      'F6',
      'F7',
      'F8',
      'F9',
      'F10',
      'F11',
      'F12',
      'Alt+C',
      'Alt+A',
      'Alt+D',
      'Alt+G',
      'Alt+P',
      'Alt+F12',
      'Ctrl+H',
      'Ctrl+A',
    ]) {
      expect(keys).toContain(key);
    }
  });

  it('does not claim feature licensing is fully live', () => {
    expect(TALLY_KEY_AUDIT.find((entry) => entry.key === 'F11')?.status).toBe('demo');
    expect(TALLY_KEY_AUDIT.find((entry) => entry.key === 'F12')?.status).toBe('demo');
    expect(TALLY_MODULE_GAPS.length).toBeGreaterThan(0);
  });
});
