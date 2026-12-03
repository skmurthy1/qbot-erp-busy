import type { AccountProfile, LedgerAccount, LedgerGroup } from '@/types/erp';
import { round2 } from './money';

/** GST state codes, as the first two characters of a GSTIN and on the POS dropdown. */
export const INDIAN_STATES: { code: string; name: string }[] = [
  { code: '01', name: 'Jammu & Kashmir' },
  { code: '02', name: 'Himachal Pradesh' },
  { code: '03', name: 'Punjab' },
  { code: '04', name: 'Chandigarh' },
  { code: '05', name: 'Uttarakhand' },
  { code: '06', name: 'Haryana' },
  { code: '07', name: 'Delhi' },
  { code: '08', name: 'Rajasthan' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '10', name: 'Bihar' },
  { code: '11', name: 'Sikkim' },
  { code: '12', name: 'Arunachal Pradesh' },
  { code: '13', name: 'Nagaland' },
  { code: '14', name: 'Manipur' },
  { code: '15', name: 'Mizoram' },
  { code: '16', name: 'Tripura' },
  { code: '17', name: 'Meghalaya' },
  { code: '18', name: 'Assam' },
  { code: '19', name: 'West Bengal' },
  { code: '20', name: 'Jharkhand' },
  { code: '21', name: 'Odisha' },
  { code: '22', name: 'Chhattisgarh' },
  { code: '23', name: 'Madhya Pradesh' },
  { code: '24', name: 'Gujarat' },
  { code: '26', name: 'Dadra & Nagar Haveli and Daman & Diu' },
  { code: '27', name: 'Maharashtra' },
  { code: '29', name: 'Karnataka' },
  { code: '30', name: 'Goa' },
  { code: '31', name: 'Lakshadweep' },
  { code: '32', name: 'Kerala' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '34', name: 'Puducherry' },
  { code: '35', name: 'Andaman & Nicobar Islands' },
  { code: '36', name: 'Telangana' },
  { code: '37', name: 'Andhra Pradesh' },
  { code: '38', name: 'Ladakh' },
  { code: '97', name: 'Other Territory' },
  { code: '99', name: 'Centre Jurisdiction' },
];

export function stateName(code: string): string {
  return INDIAN_STATES.find((state) => state.code === code)?.name ?? '';
}

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * The GSTIN check digit, offline: 14 characters, weights alternating 1/2, each
 * product split into quotient and remainder over base 36, summed and folded. No
 * portal is called — the format and the check character are enough to catch a typo
 * before it reaches a return.
 */
