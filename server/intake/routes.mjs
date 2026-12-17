// The two document-intake routes. Identity is the app's own session; the company must
// exist in that account's workspace. Files arrive as base64 inside the JSON body —
// the host accepts no multipart — and are bounded per file and per request.
import { AppError, json, readJson } from '../cloud/http.mjs';
import { loadWorkspace } from '../cloud/workspace.mjs';
import { extractDocument } from './extract.mjs';
import { buildProposal } from './parse.mjs';
import {
  INTAKE_BODY_LIMIT_BYTES, MAX_FILE_BYTES, findIntakeFile, readIntakeBytes, sniffFile,
  storeIntakeFile,
} from './store.mjs';

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function text(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export async function intakeUploadRoute(db, request, session, intakeDir) {
  const body = await readJson(request, INTAKE_BODY_LIMIT_BYTES);
  const clientId = text(body?.clientId, 120);
  const name = text(body?.name, 200);
  const declaredMime = text(body?.mime, 120);
  const voucherType = text(body?.voucherType, 40);
  const data = typeof body?.data === 'string' ? body.data : '';
  if (!clientId || !name || !data) throw new AppError('invalid_input', 400);
  if (!BASE64.test(data)) throw new AppError('invalid_input', 400);

  const bytes = Buffer.from(data, 'base64');
  if (bytes.length === 0) throw new AppError('invalid_input', 400);
  if (bytes.length > MAX_FILE_BYTES) throw new AppError('payload_too_large', 413);

  const workspace = await loadWorkspace(db, session.userId);
  if (!workspace) throw new AppError('no_workspace', 404);
  const dataset = workspace.doc?.erpData?.[clientId];
  if (!dataset || typeof dataset !== 'object') throw new AppError('invalid_client', 404);
  const client = (Array.isArray(workspace.doc?.clients) ? workspace.doc.clients : [])
    .find((row) => row?.id === clientId) ?? null;

  const sniffed = sniffFile(bytes, name, declaredMime);
  const { file, existing } = await storeIntakeFile(db, {
    userId: session.userId, clientId, bytes, name, sniffed, intakeDir,
  });

  const extracted = await extractDocument(sniffed.kind, bytes, sniffed.ext);
  const proposal = buildProposal({
    text: extracted.text,
    fileName: file.name,
    typeHint: voucherType,
    accounts: Array.isArray(dataset.accounts) ? dataset.accounts : [],
    ownGstin: client?.gstin ?? '',
    ownName: client?.businessName ?? '',
    ocr: extracted.ocr,
  });
  return json({ file, proposal }, existing ? 200 : 201);
}

export async function intakeDownloadRoute(db, request, session, fileId, intakeDir) {
  const row = await findIntakeFile(db, session.userId, fileId);
  if (!row) throw new AppError('not_found', 404);
  const workspace = await loadWorkspace(db, session.userId);
  if (!workspace?.doc?.erpData?.[row.client_id]) throw new AppError('not_found', 404);

  const bytes = readIntakeBytes(row, intakeDir);
  const inline = row.kind === 'image' || row.kind === 'pdf';
  const ascii = String(row.original_name).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return new Response(bytes, {
    headers: {
      'content-type': row.mime,
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
      'content-length': String(bytes.length),
      'cache-control': 'private, max-age=300',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; frame-ancestors 'self'",
    },
  });
}
