import type { CompanyStatus, ISODateTime, TenantClient } from '@/types/admin';

/**
 * P-008 (T0, UI-213) and P-197 (T1, UI-015) — the life of a company, which is a
 * different thing from its subscription. A paused workspace is a billing state
 * the CloudBills admin controls; a shut company is the owner closing the books for
 * the day (Tally's Alt+F4), and an archived company is one whose records are
 * kept for the statutory period but never worked in again.
 */
export type { CompanyStatus };

export function companyStatusOf(client: TenantClient): CompanyStatus {
  return client.companyStatus ?? 'active';
}

export type TransitionId = 'shut' | 'reopen' | 'archive' | 'restore';

export interface TransitionRule {
  id: TransitionId;
  label: string;
  /** The states the company may be in for this action to be offered. */
  from: CompanyStatus[];
  to: CompanyStatus;
  needsReason: boolean;
  /** Archiving is the one act the owner keeps for themselves (P-210). */
  ownerOnly: boolean;
  shortcut?: string;
  note: string;
  sourceRef: string;
}

export const COMPANY_TRANSITIONS: TransitionRule[] = [
  {
    id: 'shut',
    label: 'Shut company',
    from: ['active'],
    to: 'shut',
    needsReason: true,
    ownerOnly: false,
    shortcut: 'Alt+F4',
    note: 'Closes the day. The data stays, the ledgers stay and everything can be reopened — no voucher can be saved while the company is shut.',
    sourceRef: '§17.1 UI-015 / P-197',
  },
  {
    id: 'reopen',
    label: 'Reopen company',
    from: ['shut'],
    to: 'active',
    needsReason: false,
    ownerOnly: false,
    note: 'Brings the company back for the same operator set. The shut is kept in the audit trail, so the gap is visible.',
    sourceRef: '§17.1 / P-197',
  },
  {
    id: 'archive',
    label: 'Archive company',
    from: ['shut'],
    to: 'archived',
    needsReason: true,
    ownerOnly: true,
    note: 'The company leaves the picker and the books stop moving, but the records — vouchers, ledgers, audit — are kept for the retention period and stay exportable.',
    sourceRef: '§17.1 UI-213 / P-008',
  },
  {
    id: 'restore',
    label: 'Restore company',
    from: ['archived'],
    to: 'active',
    needsReason: false,
    ownerOnly: true,
    note: 'Reopens an archived company exactly as it was left. Nothing is recomputed and no voucher is rewritten.',
    sourceRef: '§17.1 UI-213 / P-008',
  },
];

export function transitionRule(id: TransitionId): TransitionRule {
  return COMPANY_TRANSITIONS.find((row) => row.id === id) ?? COMPANY_TRANSITIONS[0];
}

/** The actions this company can take right now, in the order the menu lists them. */
export function availableTransitions(client: TenantClient, isOwner = true): TransitionRule[] {
  const status = companyStatusOf(client);
  return COMPANY_TRANSITIONS.filter(
    (rule) => rule.from.includes(status) && (!rule.ownerOnly || isOwner),
  );
}

/**
 * Why a transition may not run, as plain sentences. An empty array means the
 * action is allowed and the caller may dispatch it.
 */
export function transitionProblem(
  client: TenantClient,
  id: TransitionId,
  options: { reason?: string; isOwner?: boolean; operatorName?: string } = {},
): string[] {
  const rule = transitionRule(id);
  const status = companyStatusOf(client);
  const problems: string[] = [];
  if (!rule.from.includes(status)) {
    problems.push(
      `${rule.label} needs the company ${rule.from.map((s) => `to be ${s}`).join(' or ')} — it is ${status} now.`,
    );
  }
  if (rule.ownerOnly && options.isOwner === false) {
    problems.push(
      `${rule.label} is the owner's decision${
        options.operatorName ? ` — ${options.operatorName} cannot take it` : ''
      }.`,
    );
  }
  if (rule.needsReason && !String(options.reason ?? '').trim()) {
    problems.push(`${rule.label} records a reason in the audit trail — a blank reason is refused.`);
  }
  return problems;
}

/** The one-line reason a save is refused while the company is shut (P-197). */
export function shutBlock(client: TenantClient): string | null {
  const status = companyStatusOf(client);
  if (status === 'shut') {
    return `This company is shut${client.shutReason ? ` — ${client.shutReason}` : ''}. Reopen it with Alt+F4 before posting anything.`;
  }
  if (status === 'archived') {
    return 'This company is archived. Its records are read-only — restore it before entering anything new.';
  }
  return null;
}

export function isWorkable(client: TenantClient): boolean {
  return companyStatusOf(client) === 'active';
}

/** How long the company has been shut, for the locked screen. */
export function shutSpan(shutAt: ISODateTime | undefined, now: ISODateTime): string {
  if (!shutAt) return 'the books are closed';
  const start = Date.parse(shutAt);
  const end = Date.parse(now);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return 'the books are closed';
  const minutes = Math.round((end - start) / 60000);
  if (minutes < 60) return `shut ${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `shut ${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `shut ${days} day${days === 1 ? '' : 's'} ago`;
}

/** The audit-trail sentence each transition writes (UI-213 wants the trail, not just the flag). */
export function transitionAudit(
  id: TransitionId,
  client: TenantClient,
  reason?: string,
): { title: string; label: string; detail: string } {
  const rule = transitionRule(id);
  return {
    title: rule.label,
    label: client.businessName,
    detail: `${companyStatusOf(client)} → ${rule.to}${reason?.trim() ? ` · ${reason.trim()}` : ''} · ${rule.sourceRef}`,
  };
}
