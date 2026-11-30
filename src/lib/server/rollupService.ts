// The CA-console roll-up (blueprint §6.3 F-10, behaviour contract): one read that
// answers "where does every client stand this period" instead of fourteen correlated
// subqueries per row. Columns come from grouped SQL over the live tables — the same
// postings the reports screens sum, so a grid figure and a report figure cannot
// disagree — and the derived columns (books status, return status) are decided here
// so the screen stays presentation.
import { and, asc, desc, eq, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  auditEvents,
  clientFirms,
  companyPins,
  ledgers,
  postings,
  returnFilings,
  returnSnapshots,
  sessions,
  users,
  vouchers,
} from '@/db/schema';
import { todayLocal } from '@/lib/domain/date';
import { round2 } from '@/lib/domain/money';
import { dueDate, periodBounds } from '@/lib/domain/gstFiling';

/** §6.3 column 6: a company is current when its last posting is within this many
 *  days of the period end. Practices change it; 7 is the Tally-office default. */
export const BOOKS_LAG_DAYS = 7;
/** Past this many days behind the period end the books are not merely behind, they
 *  are stale — the row that has to be chased before the filing season. */
export const BOOKS_STALE_DAYS = 30;

export type BooksStatus = 'current' | 'behind' | 'stale' | 'locked' | 'never';

export const BOOKS_STATUS_LABEL: Record<BooksStatus, string> = {
  current: 'Current',
  behind: 'Behind',
  stale: 'Stale',
  locked: 'Locked',
  never: 'No entries',
};

export type ReturnCellStatus = 'filed' | 'reopened' | 'exported' | 'overdue' | 'not_started';

export interface ReturnCell {
  status: ReturnCellStatus;
  label: string;
  arn: string | null;
  due: string;
  liability: number;
}

export interface CompanyRollupRow {
  firmId: number;
  code: string;
  name: string;
  gstin: string | null;
  stateCode: string;
  isUtgst: boolean;
  isActive: boolean;
  booksBeginFrom: string;
  ownerName: string | null;
  ownerEmail: string | null;
  userCount: number;
  activeUserCount: number;
  lastLoginAt: string | null;
  lastEntryDate: string | null;
  vouchersInPeriod: number;
  salesInPeriod: number;
  receivables: number;
  gstr1: ReturnCell;
  gstr3b: ReturnCell;
  taxPayable: number;
  booksStatus: BooksStatus;
  daysSinceEntry: number | null;
  pinned: boolean;
}

export interface RollupTotals {
  companies: number;
  current: number;
  behind: number;
  stale: number;
  never: number;
  vouchersInPeriod: number;
  salesInPeriod: number;
  receivables: number;
  taxPayable: number;
  gstr1Filed: number;
  gstr3bFiled: number;
}

export interface RollupResult {
  period: string;
  from: string;
  to: string;
  rows: CompanyRollupRow[];
  totals: RollupTotals;
}

/** The month the portfolio is judged on: the last complete calendar month, which
 *  is the one whose returns are due or overdue right now. */
export function defaultReturnPeriod(today = todayLocal()): string {
  const [year, month] = today.split('-').map(Number);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}

function classifyBooks(
  isActive: boolean,
  lastEntryDate: string | null,
  periodEnd: string,
  today: string,
): { status: BooksStatus; days: number | null } {
  if (!isActive) return { status: 'locked', days: null };
  if (!lastEntryDate) return { status: 'never', days: null };
  // A future period must not make an idle company look current, and a company whose
  // last entry is *after* the period end is by definition up to date.
  const reference = periodEnd < today ? periodEnd : today;
  const days = Math.round(
    (Date.parse(`${reference}T00:00:00Z`) - Date.parse(`${lastEntryDate}T00:00:00Z`)) / 86_400_000,
  );
  if (days <= BOOKS_LAG_DAYS) return { status: 'current', days: Math.max(0, days) };
  if (days <= BOOKS_STALE_DAYS) return { status: 'behind', days };
  return { status: 'stale', days };
}

function returnCell(
  form: 'gstr1' | 'gstr3b',
  period: string,
  dueDay: number,
  filed: Map<string, { arn: string; status: string; liability: number }>,
  exportedKeys: Set<string>,
  today: string,
): ReturnCell {
  const due = dueDate(period, dueDay);
  const row = filed.get(form);
  if (row) {
    if (row.status === 'reopened') {
      return { status: 'reopened', label: `Reopened · ${row.arn}`, arn: row.arn, due, liability: row.liability };
    }
    return { status: 'filed', label: `Filed · ${row.arn}`, arn: row.arn, due, liability: row.liability };
  }
  if (exportedKeys.has(form)) {
    return {
      status: 'exported',
      label: due < today ? 'Exported · overdue' : 'Exported, not filed',
      arn: null,
      due,
      // No ARN yet, so nothing is owed on record: the payable column reads the
      // exported snapshot instead (see buildCompanyRollup).
      liability: 0,
    };
  }
  return {
    status: due < today ? 'overdue' : 'not_started',
    label: due < today ? 'Not filed · overdue' : 'Not started',
    arn: null,
    due,
    liability: 0,
  };
}

