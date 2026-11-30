// POST /api/import/preview — read-only migration preview (§11.3, F-11).
// A route handler rather than a server action because a Tally "Masters and Transactions"
// export for a live firm runs to megabytes. Nothing is written: the response is what the
// CA reads before agreeing to create the firm.
import { getSession } from '@/lib/server/session';
import { previewMigration } from '@/lib/server/importService';
import { ImportRequestError, readImportBody, type ImportRequestBody } from '@/lib/server/importHttp';
import { blockingIssues } from '@/lib/domain/importModel';
import { VOUCHER_META } from '@/lib/domain/types';

export const MAX_ISSUES_SHOWN = 150;
export const MAX_VOUCHERS_SHOWN = 60;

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

  let result;
  try {
    result = previewMigration(body.content, body.source, {
      stateCode: body.stateCode,
      isUtgst: body.isUtgst,
    });
  } catch (error) {
    return Response.json(
      { error: `The file could not be read: ${error instanceof Error ? error.message : String(error)}` },
      { status: 422 },
    );
  }

  const { draft, summary, source, notImported } = result;
  const errors = draft.issues.filter((issue) => issue.severity === 'error');
  const warnings = draft.issues.filter((issue) => issue.severity === 'warning');

  return Response.json(
    {
      source,
      filename: body.filename,
      company: { ...draft.company, stateCode: result.stateCode || draft.company.stateCode },
      stateCode: result.stateCode,
      isUtgst: result.isUtgst,
      stats: draft.stats,
      summary,
      blocking: blockingIssues(draft).length,
      notImported,
      issues: [...errors, ...warnings].slice(0, MAX_ISSUES_SHOWN),
      issuesTruncated: Math.max(0, draft.issues.length - MAX_ISSUES_SHOWN),
      vouchers: draft.vouchers.slice(0, MAX_VOUCHERS_SHOWN).map((voucher) => ({
        where: voucher.where,
        type: voucher.type,
        label: VOUCHER_META[voucher.type].label,
        number: voucher.number ?? '—',
        date: voucher.date,
        party: voucher.party ?? '—',
        lines: voucher.lines.length,
        taxable: voucher.lines.reduce((sum, line) => sum + line.taxable, 0),
        sourceTax: voucher.sourceTax
          ? Math.abs(voucher.sourceTax.cgst) +
            Math.abs(voucher.sourceTax.sgst) +
            Math.abs(voucher.sourceTax.igst) +
            Math.abs(voucher.sourceTax.cess)
          : 0,
      })),
      vouchersTruncated: Math.max(0, draft.vouchers.length - MAX_VOUCHERS_SHOWN),
    },
    { headers: { 'cache-control': 'no-store' } },
  );
}
