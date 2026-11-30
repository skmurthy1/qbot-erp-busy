// HTTP body reader for the migration endpoints. Kept out of the route files so preview
// and commit answer with identical errors, and so the size rule is stated once: a Tally
// "Masters and Transactions" export for a busy year runs to several megabytes, which is
// why migration goes through route handlers instead of a server action (§11.3).
export const IMPORT_MAX_BYTES = 25 * 1024 * 1024;

export class ImportRequestError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface ImportRequestBody {
  content: string;
  /** Whatever the browser called the file — shown back to the CA, never trusted. */
  filename: string | null;
  source?: 'busy' | 'tally';
  firmName?: string;
  stateCode?: string;
  isUtgst?: boolean;
  /** Set by the commit call only: the CA has read the preview (§11.3 sign-off). */
  confirm?: boolean;
}

function normaliseSource(value: unknown): 'busy' | 'tally' | undefined {
  return value === 'busy' || value === 'tally' ? value : undefined;
}

function asText(value: unknown): string | undefined {
  const text = String(value ?? '').trim();
  return text || undefined;
}

function guardSize(bytes: number, label: string): void {
  if (bytes > IMPORT_MAX_BYTES) {
    throw new ImportRequestError(
      `${label} is ${(bytes / 1024 / 1024).toFixed(1)} MB. The limit is ${IMPORT_MAX_BYTES / 1024 / 1024} MB — export one financial year at a time.`,
      413,
    );
  }
  if (bytes === 0) throw new ImportRequestError('The file is empty.');
}

/** Accepts the two shapes the screen can produce: a picked file (multipart) or pasted
 *  text (JSON). Both end up as `content` plus the small override fields. */
export async function readImportBody(request: Request): Promise<ImportRequestBody> {
  const type = request.headers.get('content-type') ?? '';

  if (type.includes('multipart/form-data')) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      throw new ImportRequestError('The upload could not be read. Pick the exported file again.');
    }
    let file: File | null = null;
    for (const value of form.values()) {
      if (typeof value === 'object' && value !== null && 'text' in value) {
        file = value as File;
        break;
      }
    }
    if (!file) throw new ImportRequestError('No file was attached.');
    guardSize(file.size, file.name || 'The file');
    const content = await file.text();
    guardSize(new TextEncoder().encode(content).length, file.name || 'The file');
    const rawState = asText(form.get('stateCode'));
    return {
      content,
      filename: file.name || null,
      source: normaliseSource(asText(form.get('source'))),
      firmName: asText(form.get('firmName')),
      stateCode: rawState ? rawState.replace(/\D/g, '').padStart(2, '0').slice(-2) : undefined,
      isUtgst: form.get('isUtgst') === 'true' || form.get('isUtgst') === 'on',
      confirm: form.get('confirm') === 'true',
    };
  }

  let payload: Record<string, unknown> = {};
  try {
    payload = await request.json();
  } catch {
    throw new ImportRequestError('Send a file (multipart) or JSON with a "content" field.');
  }
  const content = String(payload.content ?? '');
  if (!content.trim()) throw new ImportRequestError('Nothing to import — paste the file or attach it.');
  guardSize(new TextEncoder().encode(content).length, 'The pasted text');
  const rawState = asText(payload.stateCode);
  return {
    content,
    filename: asText(payload.filename) ?? null,
    source: normaliseSource(payload.source),
    firmName: asText(payload.firmName),
    stateCode: rawState ? rawState.replace(/\D/g, '').padStart(2, '0').slice(-2) : undefined,
    isUtgst: payload.isUtgst === true || payload.isUtgst === 'true',
    // The screen posts JSON, so the sign-off flag has to be read here too. Dropping it made
    // every commit answer 409 "preview the file first" — the preview was read, but the route
    // could never see that the CA had confirmed it.
    confirm: payload.confirm === true || payload.confirm === 'true',
  };
}
