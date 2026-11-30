import type { PlanConfig, TenantClient } from '@/types/admin';
import type { ErpDataset } from '@/types/erp';

/**
 * J-11 — a backup that describes itself.
 *
 * The old JSON backup was `{ product, schemaVersion, dataset }` and nothing more. Anyone who opened
 * it, deleted forty vouchers and saved it again produced a file the app could not tell apart from
 * an untouched one, and the restore dialog would happily replace the books with it. A backup that
 * cannot prove it is intact is a liability, not an insurance policy.
 *
 * So every export now carries a manifest: the file version, when it was written, which company it
 * belongs to, one row count per table, the exact byte length of the dataset, and a SHA-256 of the
 * dataset written with sorted keys. Restore recomputes all of it before the confirmation dialog
 * offers the button, and an edit — even one that keeps the JSON valid — is refused with the two
 * hashes shown side by side.
 *
 * The honest limit: a hash proves the file has not changed since it was written; it cannot prove it
 * was written by this app. That is what the row asks for — integrity on restore — and it is worth
 * saying plainly rather than implying a signature that does not exist.
 */

export const BACKUP_KIND = 'workspace-backup';
export const BACKUP_FILE_VERSION = 4;

export interface BackupTableCount {
  name: string;
  rows: number;
}

export interface BackupManifest {
  product: 'Nexora Books';
  kind: typeof BACKUP_KIND;
  fileVersion: number;
  exportedAt: string;
  client: { id: string; businessName: string; gstin: string; stateCode: string };
  plan: { tier: PlanConfig['tier']; name: string };
  /** One entry per array-valued slice of the dataset, alphabetically, so two exports diff cleanly. */
  tables: BackupTableCount[];
  totalRows: number;
  /** UTF-8 length of the hashed dataset text — catches a truncated file even if the hash is absent. */
  bytes: number;
  hash: { algorithm: 'sha-256'; value: string };
}

export interface BackupFile extends BackupManifest {
  dataset: ErpDataset;
}

/* --------------------------------------------------------------------------------------------
 * SHA-256, synchronous and dependency-free.
 *
 * `crypto.subtle.digest` is async and the export button builds the file in one click; the same
 * reason `credentials.ts` uses a synchronous digest. This is the FIPS 180-4 construction and is
 * pinned by the published test vectors in backup.test.ts, so it is a real SHA-256 rather than a
 * checksum wearing the name.
 * ------------------------------------------------------------------------------------------ */

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const HEX = Array.from({ length: 256 }, (_, value) => value.toString(16).padStart(2, '0'));

function rotateRight(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function utf8Bytes(text: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text);
  // A narrow fallback for environments without TextEncoder (none of the supported ones; kept so a
  // test harness never fails for the wrong reason).
  const bytes: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000)
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
  }
  return Uint8Array.from(bytes);
}

export function sha256Hex(text: string): string {
  const message = utf8Bytes(text);
  const bitLength = message.length * 8;
  // pad: 0x80, zeros, then the 64-bit big-endian length
  const paddedLength = (((message.length + 8) >> 6) + 1) << 6;
  const padded = new Uint8Array(paddedLength);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) w[index] = view.getUint32(offset + index * 4);
    for (let index = 16; index < 64; index += 1) {
      const s0 = rotateRight(w[index - 15], 7) ^ rotateRight(w[index - 15], 18) ^ (w[index - 15] >>> 3);
      const s1 = rotateRight(w[index - 2], 17) ^ rotateRight(w[index - 2], 19) ^ (w[index - 2] >>> 10);
      w[index] = (w[index - 16] + s0 + w[index - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let index = 0; index < 64; index += 1) {
      const S1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[index] + w[index]) >>> 0;
      const S0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) =>
      [word >>> 24, (word >>> 16) & 0xff, (word >>> 8) & 0xff, word & 0xff]
        .map((byte) => HEX[byte])
        .join(''),
    )
    .join('');
}

/* --------------------------------------------------------------------------------------------
 * The dataset as the manifest sees it.
 * ------------------------------------------------------------------------------------------ */

/**
 * JSON with object keys sorted, so the hash depends on the books, not on the order this particular
 * build happened to assemble an object in. Arrays keep their order — a voucher list is a sequence.
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
}

/** One row count per array-valued slice — the manifest's table of contents. */
export function datasetTables(dataset: ErpDataset): BackupTableCount[] {
  return Object.keys(dataset)
    .filter((key) => Array.isArray((dataset as unknown as Record<string, unknown>)[key]))
    .sort()
    .map((name) => ({ name, rows: (dataset[name as keyof ErpDataset] as unknown[]).length }));
}

export interface DatasetDigest {
  hash: string;
  bytes: number;
  tables: BackupTableCount[];
  totalRows: number;
}

export function digestDataset(dataset: ErpDataset): DatasetDigest {
  const text = stableStringify(dataset);
  const tables = datasetTables(dataset);
  return {
    hash: sha256Hex(text),
    bytes: utf8Bytes(text).length,
    tables,
    totalRows: tables.reduce((sum, table) => sum + table.rows, 0),
  };
}