/**
 * Builds the F-10 grid for one CA firm. `period` is a `YYYY-MM` return period; the
 * voucher columns are scoped to it and the receivables are as at its last day, so
 * switching period only adds a predicate (§6.3 TC-022).
 */
export async function buildCompanyRollup(
  caFirmId: number,
  options: { period?: string; userId?: number; today?: string } = {},
): Promise<RollupResult> {
  const today = options.today ?? todayLocal();
  const period = options.period && /^\d{4}-(0[1-9]|1[0-2])$/.test(options.period)
    ? options.period
    : defaultReturnPeriod(today);
  const bounds = periodBounds(period);
  const from = bounds.from;
  const to = bounds.to;

  const firmRows = await db
    .select()
    .from(clientFirms)
    .where(eq(clientFirms.caFirmId, caFirmId))
    .orderBy(asc(clientFirms.name));
  const firmIds = firmRows.map((firm) => firm.id);
  if (firmIds.length === 0) {
    return { period, from, to, rows: [], totals: summariseRollup([]) };
  }

  const inFirms = inArray(clientFirms.id, firmIds);

  const [pinRows, userRows, voucherRows, debtorOpeningRows, debtorMoveRows, filingRows, snapshotRows] =
    await Promise.all([
      options.userId
        ? db
            .select({ clientFirmId: companyPins.clientFirmId })
            .from(companyPins)
            .where(and(eq(companyPins.userId, options.userId), inArray(companyPins.clientFirmId, firmIds)))
        : Promise.resolve([] as { clientFirmId: number }[]),

      db.select().from(users).where(eq(users.caFirmId, caFirmId)),

      db
        .select({
          firmId: vouchers.clientFirmId,
          lastEntryDate: sql<string>`max(${vouchers.date})`.mapWith(String),
          vouchersInPeriod:
            sql<number>`sum(case when ${vouchers.date} between ${from} and ${to} and ${vouchers.status} <> 'cancelled' then 1 else 0 end)`.mapWith(Number),
          salesGross:
            sql<number>`sum(case when ${vouchers.type} = 'sales' and ${vouchers.date} between ${from} and ${to} and ${vouchers.status} <> 'cancelled' then ${vouchers.total} else 0 end)`.mapWith(Number),
          salesReturns:
            sql<number>`sum(case when ${vouchers.type} = 'credit_note' and ${vouchers.date} between ${from} and ${to} and ${vouchers.status} <> 'cancelled' then ${vouchers.total} else 0 end)`.mapWith(Number),
        })
        .from(vouchers)
        .where(inArray(vouchers.clientFirmId, firmIds))
        .groupBy(vouchers.clientFirmId),

      db
        .select({
          firmId: ledgers.clientFirmId,
          opening:
            sql<number>`sum(case when ${ledgers.openingIsCredit} = 1 then -abs(${ledgers.openingBalance}) else abs(${ledgers.openingBalance}) end)`.mapWith(Number),
        })
        .from(ledgers)
        .where(and(inArray(ledgers.clientFirmId, firmIds), eq(ledgers.group, 'debtor')))
        .groupBy(ledgers.clientFirmId),

      db
        .select({
          firmId: postings.clientFirmId,
          moved: sql<number>`sum(${postings.debit}) - sum(${postings.credit})`.mapWith(Number),
        })
        .from(postings)
        .where(
          and(
            inArray(postings.clientFirmId, firmIds),
            eq(postings.ledgerGroup, 'debtor'),
            lte(postings.date, to),
          ),
        )
        .groupBy(postings.clientFirmId),

      db
        .select({
          firmId: returnFilings.clientFirmId,
          period: returnFilings.period,
          form: returnFilings.form,
          arn: returnFilings.arn,
          status: returnFilings.status,
          liability: returnFilings.liability,
          filedOn: returnFilings.filedOn,
        })
        .from(returnFilings)
        .where(and(inArray(returnFilings.clientFirmId, firmIds), eq(returnFilings.period, period))),

      db
        .select({
          firmId: returnSnapshots.clientFirmId,
          period: returnSnapshots.period,
          payable: returnSnapshots.payable,
        })
        .from(returnSnapshots)
        .where(and(inArray(returnSnapshots.clientFirmId, firmIds), eq(returnSnapshots.period, period))),
    ]);

  const pinned = new Set(pinRows.map((row) => row.clientFirmId));
  const voucherByFirm = new Map(voucherRows.map((row) => [row.firmId, row]));
  const openingByFirm = new Map(debtorOpeningRows.map((row) => [row.firmId, row.opening]));
  const movedByFirm = new Map(debtorMoveRows.map((row) => [row.firmId, row.moved]));

  const ownerByFirm = new Map<number, { name: string; email: string }>();
  const userCountByFirm = new Map<number, { total: number; active: number; lastLogin: string | null }>();
  for (const user of userRows) {
    const firmId = user.defaultClientFirmId;
    if (!firmId) continue;
    const counters = userCountByFirm.get(firmId) ?? { total: 0, active: 0, lastLogin: null };
    counters.total += 1;
    if (user.isActive === 1) counters.active += 1;
    if (user.lastLoginAt && (!counters.lastLogin || user.lastLoginAt > counters.lastLogin)) {
      counters.lastLogin = user.lastLoginAt;
    }
    userCountByFirm.set(firmId, counters);
    if (user.role === 'firm_owner' && user.isActive === 1 && !ownerByFirm.has(firmId)) {
      ownerByFirm.set(firmId, { name: user.name, email: user.email });
    }
  }

  const filedByFirm = new Map<number, Map<string, { arn: string; status: string; liability: number }>>();
  for (const row of filingRows) {
    const inner = filedByFirm.get(row.firmId) ?? new Map();
    inner.set(row.form, { arn: row.arn, status: row.status, liability: row.liability });
    filedByFirm.set(row.firmId, inner);
  }
  const exportedByFirm = new Map<number, Set<string>>();
  const payableByFirm = new Map<number, number>();
  for (const row of snapshotRows) {
    let forms = exportedByFirm.get(row.firmId);
    if (!forms) {
      forms = new Set<string>();
      exportedByFirm.set(row.firmId, forms);
    }
    // A snapshot is the whole bundle (GSTR-1 + 3B + HSN), so exporting it moves both
    // return rows to "exported, not filed" — which is exactly what F-10 wants to show.
    forms.add('gstr1');
    forms.add('gstr3b');
    if (row.payable > 0) payableByFirm.set(row.firmId, round2((payableByFirm.get(row.firmId) ?? 0) + row.payable));
  }

  const rows: CompanyRollupRow[] = firmRows.map((firm) => {
    const stats = voucherByFirm.get(firm.id);
    const lastEntryDate = stats?.lastEntryDate ?? null;
    const books = classifyBooks(firm.isActive === 1, lastEntryDate, to, today);
    const filed: Map<string, { arn: string; status: string; liability: number }> =
      filedByFirm.get(firm.id) ?? new Map();
    const exported = exportedByFirm.get(firm.id) ?? new Set<string>();
    const cell = (form: 'gstr1' | 'gstr3b', day: number): ReturnCell =>
      returnCell(form, period, day, filed, exported, today);
    const gstr3b = cell('gstr3b', 20);
    const counters = userCountByFirm.get(firm.id) ?? { total: 0, active: 0, lastLogin: null };

    return {
      firmId: firm.id,
      code: firm.code,
      name: firm.name,
      gstin: firm.gstin,
      stateCode: firm.stateCode,
      isUtgst: firm.isUtgst === 1,
      isActive: firm.isActive === 1,
      booksBeginFrom: firm.booksBeginFrom,
      ownerName: ownerByFirm.get(firm.id)?.name ?? null,
      ownerEmail: ownerByFirm.get(firm.id)?.email ?? null,
      userCount: counters.total,
      activeUserCount: counters.active,
      lastLoginAt: counters.lastLogin,
      lastEntryDate,
      vouchersInPeriod: stats?.vouchersInPeriod ?? 0,
      salesInPeriod: round2((stats?.salesGross ?? 0) - (stats?.salesReturns ?? 0)),
      receivables: round2((openingByFirm.get(firm.id) ?? 0) + (movedByFirm.get(firm.id) ?? 0)),
      gstr1: cell('gstr1', 11),
      gstr3b,
      // §6.3 column 13: the 3B figure is the cash out of the door. A filed ARN carries
      // the liability the CA recorded; before that the exported snapshot's payable is
      // the best number on the books.
      taxPayable: gstr3b.arn ? gstr3b.liability : (payableByFirm.get(firm.id) ?? 0),
      booksStatus: books.status,
      daysSinceEntry: books.days,
      pinned: pinned.has(firm.id),
    };
  });

  return { period, from, to, rows, totals: summariseRollup(rows) };
}

