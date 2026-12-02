import { describe, expect, it } from 'vitest';
import { CREDENTIAL_ROUNDS, digestCredential, isSeededCredential, seededCredential } from './credentials';

describe('isSeededCredential', () => {
  it('recognises the digest a seed produced for the same login id', () => {
    const record = seededCredential('Vidya@26', 'VIDYA-CA');
    expect(isSeededCredential(record, 'vidya-ca')).toBe(true);
  });

  it('does not flag a password the holder has since changed', () => {
    const record = {
      passwordDigest: digestCredential('ChosenByOwner1', '9f3c1a2b', CREDENTIAL_ROUNDS),
    };
    expect(isSeededCredential(record, 'VIDYA-CA')).toBe(false);
  });

  it('answers false for missing or malformed records', () => {
    expect(isSeededCredential(null, 'VIDYA-CA')).toBe(false);
    expect(isSeededCredential({ passwordDigest: 'not-a-digest' }, 'VIDYA-CA')).toBe(false);
    expect(isSeededCredential({}, 'VIDYA-CA')).toBe(false);
  });
});
