// HTTP plumbing: fixed-origin check, size-bounded JSON reads, stable error codes.
// Application identity only ever comes from this app's own session table — never
// from ctx.user, the Host header, or an owner id handed up by the browser.

// The site's fixed public origin (a constant, not a secret). Validation compares
// against this literal; request Host / Forwarded headers are never trusted.
export const PUBLIC_ORIGIN = 'https://cloudbills.in';

// Auth bodies are tiny; a booked-out company document is not. Both are measured on
// the bytes actually streamed, because Content-Length can be absent or misleading.
// A two-thousand-bill company serializes to roughly 3.4 MB, so the workspace limit
// sits well above that; the browser's own localStorage ceiling is what bounds it.
export const BODY_LIMIT_BYTES = 8 * 1024;
export const WORKSPACE_LIMIT_BYTES = 6 * 1024 * 1024;

export class AppError extends Error {
  constructor(code, status, detail = null) {
    super(code);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

const NO_STORE = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' };

export function json(value, status = 200, extra = {}) {
  return Response.json(value, { status, headers: { ...NO_STORE, ...extra } });
}

export function errorJson(code, status, extra = {}, detail = null) {
  return json(detail ? { error: code, ...detail } : { error: code }, status, extra);
}

// The gateway replaces the logical `app` segment with the published Function's
// physical name, and the Provider may strip /functions/v1 before invoking us. The
// self-hosted deployment reaches the same router directly under /api.
export function applicationPath(request) {
  const pathname = new URL(request.url).pathname;
  if (pathname === '/api' || pathname.startsWith('/api/')) return pathname;
  const match = pathname.match(/^\/(?:functions\/v1\/)?(?:app|app-d[0-9a-f]{32})(\/.*)?$/);
  if (!match) throw new AppError('not_found', 404);
  return match[1] || '/';
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const CLIENT_IP_MAX = 64;

// The right-most forwarded entry is the one appended by the nearest proxy, so a
// client-supplied X-Forwarded-For prefix cannot masquerade as somebody else. The
// Node host passes an already-resolved address in ctx.clientIp, which takes
// precedence; this fallback serves the platform Function and local tests.
export function clientIp(request) {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded.split(',');
    for (let index = parts.length - 1; index >= 0; index -= 1) {
      const candidate = parts[index].trim();
      if (candidate) return candidate.slice(0, CLIENT_IP_MAX);
    }
  }
  const real = request.headers.get('x-real-ip')?.trim();
  if (real) return real.slice(0, CLIENT_IP_MAX);
  return 'unknown';
}

// Unsafe methods must come from a configured origin — the second CSRF defence
// alongside SameSite=Lax cookies. More than one origin is allowed because a site
// can be served on its apex and its `www` host.
export function requireTrustedOrigin(request, origins = PUBLIC_ORIGIN) {
  const list = Array.isArray(origins) ? origins : [origins];
  if (list.length === 0) throw new AppError('application_auth_not_configured', 503);
  for (const origin of list) {
    let configured;
    try { configured = new URL(origin); } catch { throw new AppError('application_auth_not_configured', 503); }
    if (configured.origin !== origin) throw new AppError('application_auth_not_configured', 503);
    // https is required everywhere except a loopback development origin.
    if (configured.protocol !== 'https:' && !LOCAL_HOSTS.has(configured.hostname)) {
      throw new AppError('application_auth_not_configured', 503);
    }
  }
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
  if (!list.includes(request.headers.get('origin'))) throw new AppError('origin_forbidden', 403);
}

export async function readJson(request, maxBytes = BODY_LIMIT_BYTES) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
    throw new AppError('invalid_input', 400);
  }
  const reader = request.body?.getReader();
  if (!reader) throw new AppError('invalid_input', 400);
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) {
        await reader.cancel();
        throw new AppError('payload_too_large', 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new AppError('invalid_input', 400);
  }
}

// Data-layer results become application error codes; raw provider details never
// reach the browser.
export function rows(result) {
  if (result?.error || !Array.isArray(result?.data)) throw new AppError('database_unavailable', 503);
  return result.data;
}