/** Header totals for the F-10 grid. The screen calls it again on the filtered
 *  subset, so "12 of 40 companies · ₹1.9 Cr sales" describes what is actually on
 *  screen rather than the whole practice. */
export function summariseRollup(rows: CompanyRollupRow[]): RollupTotals {
  return {
    companies: rows.length,
    current: rows.filter((r) => r.booksStatus === 'current').length,
    behind: rows.filter((r) => r.booksStatus === 'behind').length,
    stale: rows.filter((r) => r.booksStatus === 'stale').length,
    never: rows.filter((r) => r.booksStatus === 'never').length,
    vouchersInPeriod: rows.reduce((sum, r) => sum + r.vouchersInPeriod, 0),
    salesInPeriod: round2(rows.reduce((sum, r) => sum + r.salesInPeriod, 0)),
    receivables: round2(rows.reduce((sum, r) => sum + r.receivables, 0)),
    taxPayable: round2(rows.reduce((sum, r) => sum + r.taxPayable, 0)),
    gstr1Filed: rows.filter((r) => r.gstr1.status === 'filed').length,
    gstr3bFiled: rows.filter((r) => r.gstr3b.status === 'filed').length,
  };
}

export interface PinResult {
  pinned: boolean;
}

/** F-10 column 1. Idempotent toggle — the grid's star is a checkbox, not a workflow. */
export async function toggleCompanyPin(
  userId: number,
  caFirmId: number,
  clientFirmId: number,
): Promise<PinResult> {
  const [existing] = await db
    .select({ id: companyPins.id })
    .from(companyPins)
    .where(and(eq(companyPins.userId, userId), eq(companyPins.clientFirmId, clientFirmId)));
  if (existing) {
    await db.delete(companyPins).where(eq(companyPins.id, existing.id));
    return { pinned: false };
  }
  const [firm] = await db
    .select({ id: clientFirms.id })
    .from(clientFirms)
    .where(and(eq(clientFirms.id, clientFirmId), eq(clientFirms.caFirmId, caFirmId)));
  if (!firm) throw new Error('That client firm is not in your practice.');
  await db.insert(companyPins).values({
    caFirmId,
    userId,
    clientFirmId,
    createdAt: new Date().toISOString(),
  });
  return { pinned: true };
}

