// Scratch (public demo build): dump the figures the hosted walkthrough renders, taken
// from the SAME services the real screens call, so the demo can never disagree with the
// engine. Writes <outDir>/demo-data.js. Delete this script once the demo is published.
// Usage: npx tsx scripts/demo-export.ts ../nexora-demo-site/web
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { asc, desc, eq } from 'drizzle-orm';
import { db } from '../src/db';
import {
  auditEvents,
  caFirms,
  clientFirms,
  items,
  returnFilings,
  returnSnapshots,
  units,
  users,
  voucherLines,
  vouchers,
} from '../src/db/schema';
import { buildCompanyRollup } from '../src/lib/server/rollupService';
import { projectDataset } from '../src/lib/server/projection';
import {
  balanceSheet,
  profitAndLossStatement,
  ratioAnalysis,
  trialBalance,
} from '../src/lib/domain/accounts';
import { buildReturnsBundle, loadReturnVouchers } from '../src/lib/server/returnsService';
import { verifyAuditChain } from '../src/lib/server/audit';
import { stateName } from '../src/lib/domain/states';
import { fyBounds } from '../src/lib/domain/date';

const OUT = process.argv[2] ?? '../nexora-demo-site/web';
const AS_OF = '2026-06-30';
const TODAY = '2026-11-27';
const GRID_PERIODS = ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];

