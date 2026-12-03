import { describe, expect, it } from 'vitest';
import { createBackup, readBackupFile } from '@/lib/backup';
import { normalizeDataset } from '@/lib/dataset';
import { datasetForRestore } from '@/lib/restore';
import { backfillLegacyDataset, createSeedState } from '@/services/seed';
import type { ISODate } from '@/types/admin';

const TODAY: ISODate = '2026-11-17';
const NOW = '2026-11-17T09:00:00.000Z';

const seed = createSeedState(TODAY);
const client = seed.clients[0]!;
const plan = seed.plans.find((entry) => entry.tier === client.planTier) ?? seed.plans[0]!;
const seedDataset = seed.erpData[client.id]!;
// Strip seeded cheques so the backfill's own cheque is the only one that can appear.
const dataset = {
  ...seedDataset,
  vouchers: seedDataset.vouchers.map((voucher) => ({ ...voucher, cheque: undefined })),
};

describe('datasetForRestore', () => {
  it('restores a verified backup exactly, without the legacy sample backfill', () => {
    const check = readBackupFile(JSON.stringify(createBackup(client, plan, dataset, NOW)));
    expect(check.verdict).toBe('verified');
    const restored = datasetForRestore(client, check.dataset!, check.verdict, TODAY);
    expect(restored).toEqual(normalizeDataset(dataset, TODAY));
    expect(restored.vouchers.length).toBe(dataset.vouchers.length);
    expect(restored.vouchers.some((voucher) => voucher.cheque)).toBe(false);
  });

  it('keeps the backfill for a pre-manifest file', () => {
    const check = readBackupFile(JSON.stringify(dataset));
    expect(check.verdict).toBe('legacy');
    const restored = datasetForRestore(client, check.dataset!, check.verdict, TODAY);
    expect(restored).toEqual(backfillLegacyDataset(client, normalizeDataset(dataset, TODAY), TODAY));
    expect(dataset.vouchers.some((voucher) => voucher.cheque)).toBe(false);
    expect(restored.vouchers.some((voucher) => voucher.cheque)).toBe(true);
  });
});