export function gstinCheckDigit(first14: string): string {
  let sum = 0;
  for (let index = 0; index < 14; index += 1) {
    const value = GSTIN_CHARS.indexOf(first14[index]);
    if (value < 0) return '';
    const product = value * (index % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

/** Returns null when the GSTIN is acceptable, otherwise the reason it is not. */
export function gstinError(input: string): string | null {
  const value = input.trim().toUpperCase();
  if (!value) return null;
  if (value.length !== 15) return 'A GSTIN is 15 characters.';
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(value)) {
    return 'Expected 2 digits, 5 letters, 4 digits, a letter, an alphanumeric, Z and the check character.';
  }
  if (!INDIAN_STATES.some((state) => state.code === value.slice(0, 2))) {
    return `“${value.slice(0, 2)}” is not a GST state code.`;
  }
  const expected = gstinCheckDigit(value.slice(0, 14));
  if (expected !== value[14]) {
    return `Check character should be ${expected || '—'}.`;
  }
  return null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const SWIFT = /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/;

export function emailError(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  return EMAIL.test(value) ? null : 'Enter a valid e-mail, for example name@example.in.';
}

const tenDigit = (value: string) => /^[6-9][0-9]{9}$/.test(value);

export function mobileError(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  const digits = value.replace(/[\s()-]/g, '').replace(/^\+?91/, '');
  return tenDigit(digits) ? null : 'Enter a 10-digit Indian mobile number (6–9), with +91 if you like.';
}

export function phoneError(label: string, input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  const digits = value.replace(/[\s()-]/g, '').replace(/^\+?91/, '').replace(/^0/, '');
  return /^[1-9][0-9]{7,10}$/.test(digits) ? null : `Enter a valid ${label}.`;
}

export function whatsappError(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  const digits = value.replace(/[\s()-]/g, '').replace(/^\+/, '');
  return /^[1-9][0-9]{9,14}$/.test(digits)
    ? null
    : 'Use the country code without “+”, for example 919876543210.';
}

export function pinError(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  return /^[1-9][0-9]{5}$/.test(value) ? null : 'A PIN code is six digits.';
}

export function panError(input: string): string | null {
  const value = input.trim().toUpperCase();
  if (!value) return null;
  return PAN.test(value) ? null : 'A PAN is five letters, four digits and a letter.';
}

export function aadhaarError(input: string): string | null {
  const value = input.trim().replace(/\s/g, '');
  if (!value) return null;
  return /^[2-9][0-9]{11}$/.test(value) ? null : 'Aadhaar is 12 digits and cannot start with 0 or 1.';
}

export function ifscError(input: string): string | null {
  const value = input.trim().toUpperCase();
  if (!value) return null;
  return IFSC.test(value) ? null : 'IFSC is four letters, 0 and six alphanumerics.';
}

export function swiftError(input: string): string | null {
  const value = input.trim().toUpperCase();
  if (!value) return null;
  return SWIFT.test(value) ? null : 'SWIFT/BIC is 8 or 11 characters.';
}

export interface AccountExtraField {
  label: string;
  value: string;
}

/** A request from the voucher (or another screen) to open an account in the full master. */
export const PENDING_ACCOUNT_KEY = 'nexora.pending.account';

export function requestAccountMaster(target: {
  id?: string;
  create?: boolean;
  draft?: Partial<AccountMasterDraft>;
}): void {
  try {
    window.sessionStorage.setItem(PENDING_ACCOUNT_KEY, JSON.stringify(target));
  } catch {
    // Storage disabled: the screen still opens, only the prefill is lost.
  }
}

/** The Account Master form's editable copy. Numbers are strings because they are typed. */
export interface AccountMasterDraft {
  id?: string;
  name: string;
  alias: string;
  printName: string;
  group: LedgerGroup;
  /** A user-created group under the flat `group`; blank for the built-in groups. */
  subGroup: string;
  openingBalance: string;
  openingType: 'dr' | 'cr';
  previousYearBalance: string;
  previousYearType: 'dr' | 'cr';
  address1: string;
  address2: string;
  address3: string;
  address4: string;
  country: string;
  stateCode: string;
  dealerType: string;
  gstin: string;
  aadhaar: string;
  tin: string;
  ward: string;
  pan: string;
  email: string;
  mobile: string;
  whatsapp: string;
  tel: string;
  fax: string;
  contactPerson: string;
  transport: string;
  station: string;
  pinCode: string;
  distanceKm: string;
  cstNo: string;
  lstNo: string;
  lbtNo: string;
  ieCode: string;
  bankName: string;
  bankAccountNo: string;
  swiftCode: string;
  ifscCode: string;
  enableEmailQuery: boolean;
  enableSmsQuery: boolean;
  notes: string;
  extraFields: AccountExtraField[];
}

export const EMPTY_ACCOUNT_MASTER: AccountMasterDraft = {
  name: '',
  alias: '',
  printName: '',
  group: 'debtor',
  subGroup: '',
  openingBalance: '',
  openingType: 'dr',
  previousYearBalance: '',
  previousYearType: 'dr',
  address1: '',
  address2: '',
  address3: '',
  address4: '',
  country: 'India',
  stateCode: '',
  dealerType: '',
  gstin: '',
  aadhaar: '',
  tin: '',
  ward: '',
  pan: '',
  email: '',
  mobile: '',
  whatsapp: '',
  tel: '',
  fax: '',
  contactPerson: '',
  transport: '',
  station: '',
  pinCode: '',
  distanceKm: '',
  cstNo: '',
  lstNo: '',
  lbtNo: '',
  ieCode: '',
  bankName: '',
  bankAccountNo: '',
  swiftCode: '',
  ifscCode: '',
  enableEmailQuery: false,
  enableSmsQuery: false,
  notes: '',
  extraFields: [],
};

export function draftFromAccount(account: LedgerAccount): AccountMasterDraft {
  const profile = account.profile ?? {};
  const opening = Number(account.openingBalance) || 0;
  return {
    ...EMPTY_ACCOUNT_MASTER,
    id: account.id,
    name: account.name,
    alias: account.alias ?? '',
    printName: profile.printName ?? '',
    group: account.group,
    subGroup: account.subGroup ?? '',
    openingBalance: opening ? String(Math.abs(opening)) : '',
    openingType: account.openingType === 'cr' ? 'cr' : 'dr',
    previousYearBalance: profile.previousYearBalance ? String(profile.previousYearBalance) : '',
    previousYearType: profile.previousYearType === 'cr' ? 'cr' : 'dr',
    address1: profile.address1 ?? account.address ?? '',
    address2: profile.address2 ?? '',
    address3: profile.address3 ?? '',
    address4: profile.address4 ?? '',
    country: profile.country ?? 'India',
    stateCode: account.stateCode ?? '',
    dealerType: profile.dealerType ?? '',
    gstin: account.gstin ?? '',
    aadhaar: profile.aadhaar ?? '',
    tin: profile.tin ?? '',
    ward: profile.ward ?? '',
    pan: profile.pan ?? '',
    email: profile.email ?? '',
    mobile: profile.mobile ?? account.phone ?? '',
    whatsapp: profile.whatsapp ?? '',
    tel: profile.tel ?? '',
    fax: profile.fax ?? '',
    contactPerson: profile.contactPerson ?? '',
    transport: profile.transport ?? '',
    station: profile.station ?? '',
    pinCode: profile.pinCode ?? '',
    distanceKm: profile.distanceKm ? String(profile.distanceKm) : '',
    cstNo: profile.cstNo ?? '',
    lstNo: profile.lstNo ?? '',
    lbtNo: profile.lbtNo ?? '',
    ieCode: profile.ieCode ?? '',
    bankName: account.bank?.bankName ?? '',
    bankAccountNo: account.bank?.accountNo ?? '',
    swiftCode: profile.swiftCode ?? '',
    ifscCode: account.bank?.ifsc ?? '',
    enableEmailQuery: profile.enableEmailQuery ?? false,
    enableSmsQuery: profile.enableSmsQuery ?? false,
    notes: profile.notes ?? '',
    extraFields: Array.isArray(profile.extraFields)
      ? profile.extraFields.map((field) => ({ ...field }))
      : [],
  };
}

const money = (value: string): number => {
  const parsed = Number(value.replace(/,/g, '').trim());
  return Number.isFinite(parsed) ? round2(Math.abs(parsed)) : 0;
};

const text = (value: string) => value.trim();

export function accountFromDraft(draft: AccountMasterDraft): LedgerAccount {
  const addressLines = [draft.address1, draft.address2, draft.address3, draft.address4]
    .map(text)
    .filter(Boolean);
  const profile: AccountProfile = {
    printName: text(draft.printName) || undefined,
    previousYearBalance: money(draft.previousYearBalance) || undefined,
    previousYearType: money(draft.previousYearBalance) ? draft.previousYearType : undefined,
    address1: text(draft.address1) || undefined,
    address2: text(draft.address2) || undefined,
    address3: text(draft.address3) || undefined,
    address4: text(draft.address4) || undefined,
    country: text(draft.country) || undefined,
    state: stateName(draft.stateCode) || undefined,
    dealerType: text(draft.dealerType) || undefined,
    aadhaar: text(draft.aadhaar) || undefined,
    tin: text(draft.tin) || undefined,
    ward: text(draft.ward) || undefined,
    pan: text(draft.pan).toUpperCase() || undefined,
    email: text(draft.email).toLowerCase() || undefined,
    mobile: text(draft.mobile) || undefined,
    whatsapp: text(draft.whatsapp) || undefined,
    tel: text(draft.tel) || undefined,
    fax: text(draft.fax) || undefined,
    contactPerson: text(draft.contactPerson) || undefined,
    transport: text(draft.transport) || undefined,
    station: text(draft.station) || undefined,
    pinCode: text(draft.pinCode) || undefined,
    distanceKm: text(draft.distanceKm) ? numberOrZero(draft.distanceKm) : undefined,
    cstNo: text(draft.cstNo) || undefined,
    lstNo: text(draft.lstNo) || undefined,
    lbtNo: text(draft.lbtNo) || undefined,
    ieCode: text(draft.ieCode) || undefined,
    swiftCode: text(draft.swiftCode).toUpperCase() || undefined,
    enableEmailQuery: draft.enableEmailQuery || undefined,
    enableSmsQuery: draft.enableSmsQuery || undefined,
    notes: text(draft.notes) || undefined,
    extraFields: draft.extraFields
      .map((field) => ({ label: text(field.label), value: text(field.value) }))
      .filter((field) => field.label || field.value),
  };
  const bankName = text(draft.bankName);
  const accountNo = text(draft.bankAccountNo);
  const ifsc = text(draft.ifscCode).toUpperCase();

  return {
    id: draft.id ?? '',
    name: text(draft.name),
    group: draft.group,
    subGroup: text(draft.subGroup) || undefined,
    openingBalance: money(draft.openingBalance),
    openingType: draft.openingType,
    alias: text(draft.alias) || undefined,
    gstin: text(draft.gstin).toUpperCase() || undefined,
    address: addressLines.join(', ') || undefined,
    phone: text(draft.mobile) || text(draft.tel) || undefined,
    stateCode: text(draft.stateCode) || undefined,
    bank: bankName || accountNo || ifsc ? { bankName, accountNo, ifsc } : undefined,
    profile,
  };
}

function numberOrZero(value: string): number {
  const parsed = Number(value.replace(/,/g, '').trim());
  return Number.isFinite(parsed) ? round2(Math.max(0, parsed)) : 0;
}

export type AccountFieldErrors = Partial<Record<keyof AccountMasterDraft, string>>;

/**
 * Everything the browser can check without a portal: the required pair (name and
 * group), a unique name, the money boxes, and the identifiers the form carries.
 */
export function validateAccountDraft(
  draft: AccountMasterDraft,
  accounts: LedgerAccount[],
): AccountFieldErrors {
  const errors: AccountFieldErrors = {};
  const name = text(draft.name);
  if (!name) errors.name = 'Name is required.';
  else if (
    accounts.some(
      (account) =>
        account.id !== draft.id && account.name.trim().toLowerCase() === name.toLowerCase(),
    )
  ) {
    errors.name = 'An account with this name already exists.';
  }
  if (!draft.group) errors.group = 'Choose a group.';

  for (const key of ['openingBalance', 'previousYearBalance', 'distanceKm'] as const) {
    const raw = text(draft[key]);
    if (raw && !Number.isFinite(Number(raw.replace(/,/g, '')))) {
      errors[key] = 'Enter a number.';
    }
  }

  const checks: [keyof AccountMasterDraft, string | null][] = [
    ['gstin', gstinError(draft.gstin)],
    ['email', emailError(draft.email)],
    ['mobile', mobileError(draft.mobile)],
    ['whatsapp', whatsappError(draft.whatsapp)],
    ['tel', phoneError('telephone number', draft.tel)],
    ['fax', phoneError('fax number', draft.fax)],
    ['pinCode', pinError(draft.pinCode)],
    ['pan', panError(draft.pan)],
    ['aadhaar', aadhaarError(draft.aadhaar)],
    ['ifscCode', ifscError(draft.ifscCode)],
    ['swiftCode', swiftError(draft.swiftCode)],
  ];
  for (const [key, message] of checks) {
    if (message) errors[key] = message;
  }
  return errors;
}