async function main() {
  const [ca] = await db.select().from(caFirms).orderBy(asc(caFirms.id));
  if (!ca) throw new Error('No CA firm seeded — run npm run db:reset first.');
  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, 'ca_admin'))
    .orderBy(asc(users.id));

  const firmRows = await db.select().from(clientFirms).where(eq(clientFirms.caFirmId, ca.id));

  // The F-10 grid, one snapshot per return period, so the demo's period control
  // switches between figures the engine actually produced.
  const grids: Record<string, unknown> = {};
  for (const period of GRID_PERIODS) {
    const rollup = await buildCompanyRollup(ca.id, { period, userId: admin?.id, today: TODAY });
    grids[period] = { rows: rollup.rows, totals: rollup.totals };
  }

  const allLines = await db.select().from(voucherLines);
  const itemRows = await db.select().from(items);
  const unitRows = await db.select().from(units);
  const hsnById = new Map(itemRows.map((row) => [row.id, row.hsn ?? '']));
  const nameById = new Map(itemRows.map((row) => [row.id, row.name]));
  const unitById = new Map(unitRows.map((row) => [row.id, row.name]));

  const firms: Record<string, unknown> = {};
  for (const firm of firmRows) {
    const dataset = await projectDataset(firm.id);
    const fy = fyBounds(AS_OF);
    const tb = trialBalance(dataset, AS_OF);
    const bs = balanceSheet(dataset, fy.to, fy.from);
    const pnl = profitAndLossStatement(dataset, fy.from, fy.to);
    const ratios = ratioAnalysis(dataset, fy.from, AS_OF);

    // Stock as at the last demo posting, from the derived movement ledger the
    // projections build (opening + in - out, weighted-average value).
    const stock = itemRows
      .filter((item) => item.clientFirmId === firm.id)
      .map((item) => {
        const projected = dataset.stockItems.find((row) => row.id === item.id);
        let qty = projected?.openingQty ?? 0;
        let value = (projected?.openingQty ?? 0) * (projected?.openingRate ?? 0);
        for (const move of dataset.stockMovements.filter((m) => m.itemId === item.id && m.date <= AS_OF)) {
          qty += move.qty;
          value += move.value;
        }
        return {
          name: item.name,
          hsn: item.hsn ?? '',
          unit: item.unitId ? (unitById.get(item.unitId) ?? '') : '',
          gstRate: item.gstRate,
          qty: Math.round(qty * 100) / 100,
          value: Math.round(value * 100) / 100,
          avgRate: qty ? Math.round((value / qty) * 100) / 100 : 0,
          reorderLevel: item.reorderLevel,
        };
      });

    const firmVouchers = await db
      .select()
      .from(vouchers)
      .where(eq(vouchers.clientFirmId, firm.id))
      .orderBy(desc(vouchers.date), desc(vouchers.id));

    const documents = firmVouchers.map((voucher) => ({
      id: voucher.id,
      type: voucher.type,
      number: voucher.number,
      date: voucher.date,
      refNumber: voucher.refNumber,
      partyName: voucher.partyName,
      placeOfSupply: voucher.placeOfSupplyCode,
      placeOfSupplyName: stateName(voucher.placeOfSupplyCode ?? firm.stateCode),
      supplyType: voucher.supplyType,
      subtotal: voucher.subtotal,
      cgst: voucher.cgst,
      sgst: voucher.sgst,
      igst: voucher.igst,
      cess: voucher.cess,
      roundOff: voucher.roundOff,
      total: voucher.total,
      status: voucher.status,
      version: voucher.version,
      narration: voucher.narration,
      cancelReason: voucher.cancelReason,
      alterReason: voucher.alterReason,
      lines: allLines
        .filter((line) => line.voucherId === voucher.id)
        .sort((a, b) => a.seq - b.seq)
        .map((line) => ({
          description: line.itemId ? (nameById.get(line.itemId) ?? line.ledgerName) : line.ledgerName,
          hsn: line.itemId ? (hsnById.get(line.itemId) ?? '') : '',
          quantity: line.quantity,
          unit: line.unitId ? (unitById.get(line.unitId) ?? '') : '',
          rate: line.rate,
          taxable: line.taxable,
          gstRate: line.gstRate,
          cessRate: line.cessRate,
          ledgerName: line.ledgerName,
        })),
    }));

    // One return bundle per period that actually contains a document for this firm.
    const returnVouchers = await loadReturnVouchers(firm.id);
    const periodsWithData = Array.from(
      new Set(
        firmVouchers
          .filter((v) => v.status === 'saved' && (v.type === 'sales' || v.type === 'credit_note'))
          .map((v) => v.date.slice(0, 7)),
      ),
    ).sort();

    const returns: Record<string, unknown> = {};
    for (const period of periodsWithData) {
      returns[period] = buildReturnsBundle(
        {
          id: firm.id,
          name: firm.name,
          code: firm.code,
          gstin: firm.gstin,
          stateCode: firm.stateCode,
          isUtgst: firm.isUtgst === 1,
          booksBeginFrom: firm.booksBeginFrom,
        },
        returnVouchers,
        period,
      );
    }

    firms[firm.code] = {
      profile: {
        name: firm.name,
        code: firm.code,
        gstin: firm.gstin,
        pan: firm.pan,
        stateCode: firm.stateCode,
        stateName: stateName(firm.stateCode),
        registrationType: firm.registrationType,
        isUtgst: firm.isUtgst === 1,
        booksBeginFrom: firm.booksBeginFrom,
      },
      reports: { trialBalance: tb, balanceSheet: bs, profitAndLoss: pnl, ratios },
      stock,
      documents,
      returns,
      filings: await db.select().from(returnFilings).where(eq(returnFilings.clientFirmId, firm.id)),
      snapshots: (await db
        .select()
        .from(returnSnapshots)
        .where(eq(returnSnapshots.clientFirmId, firm.id))).map((row) => ({
        period: row.period,
        fyLabel: row.fyLabel,
        bookHash: row.bookHash,
        documents: row.documents,
        cancelledDocuments: row.cancelledDocuments,
        taxable: row.taxable,
        cgst: row.cgst,
        sgst: row.sgst,
        igst: row.igst,
        cess: row.cess,
        payable: row.payable,
        payloadBytes: row.payload.length,
        createdAt: row.createdAt,
      })),
    };
  }

  const trail = await db.select().from(auditEvents).orderBy(desc(auditEvents.id)).limit(14);
  const chain = verifyAuditChain();

  const data = {
    kind: 'nexora-demo',
    generatedAt: new Date().toISOString(),
    asOf: AS_OF,
    today: TODAY,
    ca: { name: ca.name, code: ca.code, gstin: ca.gstin },
    userCount: (await db.select().from(users)).length,
    firmCount: firmRows.length,
    voucherCount: (await db.select().from(vouchers)).length,
    grids,
    firms,
    audit: {
      chainOk: chain.ok,
      total: trail.length,
      rows: trail.map((row) => ({
        action: row.action,
        actorName: row.actorName,
        actorRole: row.actorRole,
        entityType: row.entityType,
        entityId: row.entityId,
        createdAt: row.createdAt,
      })),
    },
  };

  const outDir = path.resolve(OUT);
  mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'demo-data.js');
  const body = `// Generated by scripts/demo-export.ts — every figure here is output of the Nexora engine.\nwindow.NEXORA_DEMO = ${JSON.stringify(data, null, 1)};\n`;
  writeFileSync(outFile, body, 'utf8');
  console.log(`Wrote ${outFile} (${Math.round(statSync(outFile).size / 1024)} KB)`);
  console.log(`Firms: ${firmRows.map((f) => f.code).join(', ')} · vouchers: ${data.voucherCount} · audit chain ok: ${chain.ok}`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
