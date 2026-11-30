// One-off check: do the GST returns figures agree with what was actually posted?
// The return maths recomputes tax from voucher lines; the postings are the double-
// entry record of the same tax. Any drift means a voucher was edited without
// re-posting, or a line's taxability no longer matches its stored heads.
// Run: npx tsx scripts/check-returns.ts <firmCode> [YYYY-MM|YYYY-Qn]
import { and, between, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db';
import { clientFirms, postings } from '../src/db/schema';
import { buildReturnsBundle, loadReturnVouchers } from '../src/lib/server/returnsService';
import { round2 } from '../src/lib/domain/money';
import { resolvePeriod } from '../src/lib/domain/gstFiling';

async function main() {
  // Default to the seeded demo firm that carries the R1 sample vouchers; the
  // earlier default predated the rename and made the harness fail before it ran.
  const code = process.argv[2] ?? 'sharma-electronics-pvt-ltd';
  const periodId = process.argv[3] ?? new Date().toISOString().slice(0, 7);
  const [firm] = await db
    .select()
    .from(clientFirms)
    .where(inArray(clientFirms.code, [code]));
  if (!firm) throw new Error(`Unknown firm ${code}`);

  const period = resolvePeriod(periodId);
  const vouchers = await loadReturnVouchers(firm.id);
  const bundle = buildReturnsBundle(
    {
      id: firm.id,
      name: firm.name,
      code: firm.code,
      gstin: firm.gstin,
      stateCode: firm.stateCode,
      isUtgst: firm.isUtgst === 1,
    },
    vouchers,
    periodId,
    [],
  );

  const rows = await db
    .select({
      ledgerName: postings.ledgerName,
      debit: postings.debit,
      credit: postings.credit,
    })
    .from(postings)
    .where(
      and(
        eq(postings.clientFirmId, firm.id),
        between(postings.date, period.from, period.to),
        inArray(postings.ledgerGroup, ['gst']),
      ),
    );

  const posted = new Map<string, number>();
  for (const row of rows) {
    const net = round2((posted.get(row.ledgerName) ?? 0) + row.credit - row.debit);
    posted.set(row.ledgerName, net);
  }

  const head = (name: string) => round2(posted.get(name) ?? 0);
  const postedOutward = round2(
    head('Output CGST') + head(`Output ${bundle.headLabels.b}`) + head('Output IGST') + head('Output Cess'),
  );
  // Input tax ledgers sit on the debit side (asset-ish credit pool), so read them
  // as debit minus credit; output tax is a liability and reads credit minus debit.
  const postedInput = round2(
    -(head('Input IGST') + head('Input CGST') + head(`Input ${bundle.headLabels.b}`) + head('Input Cess')),
  );

  const outwardDocs = vouchers
    .filter((v) => v.date >= period.from && v.date <= period.to && (v.type === 'sales' || v.type === 'credit_note'))
    .reduce((sum, v) => sum + (v.type === 'credit_note' ? -v.subtotal : v.subtotal), 0);
  const gstr1Accounted = round2(
    bundle.gstr1.taxable +
      bundle.gstr1.zeroRated.withLut.taxable +
      bundle.gstr1.zeroRated.withoutLut.taxable +
      bundle.gstr1.nonTaxable.taxable,
  );

  console.log(`${firm.name} · ${firm.gstin ?? 'no GSTIN'} · ${period.label} (${period.from}→${period.to})`);
  console.table([
    {
      measure: 'GSTR-1 output tax',
      fromVouchers: bundle.gstr1.totalTax,
      fromPostings: postedOutward,
      delta: round2(bundle.gstr1.totalTax - postedOutward),
    },
    {
      measure: 'GSTR-3B output heads',
      fromVouchers: bundle.gstr3b.outward.total,
      fromPostings: postedOutward,
      delta: round2(bundle.gstr3b.outward.total - postedOutward),
    },
    {
      measure: 'ITC (inward)',
      fromVouchers: bundle.gstr3b.itc.total,
      fromPostings: postedInput,
      delta: round2(bundle.gstr3b.itc.total - postedInput),
    },
    {
      measure: 'HSN summary tax',
      fromVouchers: bundle.hsn.total,
      fromPostings: postedOutward,
      delta: round2(bundle.hsn.total - postedOutward),
    },
    {
      measure: 'Table 4 + zero-rated + exempt',
      fromVouchers: gstr1Accounted,
      fromPostings: round2(outwardDocs),
      delta: round2(gstr1Accounted - outwardDocs),
    },
  ]);
  console.log('Posted GST ledgers:', Object.fromEntries(posted));
  console.log(`Payable ${bundle.gstr3b.payable} · carried forward ${bundle.gstr3b.carriedForward}`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
