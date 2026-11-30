// GET /api/firms/[code]/returns?period=YYYY-MM|YYYY-Qn&return=gstr1|gstr3b|hsn|b2b|all&format=json|csv
// The prepare-and-export half of GST Returns (blueprint ch26/ch28): the portal does
// not accept a third-party upload for 3B, so the CA gets a self-describing working
// file — JSON for re-import/audit, CSV laid out in portal table order for typing in.
// Auth mirrors the backup route: session cookie, CA-side users for any firm of
// their CA firm, client users only for their own firm.
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { clientFirms } from '@/db/schema';
import { getSession } from '@/lib/server/session';
import { buildReturnsBundle, loadReturnVouchers, returnsCsv } from '@/lib/server/returnsService';
import { buildFilingView, loadFilingRows, loadSnapshotRows } from '@/lib/server/filingService';
import { isQuarterPeriod } from '@/lib/domain/gstFiling';
import { todayLocal } from '@/lib/domain/date';

const RETURNS = ['gstr1', 'gstr3b', 'hsn', 'b2b', 'all'] as const;
type ReturnKind = (typeof RETURNS)[number];

export async function GET(
  request: Request,
  { params }: { params: Promise<{ code: string }> },
) {
  const { code } = await params;
  const session = await getSession();
  if (!session) {
    return Response.json({ error: 'Sign in first' }, { status: 401 });
  }

  const [firm] = await db
    .select({
      id: clientFirms.id,
      name: clientFirms.name,
      code: clientFirms.code,
      gstin: clientFirms.gstin,
      stateCode: clientFirms.stateCode,
      isUtgst: clientFirms.isUtgst,
      caFirmId: clientFirms.caFirmId,
    })
    .from(clientFirms)
    .where(eq(clientFirms.code, code));
  if (!firm) return Response.json({ error: 'Unknown firm' }, { status: 404 });

  const caSide = session.role === 'ca_admin' || session.role === 'ca_staff';
  const allowed = caSide ? firm.caFirmId === session.caFirmId : session.defaultClientFirmId === firm.id;
  if (!allowed) return Response.json({ error: 'Not allowed' }, { status: 403 });

  const url = new URL(request.url);
  const requestedPeriod = url.searchParams.get('period') ?? todayLocal().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(requestedPeriod) && !isQuarterPeriod(requestedPeriod)) {
    return Response.json({ error: 'period must be YYYY-MM or YYYY-Q1..Q4' }, { status: 400 });
  }
  const requestedKind = url.searchParams.get('return') ?? 'all';
  if (!RETURNS.includes(requestedKind as ReturnKind)) {
    return Response.json({ error: `return must be one of ${RETURNS.join(', ')}` }, { status: 400 });
  }
  const kind = requestedKind as ReturnKind;
  const format = url.searchParams.get('format') === 'csv' ? 'csv' : 'json';

  const vouchers = await loadReturnVouchers(firm.id);
  // The export carries the filing register too, so the working file the CA keeps
  // shows what was already filed for this period and against which snapshot (§28.3).
  const [snapshotRows, filingRows] = await Promise.all([
    loadSnapshotRows(firm.id, requestedPeriod),
    loadFilingRows(firm.id),
  ]);
  const evidence = buildFilingView(
    {
      id: firm.id,
      name: firm.name,
      code: firm.code,
      gstin: firm.gstin,
      stateCode: firm.stateCode,
      isUtgst: firm.isUtgst === 1,
    },
    vouchers,
    requestedPeriod,
    snapshotRows,
    filingRows,
  );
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
    requestedPeriod,
    evidence.records,
    todayLocal(),
  );

  // JSON always carries the whole bundle (audit-friendly, re-importable) with a
  // `focus` field; CSV is filtered to the requested table group.
  const filename = `nexora-returns-${code}-${requestedPeriod}-${kind}.${format}`;
  const body =
    format === 'csv'
      ? returnsCsv(bundle, kind, evidence)
      : JSON.stringify({ ...bundle, focus: kind, filing: evidence }, null, 2);

  return new Response(body, {
    headers: {
      'content-type':
        format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'no-store',
    },
  });
}