// ---------------------------------------------------------------------------
// R-031 — audit trail screen (who did what)
// ---------------------------------------------------------------------------

export interface AuditEventRow {
  id: number;
  firmName: string | null;
  clientFirmId: number | null;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  detail: string | null;
  createdAt: string;
}

export interface AuditQuery {
  caFirmId: number;
  firmId?: number | null;
  action?: string | null;
  actor?: string | null;
  from?: string | null;
  to?: string | null;
  limit?: number;
}

/** Tenant scope for the trail: an event is yours when it belongs to one of your
 *  client firms, or when the actor is one of your users (a CA-side login has no
 *  client firm id at all). */
function practiceScope(caFirmId: number) {
  return sql`(
    ${auditEvents.clientFirmId} in (select id from client_firms where ca_firm_id = ${caFirmId})
    or ${auditEvents.actorUserId} in (select id from users where ca_firm_id = ${caFirmId})
  )`;
}

export async function listAuditEvents(query: AuditQuery): Promise<AuditEventRow[]> {
  const limit = Math.min(Math.max(query.limit ?? 200, 1), 1000);
  const conditions = [practiceScope(query.caFirmId)];
  if (query.firmId) conditions.push(eq(auditEvents.clientFirmId, query.firmId));
  // Prefix match: 'voucher' catches voucher.create / .alter / .cancel, so the
  // screen's filter is one field instead of a list that drifts.
  if (query.action) conditions.push(sql`${auditEvents.action} like ${`${query.action}%`}`);
  if (query.actor) conditions.push(sql`${auditEvents.actorName} like ${`%${query.actor}%`}`);
  if (query.from) conditions.push(gte(auditEvents.createdAt, `${query.from}T00:00:00`));
  if (query.to) conditions.push(lte(auditEvents.createdAt, `${query.to}T23:59:59`));

  const rows = await db
    .select({
      id: auditEvents.id,
      clientFirmId: auditEvents.clientFirmId,
      actorName: auditEvents.actorName,
      actorRole: auditEvents.actorRole,
      action: auditEvents.action,
      entityType: auditEvents.entityType,
      entityId: auditEvents.entityId,
      detail: auditEvents.detail,
      createdAt: auditEvents.createdAt,
      firmName: clientFirms.name,
    })
    .from(auditEvents)
    .leftJoin(clientFirms, eq(clientFirms.id, auditEvents.clientFirmId))
    .where(and(...conditions))
    .orderBy(desc(auditEvents.id))
    .limit(limit);

  return rows.map((row) => ({ ...row, clientFirmId: row.clientFirmId ?? null, firmName: row.firmName ?? null }));
}

