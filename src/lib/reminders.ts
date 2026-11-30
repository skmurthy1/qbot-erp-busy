import type {
  ISODate,
  NotificationSettings,
  PlanConfig,
  ReminderCandidate,
  ReminderLogEntry,
  ReminderRule,
  TenantClient,
} from '@/types/admin';
import { daysBetween, formatDate } from './date';
import { formatINR } from './money';
import {
  buildUpiLink,
  buildWaLink,
  interpolate,
  normalizeIndianMobile,
} from './whatsapp';

export function dueDateFor(client: TenantClient): ISODate | null {
  return client.trialEndsAt ?? client.nextDueDate;
}

export function periodKey(clientId: string, ruleId: string, dueDate: ISODate): string {
  return `${clientId}:${ruleId}:${dueDate}`;
}

export function reminderAmount(client: TenantClient, plan: PlanConfig): number {
  const fallback = client.billingCycle === 'yearly' ? plan.yearlyPrice : plan.monthlyPrice;
  return client.amountDue > 0 ? client.amountDue : fallback;
}

export interface ReminderContent {
  dueDate: ISODate;
  amount: number;
  phone: string;
  message: string;
  waUrl: string;
  upiUrl: string;
}

export function buildReminderContent(
  client: TenantClient,
  plan: PlanConfig,
  settings: NotificationSettings,
  templateBody: string,
  today: ISODate,
): ReminderContent {
  const dueDate = dueDateFor(client) ?? today;
  const amount = reminderAmount(client, plan);
  const upiUrl = buildUpiLink(
    settings.upiId,
    settings.payeeName,
    amount,
    `Nexora Books ${plan.name}`,
  );
  const message = interpolate(templateBody, {
    client_name: client.businessName,
    plan_name: plan.name,
    due_date: formatDate(dueDate),
    amount: formatINR(amount),
    payment_link: upiUrl,
  });
  const phone = normalizeIndianMobile(client.mobile) ?? '';
  return {
    dueDate,
    amount,
    phone,
    message,
    waUrl: phone ? buildWaLink(phone, message) : '',
    upiUrl,
  };
}

export function evaluateReminders(
  clients: TenantClient[],
  plans: PlanConfig[],
  rules: ReminderRule[],
  templateBody: string,
  settings: NotificationSettings,
  today: ISODate,
  logs: ReminderLogEntry[],
): ReminderCandidate[] {
  if (!settings.autoReminders) return [];

  const sent = new Set(logs.map((entry) => entry.periodKey));
  const candidates: ReminderCandidate[] = [];

  for (const client of clients) {
    if (!client.isActive) continue;
    const dueDate = dueDateFor(client);
    if (!dueDate) continue;

    const plan = plans.find((entry) => entry.tier === client.planTier);
    if (!plan) continue;

    const offset = daysBetween(today, dueDate);
    for (const rule of rules) {
      if (!rule.enabled || rule.offsetDays !== offset) continue;

      const key = periodKey(client.id, rule.id, dueDate);
      if (sent.has(key)) continue;

      const content = buildReminderContent(client, plan, settings, templateBody, today);
      if (!content.phone) continue;

      candidates.push({
        client,
        plan,
        rule,
        periodKey: key,
        ...content,
      });
    }
  }

  return candidates.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

export function buildManualReminder(
  client: TenantClient,
  plan: PlanConfig,
  settings: NotificationSettings,
  templateBody: string,
  today: ISODate,
): ReminderCandidate {
  const content = buildReminderContent(client, plan, settings, templateBody, today);
  const rule: ReminderRule = {
    id: 'manual',
    offsetDays: 0,
    label: 'Manual reminder',
    enabled: true,
  };
  return {
    client,
    plan,
    rule,
    periodKey: periodKey(client.id, rule.id, content.dueDate),
    ...content,
  };
}
