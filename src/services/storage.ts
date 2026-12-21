import type { PersistedState } from '@/types/state';
import { parsePendingLocal, type PendingLocal } from '@/lib/cloud';
import { normalizeDataset } from '@/lib/dataset';
import { todayLocal } from '@/lib/date';
import { sealStateCredentials } from '@/lib/credentials';
import {
  attachSeedFirmAccess,
  backfillLegacyDataset,
  buildSeedBilling,
  buildSeedTickets,
  seedCaFirms,
} from './seed';

export const STATE_KEY = 'nexora.state.v1';

/** Marker for edits the cloud has not confirmed yet; read on boot before any remote replace. */
export const PENDING_KEY = 'nexora.cloud.pending.v1';

export type SaveResult = 'ok' | 'quota' | 'error';

/** Latest persisted shape. Anything outside 1..SUPPORTED_SCHEMA_VERSION is discarded. */
export const SUPPORTED_SCHEMA_VERSION = 10;

type RawState = Omit<Partial<PersistedState>, 'schemaVersion'> & { schemaVersion?: number };

/** Exported for the migration tests; `loadState` is the production entry point. */
/** Exported for the migration tests; production code goes through `loadState`. */
export function hydrate(parsed: RawState): PersistedState | null {
  const sourceVersion = parsed.schemaVersion;
  // Migration chain — every step is additive and idempotent:
  //   1..6  baseline tenancy, plans, settings and per-client datasets
  //   <7    backfillLegacyDataset: inventory masters, orders, audit, GSTR-2B, PDC cheque
  //   <8    CA firm access: attachSeedFirmAccess links seeded firms to client logins
  //   9     Tally-parity foundation: cost centres, budgets, fixed assets, TDS challans,
  //         interest schemes, F11 features, F12 config, period lock and the voucher
  //         lifecycle fields. No bespoke step is needed because normalizeDataset
  //         below runs on every dataset on every load and fills each new slice from
  //         its default (features/config/periodLock are merged key-by-key, so an
  //         older payload without them still hydrates complete).
  //   P-215 companyGroups is given an empty-list default instead of a numbered step: a
  //         state saved before the group screens simply starts with no groups, and the
  //         group screen offers to create one. No schema bump.
  //   10    J-3 credentials become digests. sealStateCredentials runs on every load and is
  //         idempotent, so an installation that has been storing issued passwords in clear
  //         text stops doing so the moment it is opened once — the plaintext is digested and
  //         then dropped from the object that is written back. The published demo passwords
  //         keep working because the seed digests use a salt derived from the login ID.
  if (
    typeof sourceVersion !== 'number' ||
    !Number.isInteger(sourceVersion) ||
    sourceVersion < 1 ||
    sourceVersion > SUPPORTED_SCHEMA_VERSION
  ) {
    return null;
  }
  if (
    !Array.isArray(parsed.clients) ||
    !Array.isArray(parsed.plans) ||
    !parsed.settings ||
    !parsed.erpData
  ) {
    return null;
  }

  const today = todayLocal();
  const caFirms = Array.isArray(parsed.caFirms) ? parsed.caFirms : seedCaFirms(today);
  const normalizedClients = parsed.clients.map((client) => {
    const base =
      typeof client.autoRenew === 'boolean' ? client : { ...client, autoRenew: false };
    return { ...base, users: Array.isArray(base.users) ? base.users : [] };
  });
  const clients =
    sourceVersion < 8 ? attachSeedFirmAccess(normalizedClients, caFirms, today) : normalizedClients;
  const billing = buildSeedBilling(clients, parsed.plans, today);
  const clientById = new Map(clients.map((client) => [client.id, client]));
  const erpData = Object.fromEntries(
    Object.entries(parsed.erpData).map(([clientId, dataset]) => {
      const normalized = normalizeDataset(dataset, today);
      const client = clientById.get(clientId);
      const migrated =
        sourceVersion < 7 && client
          ? backfillLegacyDataset(client, normalized, today)
          : normalized;
      return [clientId, migrated];
    }),
  );

  return sealStateCredentials({
    ...parsed,
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    clients,
    caFirms,
    companyGroups: Array.isArray(parsed.companyGroups) ? parsed.companyGroups : [],
    erpData,
    invoices: Array.isArray(parsed.invoices) ? parsed.invoices : billing.invoices,
    paymentMethods: Array.isArray(parsed.paymentMethods)
      ? parsed.paymentMethods
      : billing.paymentMethods,
    billingEvents: Array.isArray(parsed.billingEvents) ? parsed.billingEvents : billing.billingEvents,
    tickets: Array.isArray(parsed.tickets) ? parsed.tickets : buildSeedTickets(clients, today),
    reminderLogs: Array.isArray(parsed.reminderLogs) ? parsed.reminderLogs : [],
    rules: Array.isArray(parsed.rules) ? parsed.rules : [],
    erpSession: parsed.erpSession ?? null,
    adminSession: parsed.adminSession ?? null,
    caFirmSession: parsed.caFirmSession ?? null,
    impersonation: parsed.impersonation ?? null,
  } as PersistedState);
}

export function loadState(): PersistedState | null {
  try {
    const raw = window.localStorage.getItem(STATE_KEY);
    if (!raw) return null;
    return hydrate(JSON.parse(raw) as Partial<PersistedState> & { schemaVersion?: number });
  } catch {
    return null;
  }
}

export function saveState(state: PersistedState): SaveResult {
  try {
    window.localStorage.setItem(STATE_KEY, JSON.stringify(state));
    return 'ok';
  } catch (error) {
    if (
      error instanceof DOMException &&
      (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED')
    ) {
      return 'quota';
    }
    return 'error';
  }
}

export function clearState(): void {
  window.localStorage.removeItem(STATE_KEY);
}

export function loadPendingLocal(): PendingLocal | null {
  try {
    return parsePendingLocal(window.localStorage.getItem(PENDING_KEY));
  } catch {
    return null;
  }
}

/** Best effort: when the browser is out of space the local copy itself is the fallback. */
export function savePendingLocal(pending: PendingLocal): void {
  try {
    window.localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  } catch {
    // Storage is full; the pending copy still lives in memory for this session.
  }
}

export function clearPendingLocal(): void {
  try {
    window.localStorage.removeItem(PENDING_KEY);
  } catch {
    // Nothing to clear when storage is unreachable.
  }
}
