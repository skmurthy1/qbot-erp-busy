// POST /api/import/commit — create the client firm and post the legacy vouchers (§11.3).
// Route handler for the same multi-megabyte reason as /api/import/preview. The caller has to
// send confirm=true, which the screen only does from the preview panel — an unreviewed file
// must not become a company. Every voucher goes through createVoucher, so series numbers,
// GST heads, rounding and the audit chain are identical to hand-entered work.
import { getSession } from '@/lib/server/session';
import { commitMigration } from '@/lib/server/importService';
import { ImportRequestError, readImportBody, type ImportRequestBody } from '@/lib/server/importHttp';

const VARIANCE_LIMIT = 500;

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return Response.json({ error: 'Sign in first' }, { status: 401 });
  if (session.role !== 'ca_admin' && session.role !== 'ca_staff') {
    return Response.json({ error: 'Only CA-side users can import legacy books' }, { status: 403 });
  }

  let body: ImportRequestBody;
  try {
    body = await readImportBody(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not read the upload';
    const status = error instanceof ImportRequestError ? error.status : 400;
    return Response.json({ error: message }, { status });
  }

  if (!body.confirm) {
    return Response.json({ error: 'Preview the file first, then import. Nothing was written.' }, { status: 409 });
  }

  try {
    const result = await commitMigration({
      actor: { userId: session.userId, name: session.name, role: session.role },
      caFirmId: session.caFirmId,
      content: body.content,
      source: body.source,
      firmName: body.firmName,
      stateCode: body.stateCode,
      isUtgst: body.isUtgst,
    });
    return Response.json(
      {
        ...result,
        variances: result.variances.slice(0, VARIANCE_LIMIT),
        variancesTruncated: Math.max(0, result.variances.length - VARIANCE_LIMIT),
      },
      { headers: { 'cache-control': 'no-store' } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Import failed';
    return Response.json({ error: message }, { status: 422 });
  }
}
