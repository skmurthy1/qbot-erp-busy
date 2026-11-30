// INSERT-only, hash-chained audit trail (blueprint ch45 — Companies (Accounts)
// Amendment Rules 2021 Rule 3(1)(d) lite): every write records who did what, and
// each row commits to the previous row's hash so tampering is detectable.
import { createHash } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { auditEvents } from '@/db/schema';
import { nowISO } from '@/lib/domain/date';

export interface AuditInput {
  clientFirmId?: number | null;
  actorUserId?: number | null;
  actorName: string;
  actorRole: string;
  action: string;
  entityType?: string;
  entityId?: string | number;
  detail?: Record<string, unknown>;
}

export function recordAudit(input: AuditInput): void {
  const [previous] = db
    .select({ hash: auditEvents.hash })
    .from(auditEvents)
    .orderBy(desc(auditEvents.id))
    .limit(1)
    .all();
  const prevHash = previous?.hash ?? 'GENESIS';
  const payload = JSON.stringify({
    clientFirmId: input.clientFirmId ?? null,
    actorUserId: input.actorUserId ?? null,
    actorName: input.actorName,
    actorRole: input.actorRole,
    action: input.action,
    entityType: input.entityType ?? null,
    entityId: input.entityId != null ? String(input.entityId) : null,
    detail: input.detail ?? null,
    at: nowISO(),
  });
  const hash = createHash('sha256').update(`${prevHash}:${payload}`).digest('hex');
  db.insert(auditEvents)
    .values({
      clientFirmId: input.clientFirmId ?? null,
      actorUserId: input.actorUserId ?? null,
      actorName: input.actorName,
      actorRole: input.actorRole,
      action: input.action,
      entityType: input.entityType ?? null,
      entityId: input.entityId != null ? String(input.entityId) : null,
      detail: payload,
      prevHash,
      hash,
      createdAt: nowISO(),
    })
    .run();
}

/** Walks the chain from the genesis row and reports how many rows were recomputed
 *  plus the first broken link, if any. Verifying the whole trail (not just the page
 *  on screen) is the point: a gap anywhere in history has to show up. */
export function verifyAuditChain(limit = 50_000): {
  ok: boolean;
  brokenAtId: number | null;
  checked: number;
  truncated: boolean;
} {
  const rows = db.select().from(auditEvents).orderBy(auditEvents.id).limit(limit + 1).all();
  let prevHash = 'GENESIS';
  for (const [index, row] of rows.entries()) {
    if (index === limit) return { ok: true, brokenAtId: null, checked: limit, truncated: true };
    if (row.prevHash !== prevHash) return { ok: false, brokenAtId: row.id, checked: index + 1, truncated: false };
    const recomputed = createHash('sha256').update(`${row.prevHash}:${row.detail}`).digest('hex');
    if (recomputed !== row.hash) return { ok: false, brokenAtId: row.id, checked: index + 1, truncated: false };
    prevHash = row.hash;
  }
  return { ok: true, brokenAtId: null, checked: rows.length, truncated: false };
}

export function auditCount(clientFirmId?: number): number {
  const rows = clientFirmId
    ? db
        .select({ id: auditEvents.id })
        .from(auditEvents)
        .where(eq(auditEvents.clientFirmId, clientFirmId))
        .all()
    : db.select({ id: auditEvents.id }).from(auditEvents).all();
  return rows.length;
}
