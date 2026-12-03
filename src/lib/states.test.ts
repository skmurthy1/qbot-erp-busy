import { describe, expect, it } from 'vitest';
import { stateCodeFromGstin, stateName } from './states';

describe('stateCodeFromGstin', () => {
  it('reads the state code from a well-formed GSTIN', () => {
    expect(stateCodeFromGstin('27AAPFU0939F1ZV')).toBe('27');
    expect(stateCodeFromGstin('29AAGCB7383J1Z4')).toBe('29');
  });

  it('ignores case and surrounding spaces', () => {
    expect(stateCodeFromGstin(' 29aagcb7383j1z4 ')).toBe('29');
  });

  it('returns nothing for an incomplete or malformed GSTIN', () => {
    expect(stateCodeFromGstin('')).toBe('');
    expect(stateCodeFromGstin('29AAGCB7383J1Z')).toBe('');
    expect(stateCodeFromGstin('99AAGCB7383J1Z4')).toBe('');
    expect(stateCodeFromGstin('29AAGCB7383J1Z4X')).toBe('');
  });

  it('names a known state code', () => {
    expect(stateName('29')).toBe('Karnataka');
  });
});
