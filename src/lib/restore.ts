import type { BackupVerdict } from '@/lib/backup';
import { normalizeDataset } from '@/lib/dataset';
import { backfillLegacyDataset } from '@/services/seed';
import type { ISODate, TenantClient } from '@/types/admin';
import type { ErpDataset } from '@/types/erp';

/**
 * J-11 — a verified backup is restored exactly as it was exported. The legacy backfill exists to
 * make pre-manifest admin exports usable (schema <7 had no inventory, orders or GSTR-2B slices),
 * but it also invents sample records — including a post-dated cheque receipt — so applying it to a
 * current backup would add vouchers and ledger entries the file never held.
 */
export function datasetForRestore(
  client: TenantClient,
  dataset: ErpDataset,
  verdict: BackupVerdict,
  today: ISODate,
): ErpDataset {
  const normalized = normalizeDataset(dataset, today);
  return verdict === 'legacy' ? backfillLegacyDataset(client, normalized, today) : normalized;
}
