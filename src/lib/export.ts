import type { ISODate } from '@/types/admin';
import type { PersistedState } from '@/types/state';
import { normalizeDataset } from './dataset';
import { slugify } from './id';

export function buildClientExport(state: PersistedState, clientId: string) {
  const client = state.clients.find((entry) => entry.id === clientId) ?? null;
  const plan = client
    ? (state.plans.find((entry) => entry.tier === client.planTier) ?? null)
    : null;
  const dataset = normalizeDataset(state.erpData[clientId]);

  return {
    product: 'Nexora Books',
    exportedAt: new Date().toISOString(),
    client,
    plan,
    dataset,
  };
}

export function suggestExportFilename(businessName: string, today: ISODate): string {
  return `nexora-${slugify(businessName) || 'client'}-${today}.json`;
}
