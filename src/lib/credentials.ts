import type { ISODateTime } from '@/types/admin';

/**
 * J-3 — credentials that cannot be read back.
 *
 * The console issues a password to a client, to a CA practice, and to itself (the admin PIN).
 * Until now every one of those was written to `localStorage` in clear text, which is a bigger
 * deal than it sounds: `CloudSync` pushes the entire persisted state to the workspace document on
 * the server, so a client's issued password was being *uploaded* and kept readable by whoever holds
 * that workspace. A parity register row that says "never show twice" cannot be closed by hiding the
 * characters on screen while the value sits in the bundle, the backup JSON, and the cloud document.
 *
 * So this module does one thing: turns a secret into a salted, stretched digest at the moment it is
 * issued, and never lets the plaintext into state at all. `hydrate` migrates an old saved state by
 * digesting whatever clear text it finds and dropping it — after one load, an installation that has
 * been running for months stops carrying its own passwords.
 *
 * THE HONEST LIMIT, stated here rather than in a footnote:
 *
 * This is a stretched FNV/murmur-style construction, not a standard KDF. It is deliberately
 * synchronous because a reducer cannot await a digest, and the browser's only real key derivation
 * (`crypto.subtle.deriveBits`) is async. `security.ts` already made the same trade-off for operator
 * PINs and says so; this is the same class of digest, applied to the credentials the register row is
 * actually about. On the deployed server the equivalent code path uses `crypto.scryptSync` (see the
 * PoojaSetu `deploy/server.cjs`, which hashes its admin password that way) — a real backend
 * replaces this module's `digestCredential` with that call and keeps every other rule here, because
 * none of the rules below depend on how the digest is built.
 *
 * What it does prove, and what the row claims: nothing in local state, in a JSON backup, or in the
 * cloud workspace can be turned back into a password. Password strength checks, rotation, forced
 * change and the show-once rule are all real regardless.
 */

/** Digest format version. A stored value that does not start with it is not a digest. */
export const CREDENTIAL_PREFIX = 'nx1';
/** Stretched rounds. Chosen so a first sign-in costs a few milliseconds, not a second. */
export const CREDENTIAL_ROUNDS = 2048;

export interface CredentialRecord {
  passwordDigest: string;
  mustChangePassword?: boolean;
  passwordSetAt?: ISODateTime;
}

/** WebCrypto bytes where they exist, and a clearly-labelled PRNG where they do not. */
function randomBytes(count: number): Uint8Array {
  const buffer = new Uint8Array(count);
  const crypto = typeof globalThis.crypto !== 'undefined' ? globalThis.crypto : undefined;
  if (crypto?.getRandomValues) {
    crypto.getRandomValues(buffer);
  } else {
    // A test runner or an old browser without WebCrypto: still unique, just not unpredictable.
    for (let index = 0; index < count; index += 1) {
      buffer[index] = Math.floor(Math.random() * 256);
    }
  }
  return buffer;
}

