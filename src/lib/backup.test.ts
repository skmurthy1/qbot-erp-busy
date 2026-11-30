import { describe, expect, it } from 'vitest';
import {
  BACKUP_FILE_VERSION,
  createBackup,
  digestDataset,
  readBackupFile,
  sha256Hex,
  stableStringify,
} from '@/lib/backup';
import { emptyDataset } from '@/lib/dataset';
import { createSeedState } from '@/services/seed';
import type { ErpDataset } from '@/types/erp';
import type { ISODate } from '@/types/admin';

/**
 * J-11 — the backup manifest.
 *
 * A backup is only a backup if restore can tell an untouched file from an edited one. These tests
 * pin the hash itself (against the published FIPS 180-4 vectors), the manifest's contents, and
 * every verdict `readBackupFile` can return.
 */

const TODAY: ISODate = '2026-11-17';
const NOW = '2026-11-17T09:00:00.000Z';

const seed = createSeedState(TODAY);
const client = seed.clients[0]!;
const plan = seed.plans.find((entry) => entry.tier === client.planTier) ?? seed.plans[0]!;

function books(): ErpDataset {
  return {
    ...emptyDataset(TODAY),
    accounts: [
      {
        id: 'acc-cash',
        name: 'Cash',
        group: 'cash',
        openingBalance: 100000,
        openingType: 'dr',
      },
    ],
    vouchers: [],
    ledgers: [],
    stockItems: [],
  } as ErpDataset;
}

describe('sha256Hex', () => {
  it('matches the published test vectors', () => {
    expect(sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });

  it('pins the known 1,000,000 × "a" digest, so padding across many blocks is proven', () => {
    expect(sha256Hex('a'.repeat(1000000))).toBe(
      'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0',
    );
  });

  it('hashes non-ASCII text by its UTF-8 bytes, not its code units', () => {
    expect(sha256Hex('₹')).toBe(
      'd8c3e87cd7f5b7d388f9dc1e35ccee09640ef3dca63d449d9ef59fc323a87a20',
    );
  });
});

describe('stableStringify', () => {
  it('gives two objects with the same content the same text whatever the key order', () => {
    const left = { b: 1, a: { d: [3, 2], c: 'x' } };
    const right = { a: { c: 'x', d: [3, 2] }, b: 1 };
    expect(stableStringify(left)).toBe(stableStringify(right));
  });

  it('keeps array order, because a voucher list is a sequence', () => {
    expect(stableStringify([1, 2, 3])).not.toBe(stableStringify([3, 2, 1]));
  });
});

describe('a backup that describes itself', () => {
  const backup = createBackup(client, plan, books(), NOW);

  it('names the company, the plan and the file version', () => {
    expect(backup.product).toBe('Nexora Books');
    expect(backup.kind).toBe('workspace-backup');
    expect(backup.fileVersion).toBe(BACKUP_FILE_VERSION);
    expect(backup.client.businessName).toBe(client.businessName);
    expect(backup.plan.name).toBe(plan.name);
    expect(backup.exportedAt).toBe(NOW);
  });

  it('lists every dataset table with its row count', () => {
    const accounts = backup.tables.find((table) => table.name === 'accounts');
    expect(accounts?.rows).toBe(1);
    expect(backup.tables.map((table) => table.name)).toEqual(
      [...backup.tables.map((table) => table.name)].sort(),
    );
    expect(backup.totalRows).toBe(
      backup.tables.reduce((sum, table) => sum + table.rows, 0),
    );
  });

  it('carries the SHA-256 of the dataset it carries', () => {
    expect(backup.hash.algorithm).toBe('sha-256');
    expect(backup.hash.value).toBe(digestDataset(backup.dataset).hash);
    expect(backup.bytes).toBeGreaterThan(0);
  });
});

describe('restore verification', () => {
  const backup = createBackup(client, plan, books(), NOW);
  const text = JSON.stringify(backup, null, 2);

  it('accepts the file this app just wrote', () => {
    const check = readBackupFile(text);
    expect(check.verdict).toBe('verified');
    expect(check.dataset?.accounts).toHaveLength(1);
    expect(check.reason).toContain(backup.hash.value.slice(0, 16));
  });

  it('refuses a file whose vouchers were edited, and names both hashes', () => {
    const edited = JSON.parse(text) as typeof backup;
    edited.dataset.ledgers.push({
      id: 'led-1',
      clientId: client.id,
      date: TODAY,
      voucherId: 'v-1',
      voucherNumber: 'RCP/1',
      ledgerName: 'Cash',
      group: 'cash',
      debit: 500,
      credit: 0,
      narration: 'slipped in after export',
    });
    const check = readBackupFile(JSON.stringify(edited));
    expect(check.verdict).toBe('tampered');
    expect(check.reason).toMatch(/hash does not match|ledgers now holds/);
    expect(check.reason).toContain(backup.hash.value.slice(0, 16));
  });

  it('refuses a file edited in a way that keeps the hash but changes the row counts', () => {
    // A hand-edited manifest that rewrites the hash to match a doctored dataset still has to
    // agree with its own table of contents.
    const doctored = JSON.parse(text) as typeof backup;
    doctored.dataset.vouchers.push({} as never);
    doctored.hash.value = digestDataset(doctored.dataset).hash;
    const check = readBackupFile(JSON.stringify(doctored));
    expect(check.verdict).toBe('tampered');
    expect(check.reason).toContain('"vouchers" now holds 1 rows, not 0');
  });

  it('refuses a truncated file even when the hash line survives', () => {
    const cropped = JSON.parse(text) as typeof backup;
    cropped.bytes = cropped.bytes - 10;
    const check = readBackupFile(JSON.stringify(cropped));
    expect(check.verdict).toBe('tampered');
    expect(check.reason).toContain('bytes');
  });

  it('restores a pre-manifest backup but says it cannot be proven intact', () => {
    const legacy = JSON.stringify({ product: 'Nexora Books', schemaVersion: 3, dataset: books() });
    const check = readBackupFile(legacy);
    expect(check.verdict).toBe('legacy');
    expect(check.reason).toContain('predates the manifest');
    expect(check.dataset?.accounts).toHaveLength(1);
  });

  it('accepts a bare dataset, which is what the admin client export writes', () => {
    const check = readBackupFile(JSON.stringify(books()));
    expect(check.verdict).toBe('legacy');
    expect(check.dataset).toBeDefined();
  });

  it('rejects JSON that has no books in it', () => {
    expect(readBackupFile('{"hello":true}').verdict).toBe('invalid');
    expect(readBackupFile('not json at all').verdict).toBe('invalid');
  });

  it('notices when the backup belongs to a different workspace', () => {
    const other = createBackup({ ...client, id: 'another-client' }, plan, books(), NOW);
    const check = readBackupFile(JSON.stringify(other));
    expect(check.verdict).toBe('verified');
    expect(check.otherClient).toBe('another-client');
    expect(check.otherClient).not.toBe(client.id);
  });
});
