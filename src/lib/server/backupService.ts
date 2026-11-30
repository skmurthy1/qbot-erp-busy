// Backup bundles (blueprint ch42): one mechanism for export and restore.
// The bundle is a JSON document — manifest (firm snapshot, per-table counts,
// sha256 of the payload) + full table payload. Restore creates a NEW client
// firm under the same CA firm and remaps every foreign key; the restore is
// aborted if the restored postings do not balance.
import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  accountGroups,
  clientFirms,
  items,
  ledgers,
  postings,
  units,
  voucherLines,
  voucherSeries,
  vouchers,
} from '@/db/schema';
import { nowISO, todayLocal } from '@/lib/domain/date';
import { recordAudit } from './audit';

const BUNDLE_KIND = 'nexora-books-backup';
const BUNDLE_VERSION = 1;

export class BackupError extends Error {}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export interface BackupManifest {
  kind: string;
  bundleVersion: number;
  schema: 'r1';
  exportedAt: string;
  firm: {
    name: string;
    code: string;
    gstin: string | null;
    pan: string | null;
    stateCode: string;
    isUtgst: number;
    booksBeginFrom: string;
    registrationType: string;
    address: string | null;
    email: string | null;
    phone: string | null;
  };
  counts: Record<string, number>;
  payloadHash: string;
}

/** Export one client firm as a restorable JSON bundle (string). */
export async function exportBundle(clientFirmId: number): Promise<string> {
  const [firm] = await db.select().from(clientFirms).where(eq(clientFirms.id, clientFirmId));
  if (!firm) throw new BackupError('Client firm not found');

  const data = {
    accountGroups: await db.select().from(accountGroups).where(eq(accountGroups.clientFirmId, clientFirmId)),
    ledgers: await db.select().from(ledgers).where(eq(ledgers.clientFirmId, clientFirmId)),
    units: await db.select().from(units).where(eq(units.clientFirmId, clientFirmId)),
    items: await db.select().from(items).where(eq(items.clientFirmId, clientFirmId)),
    vouchers: await db.select().from(vouchers).where(eq(vouchers.clientFirmId, clientFirmId)),
    voucherLines: await db.select().from(voucherLines).innerJoin(vouchers, eq(vouchers.id, voucherLines.voucherId)).where(eq(vouchers.clientFirmId, clientFirmId)),
    postings: await db.select().from(postings).where(eq(postings.clientFirmId, clientFirmId)),
    voucherSeries: await db.select().from(voucherSeries).where(eq(voucherSeries.clientFirmId, clientFirmId)),
  };

  const counts = {
    accountGroups: data.accountGroups.length,
    ledgers: data.ledgers.length,
    units: data.units.length,
    items: data.items.length,
    vouchers: data.vouchers.length,
    voucherLines: data.voucherLines.length,
    postings: data.postings.length,
    voucherSeries: data.voucherSeries.length,
  };

  const manifest: BackupManifest = {
    kind: BUNDLE_KIND,
    bundleVersion: BUNDLE_VERSION,
    schema: 'r1',
    exportedAt: nowISO(),
    firm: {
      name: firm.name,
      code: firm.code,
      gstin: firm.gstin,
      pan: firm.pan,
      stateCode: firm.stateCode,
      isUtgst: firm.isUtgst,
      booksBeginFrom: firm.booksBeginFrom,
      registrationType: firm.registrationType,
      address: firm.address,
      email: firm.email,
      phone: firm.phone,
    },
    counts,
    payloadHash: sha256(JSON.stringify(data)),
  };
  return JSON.stringify({ manifest, data });
}

async function uniqueRestoredCode(baseCode: string): Promise<string> {
  for (let n = 1; n < 100; n += 1) {
    const candidate = n === 1 ? `${baseCode}-restored` : `${baseCode}-restored-${n}`;
    const [existing] = await db
      .select({ id: clientFirms.id })
      .from(clientFirms)
      .where(eq(clientFirms.code, candidate));
    if (!existing) return candidate;
  }
  throw new BackupError('Could not allocate a unique firm code for the restored copy');
}

export interface RestoreResult {
  firmId: number;
  code: string;
  name: string;
  counts: Record<string, number>;
  balanced: boolean;
}

/** Restore a bundle into a NEW client firm under `caFirmId`. Ids inside the
 *  bundle are remapped; nothing outside the new firm is touched. better-sqlite3
 *  transactions are synchronous, so the callback uses .run()/.get()/.all() —
 *  awaited builders inside a transaction reject with "Transaction function
 *  cannot return a promise". */