export function createBackup(
  client: TenantClient,
  plan: PlanConfig,
  dataset: ErpDataset,
  exportedAt: string,
): BackupFile {
  const digest = digestDataset(dataset);
  return {
    product: 'Nexora Books',
    kind: BACKUP_KIND,
    fileVersion: BACKUP_FILE_VERSION,
    exportedAt,
    client: {
      id: client.id,
      businessName: client.businessName,
      gstin: client.gstin,
      stateCode: client.stateCode,
    },
    plan: { tier: plan.tier, name: plan.name },
    tables: digest.tables,
    totalRows: digest.totalRows,
    bytes: digest.bytes,
    hash: { algorithm: 'sha-256', value: digest.hash },
    dataset,
  };
}

/* --------------------------------------------------------------------------------------------
 * Verify on restore.
 * ------------------------------------------------------------------------------------------ */

export type BackupVerdict = 'verified' | 'legacy' | 'tampered' | 'invalid';

export interface BackupCheck {
  verdict: BackupVerdict;
  /** A sentence to show the person restoring the file. */
  reason: string;
  manifest?: BackupManifest;
  /** Present for verified, legacy and tampered files; absent when the file could not be read. */
  dataset?: ErpDataset;
  /** Set when the file's manifest names a different client than the one being restored into. */
  otherClient?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Read a backup and decide whether it can be trusted.
 *
 * `verified`  — manifest present, hash and byte length recompute, no table grew or shrank.
 * `legacy`    — a pre-manifest file (the old wrapper or a bare dataset). Restorable, but nothing
 *               in it proves the vouchers are the ones that were exported, and the dialog says so.
 * `tampered`  — the manifest is there and the dataset does not match it. The dataset is returned
 *               only so the screen can show what would have been restored; restoring is refused.
 * `invalid`   — not JSON, or no vouchers/ledgers arrays to restore.
 */
export function readBackupFile(text: string): BackupCheck {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { verdict: 'invalid', reason: 'That file is not valid JSON.' };
  }

  const wrapped = isRecord(parsed) && isRecord(parsed.dataset);
  const rawDataset = wrapped ? (parsed as Record<string, unknown>).dataset : parsed;
  if (
    !isRecord(rawDataset) ||
    !Array.isArray(rawDataset.vouchers) ||
    !Array.isArray(rawDataset.ledgers)
  ) {
    return {
      verdict: 'invalid',
      reason: 'That JSON does not contain a Nexora dataset with vouchers and ledgers.',
    };
  }
  const dataset = rawDataset as unknown as ErpDataset;
  const header = wrapped ? (parsed as Record<string, unknown>) : {};

  // Anything without a manifest is from before this format; treat the bare dataset as the
  // wrapper so an admin export keeps working exactly as it did.
  const hashValue = isRecord(header.hash) ? header.hash.value : undefined;
  if (typeof hashValue !== 'string') {
    return {
      verdict: 'legacy',
      reason:
        'This backup predates the manifest. It will restore, but nothing in the file proves it has not been edited since it was written.',
      dataset,
    };
  }

  const manifest: BackupManifest = {
    product: 'Nexora Books',
    kind: BACKUP_KIND,
    fileVersion: typeof header.fileVersion === 'number' ? header.fileVersion : BACKUP_FILE_VERSION,
    exportedAt: typeof header.exportedAt === 'string' ? header.exportedAt : '',
    client: isRecord(header.client)
      ? {
          id: String(header.client.id ?? ''),
          businessName: String(header.client.businessName ?? ''),
          gstin: String(header.client.gstin ?? ''),
          stateCode: String(header.client.stateCode ?? ''),
        }
      : { id: '', businessName: '', gstin: '', stateCode: '' },
    plan: isRecord(header.plan)
      ? {
          tier: (header.plan.tier as PlanConfig['tier']) ?? 'starter',
          name: String(header.plan.name ?? ''),
        }
      : { tier: 'starter', name: '' },
    tables: Array.isArray(header.tables)
      ? (header.tables as BackupTableCount[]).filter(
          (row) => isRecord(row) && typeof row.name === 'string' && typeof row.rows === 'number',
        )
      : [],
    totalRows: typeof header.totalRows === 'number' ? header.totalRows : 0,
    bytes: typeof header.bytes === 'number' ? header.bytes : 0,
    hash: { algorithm: 'sha-256', value: hashValue },
  };

  const digest = digestDataset(dataset);
  const mismatches: string[] = [];
  if (digest.hash !== hashValue) mismatches.push('the dataset hash does not match');
  if (manifest.bytes && manifest.bytes !== digest.bytes)
    mismatches.push(`the file holds ${manifest.bytes.toLocaleString('en-IN')} bytes of dataset, not ${digest.bytes.toLocaleString('en-IN')}`);
  if (manifest.tables.length) {
    const expected = new Map(manifest.tables.map((table) => [table.name, table.rows]));
    for (const table of digest.tables) {
      const listed = expected.get(table.name);
      if (listed !== undefined && listed !== table.rows) {
        mismatches.push(`"${table.name}" now holds ${table.rows} rows, not ${listed}`);
      }
    }
  }

  const otherClient = manifest.client.id || undefined;

  if (mismatches.length > 0) {
    return {
      verdict: 'tampered',
      reason: `This backup was changed after it was written — ${mismatches.join('; ')}. Expected hash ${hashValue.slice(0, 16)}…, computed ${digest.hash.slice(0, 16)}….`,
      manifest,
      dataset,
      otherClient,
    };
  }

  return {
    verdict: 'verified',
    reason: `Manifest intact · SHA-256 ${digest.hash.slice(0, 16)}… · ${digest.totalRows.toLocaleString('en-IN')} rows in ${digest.tables.length} tables.`,
    manifest,
    dataset,
    otherClient,
  };
}
