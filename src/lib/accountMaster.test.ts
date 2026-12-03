import { describe, expect, it } from 'vitest';
import type { LedgerAccount } from '@/types/erp';
import {
  EMPTY_ACCOUNT_MASTER,
  accountFromDraft,
  aadhaarError,
  draftFromAccount,
  emailError,
  gstinCheckDigit,
  gstinError,
  ifscError,
  mobileError,
  panError,
  pinError,
  validateAccountDraft,
} from './accountMaster';

const baseAccount: LedgerAccount = {
  id: 'acc-1',
  name: 'Mehta Garments',
  group: 'debtor',
  openingBalance: 12500,
  openingType: 'cr',
};

describe('GSTIN check', () => {
  it('computes the published check character', () => {
    expect(gstinCheckDigit('27AAPFU0939F1Z')).toBe('V');
    expect(gstinCheckDigit('29AAGCB7383J1Z')).toBe('4');
  });

  it('accepts a well-formed GSTIN', () => {
    expect(gstinError('27AAPFU0939F1ZV')).toBeNull();
    expect(gstinError('29AAGCB7383J1Z4')).toBeNull();
  });

  it('rejects a wrong length, state code, shape or check character', () => {
    expect(gstinError('27AAPFU0939F1Z')).toMatch(/15 characters/);
    expect(gstinError('00AAPFU0939F1ZV')).toMatch(/not a GST state code/);
    expect(gstinError('27AAPFU0939F1ZX')).toMatch(/Check character/);
    expect(gstinError('27AAPFU0939F1Z!')).toMatch(/Expected/);
  });

  it('treats a blank GSTIN as absent, not invalid', () => {
    expect(gstinError('')).toBeNull();
  });
});

describe('contact and identifier checks', () => {
  it('validates e-mail shape', () => {
    expect(emailError('')).toBeNull();
    expect(emailError('accounts@example.in')).toBeNull();
    expect(emailError('accounts@example')).toMatch(/valid e-mail/);
    expect(emailError('not-an-address')).toMatch(/valid e-mail/);
  });

  it('accepts a ten-digit Indian mobile with or without +91', () => {
    expect(mobileError('')).toBeNull();
    expect(mobileError('98765 43210')).toBeNull();
    expect(mobileError('+91 98765 43210')).toBeNull();
    expect(mobileError('12345')).toMatch(/10-digit/);
  });

  it('checks the other identifiers the form carries', () => {
    expect(panError('AABCM1234K')).toBeNull();
    expect(panError('AABCM123K')).toMatch(/five letters/);
    expect(aadhaarError('234567890123')).toBeNull();
    expect(aadhaarError('034567890123')).toMatch(/12 digits/);
    expect(ifscError('HDFC0001234')).toBeNull();
    expect(ifscError('HDFC1001234')).toMatch(/four letters/);
    expect(pinError('411001')).toBeNull();
    expect(pinError('041001')).toMatch(/six digits/);
  });
});

describe('draft round-trip', () => {
  it('reads an existing master into the form and writes it back', () => {
    const account: LedgerAccount = {
      ...baseAccount,
      alias: 'Mehta',
      gstin: '27AAPFU0939F1ZV',
      phone: '9876543210',
      address: '14, Fashion Street',
      stateCode: '27',
      bank: { bankName: 'HDFC Bank', accountNo: '501000123456', ifsc: 'HDFC0001234' },
      profile: {
        printName: 'Mehta Garments Pvt Ltd',
        previousYearBalance: 900,
        previousYearType: 'dr',
        address2: 'Pune',
        country: 'India',
        state: 'Maharashtra',
        dealerType: 'Wholesaler',
        email: 'accounts@mehta.in',
        mobile: '9876543210',
        pinCode: '411001',
        notes: 'Net 30',
        extraFields: [{ label: 'Route', value: 'West' }],
      },
    };

    const draft = draftFromAccount(account);
    expect(draft.name).toBe('Mehta Garments');
    expect(draft.openingBalance).toBe('12500');
    expect(draft.openingType).toBe('cr');
    expect(draft.address1).toBe('14, Fashion Street');
    expect(draft.bankName).toBe('HDFC Bank');
    expect(draft.extraFields).toEqual([{ label: 'Route', value: 'West' }]);

    const rebuilt = accountFromDraft({ ...draft, id: 'acc-1' });
    expect(rebuilt.id).toBe('acc-1');
    expect(rebuilt.profile?.email).toBe('accounts@mehta.in');
    expect(rebuilt.profile?.notes).toBe('Net 30');
    expect(rebuilt.bank).toEqual({
      bankName: 'HDFC Bank',
      accountNo: '501000123456',
      ifsc: 'HDFC0001234',
    });
    expect(rebuilt.address).toBe('14, Fashion Street, Pune');
    expect(rebuilt.openingBalance).toBe(12500);
    expect(rebuilt.openingType).toBe('cr');
    expect(rebuilt.stateCode).toBe('27');
  });

  it('keeps an empty optional profile empty rather than inventing values', () => {
    const rebuilt = accountFromDraft({ ...EMPTY_ACCOUNT_MASTER, name: 'Walk-in customer' });
    expect(rebuilt.name).toBe('Walk-in customer');
    expect(rebuilt.profile?.email).toBeUndefined();
    expect(rebuilt.bank).toBeUndefined();
  });
});

describe('validation', () => {
  it('requires a name and a unique name', () => {
    const errors = validateAccountDraft({ ...EMPTY_ACCOUNT_MASTER }, []);
    expect(errors.name).toMatch(/required/i);

    const duplicate = validateAccountDraft(
      { ...EMPTY_ACCOUNT_MASTER, name: 'mehta garments' },
      [baseAccount],
    );
    expect(duplicate.name).toMatch(/already exists/);

    const sameRecord = validateAccountDraft(
      { ...EMPTY_ACCOUNT_MASTER, id: 'acc-1', name: 'Mehta Garments' },
      [baseAccount],
    );
    expect(sameRecord.name).toBeUndefined();
  });

  it('reports every invalid identifier in one pass', () => {
    const errors = validateAccountDraft(
      {
        ...EMPTY_ACCOUNT_MASTER,
        name: 'New party',
        gstin: '27AAPFU0939F1ZX',
        email: 'bad',
        mobile: '123',
        previousYearBalance: 'abc',
      },
      [],
    );
    expect(errors.gstin).toBeDefined();
    expect(errors.email).toBeDefined();
    expect(errors.mobile).toBeDefined();
    expect(errors.previousYearBalance).toBeDefined();
  });
});