export async function restoreBundle(
  caFirmId: number,
  raw: string,
  actor: { userId: number | null; name: string; role: string },
): Promise<RestoreResult> {
  let parsed: { manifest?: BackupManifest; data?: Record<string, unknown[]> };
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BackupError('The file is not valid JSON');
  }
  const manifest = parsed.manifest;
  const data = parsed.data;
  if (!manifest || manifest.kind !== BUNDLE_KIND) {
    throw new BackupError('This file is not a Nexora Books backup bundle');
  }
  if (!data) {
    throw new BackupError('Backup bundle has no payload');
  }
  if (manifest.bundleVersion !== BUNDLE_VERSION || manifest.schema !== 'r1') {
    throw new BackupError(`Bundle version ${manifest.bundleVersion}/${manifest.schema} is not supported`);
  }
  if (sha256(JSON.stringify(data)) !== manifest.payloadHash) {
    throw new BackupError('Checksum mismatch — the bundle is corrupt or was edited after export');
  }

  const groups = data.accountGroups as (typeof accountGroups.$inferSelect)[];
  const ledgerRows = data.ledgers as (typeof ledgers.$inferSelect)[];
  const unitRows = data.units as (typeof units.$inferSelect)[];
  const itemRows = data.items as (typeof items.$inferSelect)[];
  const voucherRows = data.vouchers as (typeof vouchers.$inferSelect)[];
  const lineRows = data.voucherLines as { voucher_lines: (typeof voucherLines.$inferSelect) }[];
  const postingRows = data.postings as (typeof postings.$inferSelect)[];
  const seriesRows = data.voucherSeries as (typeof voucherSeries.$inferSelect)[];

  const newCode = await uniqueRestoredCode(manifest.firm.code);
  const newName = `${manifest.firm.name} (restored ${todayLocal()})`;

  const result = await db.transaction((tx) => {
    const firmMeta = tx
      .insert(clientFirms)
      .values({
        caFirmId,
        name: newName,
        code: newCode,
        gstin: manifest.firm.gstin,
        pan: manifest.firm.pan,
        stateCode: manifest.firm.stateCode,
        address: manifest.firm.address,
        email: manifest.firm.email,
        phone: manifest.firm.phone,
        registrationType: manifest.firm.registrationType,
        isUtgst: manifest.firm.isUtgst,
        booksBeginFrom: manifest.firm.booksBeginFrom,
        isActive: 1,
        createdAt: nowISO(),
      })
      .run();
    const firmId = Number(firmMeta.lastInsertRowid);

    const unitIdMap = new Map<number, number>();
    for (const unit of unitRows) {
      const meta = tx
        .insert(units)
        .values({ clientFirmId: firmId, name: unit.name, uqc: unit.uqc })
        .run();
      unitIdMap.set(unit.id, Number(meta.lastInsertRowid));
    }

    const groupIdMap = new Map<number, number>();
    for (const group of groups) {
      const meta = tx
        .insert(accountGroups)
        .values({ clientFirmId: firmId, name: group.name, group: group.group, isSystem: group.isSystem })
        .run();
      groupIdMap.set(group.id, Number(meta.lastInsertRowid));
    }

    const ledgerIdMap = new Map<number, number>();
    for (const ledger of ledgerRows) {
      const meta = tx
        .insert(ledgers)
        .values({
          clientFirmId: firmId,
          name: ledger.name,
          alias: ledger.alias,
          groupId: groupIdMap.get(ledger.groupId)!,
          group: ledger.group,
          openingBalance: ledger.openingBalance,
          openingIsCredit: ledger.openingIsCredit,
          gstin: ledger.gstin,
          stateCode: ledger.stateCode,
          registrationType: ledger.registrationType,
          isSystem: ledger.isSystem,
          isActive: ledger.isActive,
          createdAt: ledger.createdAt,
        })
        .run();
      ledgerIdMap.set(ledger.id, Number(meta.lastInsertRowid));
    }

    const itemIdMap = new Map<number, number>();
    for (const item of itemRows) {
      const meta = tx
        .insert(items)
        .values({
          clientFirmId: firmId,
          name: item.name,
          alias: item.alias,
          unitId: item.unitId ? (unitIdMap.get(item.unitId) ?? null) : null,
          hsn: item.hsn,
          gstRate: item.gstRate,
          cessRate: item.cessRate,
          taxability: item.taxability,
          openingQty: item.openingQty,
          openingRate: item.openingRate,
          reorderLevel: item.reorderLevel,
          godown: item.godown,
          isActive: item.isActive,
          createdAt: item.createdAt,
        })
        .run();
      itemIdMap.set(item.id, Number(meta.lastInsertRowid));
    }

    const voucherIdMap = new Map<number, number>();
    for (const voucher of voucherRows) {
      const meta = tx
        .insert(vouchers)
        .values({
          clientFirmId: firmId,
          type: voucher.type,
          number: voucher.number,
          date: voucher.date,
          fyLabel: voucher.fyLabel,
          refNumber: voucher.refNumber,
          partyLedgerId: voucher.partyLedgerId ? (ledgerIdMap.get(voucher.partyLedgerId) ?? null) : null,
          partyName: voucher.partyName,
          narration: voucher.narration,
          placeOfSupplyCode: voucher.placeOfSupplyCode,
          supplyType: voucher.supplyType,
          subtotal: voucher.subtotal,
          cgst: voucher.cgst,
          sgst: voucher.sgst,
          igst: voucher.igst,
          cess: voucher.cess,
          roundOff: voucher.roundOff,
          total: voucher.total,
          status: voucher.status,
          createdByUserId: null,
          createdAt: voucher.createdAt,
        })
        .run();
      voucherIdMap.set(voucher.id, Number(meta.lastInsertRowid));
    }

    for (const joined of lineRows) {
      const line = joined.voucher_lines;
      tx.insert(voucherLines)
        .values({
          voucherId: voucherIdMap.get(line.voucherId)!,
          seq: line.seq,
          itemId: line.itemId ? (itemIdMap.get(line.itemId) ?? null) : null,
          ledgerId: line.ledgerId ? (ledgerIdMap.get(line.ledgerId) ?? null) : null,
          ledgerName: line.ledgerName,
          description: line.description,
          quantity: line.quantity,
          unitId: line.unitId ? (unitIdMap.get(line.unitId) ?? null) : null,
          rate: line.rate,
          taxable: line.taxable,
          gstRate: line.gstRate,
          cessRate: line.cessRate,
          taxability: line.taxability,
          godown: line.godown,
          batchNumber: line.batchNumber,
          expDate: line.expDate,
          serialNumbers: line.serialNumbers,
        })
        .run();
    }

    for (const posting of postingRows) {
      tx.insert(postings)
        .values({
          voucherId: voucherIdMap.get(posting.voucherId)!,
          clientFirmId: firmId,
          date: posting.date,
          ledgerId: ledgerIdMap.get(posting.ledgerId)!,
          ledgerName: posting.ledgerName,
          ledgerGroup: posting.ledgerGroup,
          debit: posting.debit,
          credit: posting.credit,
          narration: posting.narration,
        })
        .run();
    }

    for (const series of seriesRows) {
      tx.insert(voucherSeries)
        .values({
          clientFirmId: firmId,
          type: series.type,
          fyLabel: series.fyLabel,
          lastSeq: series.lastSeq,
        })
        .run();
    }

    // Hard gate: abort the whole restore if the postings do not balance.
    const sums = tx
      .select({
        debit: sql<number>`coalesce(sum(${postings.debit}), 0)`,
        credit: sql<number>`coalesce(sum(${postings.credit}), 0)`,
      })
      .from(postings)
      .where(eq(postings.clientFirmId, firmId))
      .get();
    if (!sums) throw new BackupError('Could not read restored postings');
    if (Math.abs(sums.debit - sums.credit) > 0.005) {
      throw new BackupError(
        `Restored postings are unbalanced (Dr ${sums.debit} vs Cr ${sums.credit}) — bundle rejected`,
      );
    }

    const counts = {
      ledgers: ledgerRows.length,
      items: itemRows.length,
      vouchers: voucherRows.length,
      voucherLines: lineRows.length,
      postings: postingRows.length,
    };
    return { firmId, code: newCode, name: newName, counts };
  });

  recordAudit({
    clientFirmId: result.firmId,
    actorUserId: actor.userId,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'firm.restore',
    entityType: 'client_firm',
    entityId: String(result.firmId),
    detail: { source: manifest.firm.code, counts: result.counts },
  });

  return { ...result, balanced: true };
}
