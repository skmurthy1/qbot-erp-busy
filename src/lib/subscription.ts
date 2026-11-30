import type { ISODate, NotificationSettings, SubscriptionStatus, TenantClient } from '@/types/admin';
import { daysBetween } from './date';

export function daysRemaining(due: ISODate | null, today: ISODate): number | null {
  if (!due) return null;
  return daysBetween(today, due);
}

export function trialDaysLeft(client: TenantClient, today: ISODate): number | null {
  if (!client.trialEndsAt) return null;
  return daysBetween(today, client.trialEndsAt);
}

export function deriveStatus(client: TenantClient, today: ISODate): SubscriptionStatus {
  if (!client.isActive) return 'deactivated';
  if (client.paymentPending) return 'payment_pending';

  if (client.trialEndsAt) {
    const left = daysBetween(today, client.trialEndsAt);
    if (left < 0) return 'expired';
    if (left <= 3) return 'expiring';
    return 'trial';
  }

  if (client.nextDueDate) {
    const left = daysBetween(today, client.nextDueDate);
    if (left < 0) return 'expired';
    if (left <= 3) return 'expiring';
  }

  return 'active';
}

export function expiryDateFor(client: TenantClient): ISODate | null {
  return client.trialEndsAt ?? client.nextDueDate;
}

export function autoDeactivate(
  clients: TenantClient[],
  settings: NotificationSettings,
  today: ISODate,
): { clients: TenantClient[]; deactivatedIds: string[] } {
  const deactivatedIds: string[] = [];

  const next = clients.map((client) => {
    if (!client.isActive || client.paymentPending) return client;

    const expiry = expiryDateFor(client);
    if (!expiry) return client;

    const enabled = client.trialEndsAt
      ? settings.autoTrialExpiry
      : settings.autoDeactivateExpired;
    if (!enabled) return client;

    const overdueBy = daysBetween(expiry, today);
    if (overdueBy <= settings.gracePeriodDays) return client;

    deactivatedIds.push(client.id);
    return { ...client, isActive: false };
  });

  return { clients: next, deactivatedIds };
}
