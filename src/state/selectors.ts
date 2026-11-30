import type {
  ISODate,
  PlanConfig,
  ReminderCandidate,
  SubscriptionStatus,
  TenantClient,
} from '@/types/admin';
import type { ErpDataset } from '@/types/erp';
import type { PersistedState } from '@/types/state';
import { daysBetween, todayLocal } from '@/lib/date';
import { normalizeDataset } from '@/lib/dataset';
import { round2, setMoneyBase } from '@/lib/money';
import { evaluateReminders } from '@/lib/reminders';
import { deriveStatus, expiryDateFor } from '@/lib/subscription';

export function datasetFor(state: PersistedState, clientId: string): ErpDataset {
  const dataset = normalizeDataset(state.erpData[clientId]);
  // P-007 — every amount on the screens is formatted in the company's own base currency and at
  // its own decimal policy, so the formatter is installed here, before the screen reads it.
  setMoneyBase(dataset.config.baseCurrency, dataset.config.amountDecimals);
  return dataset;
}

export function statsFor(
  state: PersistedState,
  clientId: string,
): { vouchers: number; ledgers: number; sizeKb: number } {
  const dataset = datasetFor(state, clientId);
  const bytes = JSON.stringify(dataset).length;
  return {
    vouchers: dataset.vouchers.length,
    ledgers: dataset.ledgers.length,
    sizeKb: Math.round((bytes / 1024) * 10) / 10,
  };
}

export function planFor(state: PersistedState, client: TenantClient): PlanConfig {
  return state.plans.find((plan) => plan.tier === client.planTier) ?? state.plans[0];
}

export function planPrice(plan: PlanConfig, cycle: 'monthly' | 'yearly'): number {
  return cycle === 'yearly' ? plan.yearlyPrice : plan.monthlyPrice;
}

export function findClientByMobile(
  state: PersistedState,
  mobile: string,
): TenantClient | undefined {
  return state.clients.find((client) => client.mobile === mobile);
}

export function findClient(state: PersistedState, clientId: string): TenantClient | undefined {
  return state.clients.find((client) => client.id === clientId);
}

export function statusCounts(
  clients: TenantClient[],
  today: ISODate,
): Record<SubscriptionStatus, number> {
  const counts: Record<SubscriptionStatus, number> = {
    active: 0,
    trial: 0,
    expiring: 0,
    expired: 0,
    payment_pending: 0,
    deactivated: 0,
  };
  for (const client of clients) {
    counts[deriveStatus(client, today)] += 1;
  }
  return counts;
}

export function mrr(state: PersistedState): number {
  return round2(
    state.clients
      .filter((client) => client.isActive)
      .reduce((sum, client) => {
        const plan = planFor(state, client);
        return sum + (client.billingCycle === 'yearly' ? plan.yearlyPrice / 12 : plan.monthlyPrice);
      }, 0),
  );
}

export function kpis(state: PersistedState, today: ISODate) {
  const activeClients = state.clients.filter((client) => client.isActive).length;
  let dueSoon = 0;
  let outstanding = 0;

  for (const client of state.clients) {
    if (!client.isActive) continue;
    const status = deriveStatus(client, today);
    const expiry = expiryDateFor(client);
    if (expiry && !client.paymentPending) {
      const left = daysBetween(today, expiry);
      if (left >= 0 && left <= 7) dueSoon += 1;
    }
    if (client.paymentPending || status === 'expired' || status === 'expiring') {
      outstanding += client.amountDue;
    }
  }

  return {
    activeClients,
    mrr: mrr(state),
    dueSoon,
    outstanding: round2(outstanding),
  };
}

export function reminderCandidates(
  state: PersistedState,
  today: ISODate = todayLocal(),
): ReminderCandidate[] {
  return evaluateReminders(
    state.clients,
    state.plans,
    state.rules,
    state.template.body,
    state.settings,
    today,
    state.reminderLogs,
  );
}

export function currentClient(state: PersistedState): TenantClient | undefined {
  if (!state.erpSession) return undefined;
  return findClient(state, state.erpSession.clientId);
}