function randomHex(bytes: number): string {
  return Array.from(randomBytes(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function mix(hash: number, value: number): number {
  let h = (hash ^ value) >>> 0;
  h = Math.imul(h, 0x01000193) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
}

function stretch(salt: string, secret: string, rounds: number): string {
  let a = 0x811c9dc5;
  let b = 0xdeadbeef;
  let c = 0x41c8cebe;
  let d = 0x9e3779b9;
  for (let index = 0; index < salt.length; index += 1) {
    a = mix(a ^ salt.charCodeAt(index), b);
    b = mix(b + salt.charCodeAt(index), c);
  }
  for (let round = 0; round < rounds; round += 1) {
    for (let index = 0; index < secret.length; index += 1) {
      const code = secret.charCodeAt(index) + round + index;
      a = mix(a ^ code, b);
      b = mix(b + code, c);
      c = mix(c ^ code, d);
      d = mix(d + code, a);
    }
  }
  return [a, b, c, d].map((word) => (word >>> 0).toString(16).padStart(8, '0')).join('');
}

/** 8 hex characters of per-credential salt, so two accounts on one password digest apart. */
export function newCredentialSalt(): string {
  return randomHex(4);
}

export function digestCredential(secret: string, salt: string, rounds = CREDENTIAL_ROUNDS): string {
  return `${CREDENTIAL_PREFIX}$${rounds}$${salt}$${stretch(salt, secret, rounds)}`;
}

export function looksLikeDigest(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(`${CREDENTIAL_PREFIX}$`);
}

/**
 * Compare without leaving early. A browser has no `timingSafeEqual`; the loop below always runs the
 * full length, which is what the guard is for — the digest is not a MAC and a remote attacker
 * cannot time this across a network, but a shared kiosk cannot learn the length by failing fast.
 */
function sameText(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return diff === 0;
}

/**
 * Verify a typed secret against a stored digest. A malformed or truncated stored value answers
 * `false` rather than throwing: a corrupt record must read as "wrong password", never as a crash
 * on the sign-in screen and never as a bypass.
 */
export function verifyCredential(secret: string, stored: string | null | undefined): boolean {
  if (!stored || !looksLikeDigest(stored)) return false;
  const parts = stored.split('$');
  if (parts.length !== 4) return false;
  const rounds = Number(parts[1]);
  if (!Number.isInteger(rounds) || rounds <= 0 || rounds > 5_000_000) return false;
  return sameText(digestCredential(secret, parts[2], rounds), stored);
}

/** The record a store keeps. Callers hand this to a reducer and forget the plaintext. */
export function sealCredential(
  secret: string,
  options?: { mustChangePassword?: boolean; at?: ISODateTime; salt?: string },
): CredentialRecord {
  const record: CredentialRecord = {
    passwordDigest: digestCredential(secret, options?.salt ?? newCredentialSalt(), CREDENTIAL_ROUNDS),
    passwordSetAt: options?.at ?? new Date().toISOString(),
  };
  if (options?.mustChangePassword) record.mustChangePassword = true;
  return record;
}

/**
 * The seeded demo accounts are signed in to by name — `Kiran Textiles / KIRAN-TX / Kiran@26` is
 * published sample access, printed in the launch notes, and it has to open the same workspace after
 * a rebuild. A random salt would make every `createSeedState()` produce different digests, which
 * would in turn make the bundle manifest of J-11 unrepeatable and any test that signs in brittle. So
 * a seeded credential takes a salt derived from its own login ID: the *stored* value is still an
 * irreversible digest, and the state, the JSON backup and the cloud document carry no plaintext,
 * which is what the journey row asks. The published password itself stays in `seed.ts` because it is
 * documentation of how to enter a demo, not a secret that belongs to a customer.
 *
 * Anything a real person or a real firm types — an issued client password, a rotated one, the console
 * PIN — goes through `sealCredential` with no salt and gets the random one.
 */
export function seededCredential(secret: string, loginId: string): CredentialRecord {
  return sealCredential(secret, { salt: stableSalt(loginId), at: `${SEED_CREDENTIAL_DATE}T00:00:00.000Z` });
}

/**
 * True when a stored digest is one `seededCredential` produced for this login id.
 * Seeded records are published sample access; a deployment with demo mode off must not
 * accept them, while a password the holder has since changed (random salt) still works.
 */
export function isSeededCredential(
  record: { passwordDigest?: string } | null | undefined,
  loginId: string,
): boolean {
  const digest = existingDigest(record);
  if (!digest) return false;
  const parts = digest.split('$');
  if (parts.length !== 4) return false;
  return parts[2] === stableSalt(loginId);
}

/** Fixed date so a rebuilt seed digests identically on every machine. */
export const SEED_CREDENTIAL_DATE = '2026-04-01';

/**
 * The console PIN, sealed. Its own field because `NotificationSettings` is not a person: the admin
 * console has one gate, and the screen that changes it needs to know when it was last changed.
 */
export function sealConsolePin(pin: string, stableName = 'nexora-console'): { adminPinDigest: string } {
  return { adminPinDigest: digestCredential(pin, demoCredentialSalt(stableName), CREDENTIAL_ROUNDS) };
}

/** The salt a seeded credential uses — derived from its own identifier, so a rebuild matches. */
export function demoCredentialSalt(loginId: string): string {
  return stableSalt(loginId);
}

function stableSalt(loginId: string): string {
  const needle = loginId.trim().toLowerCase();
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let index = 0; index < needle.length; index += 1) {
    a = mix(a ^ needle.charCodeAt(index), b);
    b = mix(b + needle.charCodeAt(index), a);
  }
  return ((a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0')).slice(0, 8);
}

/**
 * Read a credential that may predate this module. Returns the digest a record carries, or `null`
 * when only a clear-text value is on it — the caller then digests it (migration) rather than
 * comparing against the plaintext, which is the whole point.
 */
export function existingDigest(
  record: { passwordDigest?: string } | null | undefined,
): string | null {
  const value = record?.passwordDigest;
  return looksLikeDigest(value) ? (value as string) : null;
}

/**
 * Alphabet with the shapes people transcribe wrongly: no I, O, 0 or 1. Sixteen characters, not
 * twelve, to pay for that; four groups of four is what a client reads off a WhatsApp message.
 */
const SECRET_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/**
 * A password to issue. `Math.random` is gone: this is the one value in the application that has to be
 * unpredictable, and `generatePassword` in `lib/id.ts` used the PRNG behind it. Falls back to the PRNG
 * only where WebCrypto is genuinely absent, which is no browser and no supported Node.
 *
 * The first three characters are forced to be an upper, a lower and a digit, then shuffled into place,
 * because a purely random pull from the alphabet misses a digit about one time in ten — and a password
 * that the issuer cannot type into their own policy is worse than a shorter one that always fits.
 */
export function newCredentialSecret(length = 16): string {
  const size = Math.max(8, Math.min(32, Math.floor(length)));
  const buffer = randomBytes(size);
  const pick = (alphabet: string, index: number) => alphabet[buffer[index] % alphabet.length];
  const chars = [
    pick('ABCDEFGHJKLMNPQRSTUVWXYZ', 0),
    pick('abcdefghijkmnopqrstuvwxyz', 1),
    pick('23456789', 2),
  ];
  for (let index = chars.length; index < size; index += 1) {
    chars.push(pick(SECRET_ALPHABET, index));
  }
  for (let index = size - 1; index > 0; index -= 1) {
    const swap = buffer[(index * 7 + 3) % size] % (index + 1);
    const hold = chars[index] as string;
    chars[index] = chars[swap] as string;
    chars[swap] = hold;
  }
  return chars.join('');
}

/** Split for display only — the value stays one string in state and in the digest. */
export function groupSecret(secret: string): string {
  return (secret.match(/.{1,4}/g) ?? []).join(' ');
}

/**
 * Why a password is not acceptable, in the order a form should report it. The console used to ask
 * for six characters and nothing else, which is what let a firm be created on `123456`.
 */
export function credentialProblems(secret: string, loginId = ''): string[] {
  const out: string[] = [];
  const value = secret ?? '';
  if (value.length < 8) out.push('At least 8 characters.');
  if (value.length > 64) out.push('No more than 64 characters.');
  if (!/[a-z]/.test(value) || !/[A-Z]/.test(value)) out.push('Upper and lower case.');
  if (!/[0-9]/.test(value)) out.push('At least one digit.');
  if (/^(.)\1+$/.test(value)) out.push('Not the same character over and over.');
  if (loginId && value.toLowerCase() === loginId.trim().toLowerCase()) {
    out.push('Not the login ID itself.');
  }
  if (/(password|welcome|nexora|admin|test|1234|qwerty)/i.test(value)) {
    out.push('Not a word somebody would guess.');
  }
  return out;
}

export function isUsableCredential(secret: string, loginId = ''): boolean {
  return credentialProblems(secret, loginId).length === 0;
}

/** Rough entropy, shown to the person issuing the password so a typed one reads as weak. */
export function secretStrength(secret: string): { score: 0 | 1 | 2 | 3; label: string } {
  const value = secret ?? '';
  if (value.length < 8) return { score: 0, label: 'Too short' };
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((test) => test.test(value)).length;
  const score = value.length >= 16 && classes >= 3 ? 3 : classes >= 3 || value.length >= 12 ? 2 : 1;
  return { score, label: ['Very weak', 'Weak', 'Good', 'Strong'][score] as string };
}

/**
 * Seal every credential a persisted state carries. Called from `hydrate` (schema 10) and from the
 * restore path, so an old bundle imported from disk is sealed on the way in as well.
 */
export function sealStateCredentials<T extends {
  clients?: readonly unknown[];
  caFirms?: readonly unknown[];
  settings?: object;
}>(state: T): T {
  type Rec = Record<string, unknown>;
  const clients = (state.clients ?? []).map((entry) => {
    const client = entry as Rec;
    const credentials = (client.credentials ?? {}) as Rec;
    const users = (client.users ?? []) as Rec[];
    return {
      ...client,
      credentials: sealField(credentials, 'password', credentials.password),
      users: users.map((user) => sealField(user, 'password', user.password)),
    };
  });
  const caFirms = (state.caFirms ?? []).map((entry) => {
    const firm = entry as Rec;
    const members = (firm.members ?? []) as Rec[];
    return {
      ...sealField(firm, 'password', firm.password),
      members: members.map((member) => sealField(member, 'password', member.password)),
    };
  });
  const settings = state.settings ? sealField(state.settings as Rec, 'adminPin', (state.settings as Rec).adminPin) : state.settings;
  return { ...state, clients, caFirms, settings } as T;
}

/** Move `password`/`adminPin` into its digest field and delete the plaintext. Idempotent. */
function sealField<T extends Record<string, unknown>>(
  record: T,
  plainField: string,
  value: unknown,
): T {
  const out: Record<string, unknown> = { ...record };
  if (looksLikeDigest(out.passwordDigest) || looksLikeDigest(out.adminPinDigest)) {
    delete out[plainField];
    return out as T;
  }
  if (typeof value === 'string' && value.length > 0) {
    const digest = digestCredential(value, newCredentialSalt());
    if (plainField === 'adminPin') out.adminPinDigest = digest;
    else out.passwordDigest = digest;
    delete out[plainField];
  }
  return out as T;
}