/** Distinct action prefixes, so the screen's filter is data-driven rather than a
 *  hard-coded list that drifts when a new write path is added. Same tenant scope as
 *  listAuditEvents(): a client user's posting is in the trail, so its action has to
 *  be offerable in the dropdown. */
export async function listAuditActions(caFirmId: number): Promise<string[]> {
  const rows = await db
    .select({ action: auditEvents.action })
    .from(auditEvents)
    .where(practiceScope(caFirmId))
    .groupBy(auditEvents.action)
    .orderBy(asc(auditEvents.action));
  return rows.map((row) => row.action);
}

// ---------------------------------------------------------------------------
// R-032 — users, last login, permission changes
// ---------------------------------------------------------------------------

export interface UserActivityRow {
  userId: number;
  name: string;
  email: string;
  role: string;
  firmName: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  daysSinceLogin: number | null;
  sessions: number;
  lastAction: string | null;
  lastActionAt: string | null;
  permissionChanges: number;
}

export async function listUserActivity(caFirmId: number, today = todayLocal()): Promise<UserActivityRow[]> {
  const userRows = await db
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      isActive: users.isActive,
      lastLoginAt: users.lastLoginAt,
      defaultClientFirmId: users.defaultClientFirmId,
      createdAt: users.createdAt,
      firmName: clientFirms.name,
    })
    .from(users)
    .leftJoin(clientFirms, eq(clientFirms.id, users.defaultClientFirmId))
    .where(eq(users.caFirmId, caFirmId))
    .orderBy(asc(users.name));

  const activity = await db
    .select({
      actorUserId: auditEvents.actorUserId,
      // The verb of the newest row, not the alphabetically last one: "what was this
      // person doing when we last saw them".
      lastAction: sql<string>`(
        select a2.action from audit_events a2
        where a2.actor_user_id = ${auditEvents.actorUserId}
        order by a2.id desc limit 1
      )`.mapWith(String),
      lastActionAt: sql<string>`max(${auditEvents.createdAt})`.mapWith(String),
      permissionChanges:
        sql<number>`sum(case when ${auditEvents.action} in ('user.create', 'user.password_reset') then 1 else 0 end)`.mapWith(Number),
    })
    .from(auditEvents)
    .where(isNotNull(auditEvents.actorUserId))
    .groupBy(auditEvents.actorUserId);
  const byActor = new Map(activity.map((row) => [row.actorUserId, row]));

  const sessionRows = await db
    .select({ userId: sessions.userId, count: sql<number>`count(*)`.mapWith(Number) })
    .from(sessions)
    .groupBy(sessions.userId);
  const sessionCount = new Map(sessionRows.map((row) => [row.userId, row.count]));

  return userRows.map((row) => {
    const trail = row.userId ? byActor.get(row.userId) : undefined;
    return {
      userId: row.userId,
      name: row.name,
      email: row.email,
      role: row.role,
      firmName: row.firmName ?? null,
      isActive: row.isActive === 1,
      lastLoginAt: row.lastLoginAt,
      daysSinceLogin: row.lastLoginAt
        ? Math.round(
            (Date.parse(`${today}T00:00:00Z`) - Date.parse(row.lastLoginAt.slice(0, 10) + 'T00:00:00Z')) /
              86_400_000,
          )
        : null,
      sessions: sessionCount.get(row.userId) ?? 0,
      lastAction: trail?.lastAction ?? null,
      lastActionAt: trail?.lastActionAt ?? null,
      permissionChanges: trail?.permissionChanges ?? 0,
    };
  });
}

export function booksStatusSummary(rows: CompanyRollupRow[]): string {
  const counts = new Map<BooksStatus, number>();
  for (const row of rows) counts.set(row.booksStatus, (counts.get(row.booksStatus) ?? 0) + 1);
  return (['current', 'behind', 'stale', 'never', 'locked'] as BooksStatus[])
    .filter((status) => counts.get(status))
    .map((status) => `${BOOKS_STATUS_LABEL[status]} ${counts.get(status)}`)
    .join(' · ');
}

