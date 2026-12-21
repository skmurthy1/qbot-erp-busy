// CloudBills — HTTP application factory.
//
// One process serves two things:
//   1. the built SPA (`dist/`) with its assets, and
//   2. the cloud application under `/api/*` — accounts, the per-account workspace
//      document and password reset — using the same router the Qoder-hosted build
//      runs, against a local SQLite file.
//
// The factory exists so tests can start the real server on an ephemeral port with a
// temporary database. `index.mjs` is the command-line entry that reads the environment
// and calls this once.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip as gzipCallback } from 'node:zlib';
import { createApplication } from './cloud/router.mjs';
import { WORKSPACE_LIMIT_BYTES } from './cloud/http.mjs';
import { createSqliteDb } from './cloud-db.mjs';
import { INTAKE_BODY_LIMIT_BYTES, intakeDirFor } from './intake/store.mjs';
import { mailReady, sendEmailVerification, sendPasswordReset } from './mail.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** Per-page head for the public site, generated from the app's SEO table (src/lib/seo.ts). */
const SITE_PAGE_META = JSON.parse(
  readFileSync(new URL('./site-pages.json', import.meta.url), 'utf8'),
);

/** A request line longer than this is rejected before it reaches URL parsing. */
export const MAX_URL_LENGTH = 8 * 1024;

/** Both apex and `www` are trusted for writes; `www` is redirected at the edge. */
export const DEFAULT_APP_ORIGINS = ['https://cloudbills.in', 'https://www.cloudbills.in'];

/** Sits just over the workspace document's own limit so that gate, not this one, is the answer a real book gets. */
const BODY_CAP = WORKSPACE_LIMIT_BYTES + 64 * 1024;
/** Document uploads are base64 in the JSON body, so the wire size is ~4/3 the file. */
const INTAKE_BODY_CAP = INTAKE_BODY_LIMIT_BYTES + 64 * 1024;

/**
 * The public marketing site has one real URL per page. The server answers the app
 * shell for these paths only; every other unknown path still gets the 404 page, so
 * a typo cannot quietly become a soft 404. Same list that gives each page its own
 * head, so a page cannot be served without its canonical and title.
 */
const SITE_PAGES = new Set(Object.keys(SITE_PAGE_META).filter((path) => path !== '/'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json; charset=utf-8',
};

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  "object-src 'none'",
  // Google's sign-in library for Drive backups and Razorpay's checkout script: the
  // script, the popup frame, and the hosts the browser talks to afterwards. Nothing
  // here lets a third party script the app.
  "script-src 'self' https://accounts.google.com https://checkout.razorpay.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.razorpay.com",
  "font-src 'self'",
  "connect-src 'self' https://accounts.google.com https://www.googleapis.com https://api.razorpay.com https://lumberjack.razorpay.com",
  "frame-src 'self' https://accounts.google.com https://api.razorpay.com",
  "media-src 'self' blob:",
  "manifest-src 'self'",
].join('; ');

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'SAMEORIGIN',
  // Razorpay's frame owns the payment sheet it opens; the checkout script may use the
  // Payment Request API inside it.
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(self "https://checkout.razorpay.com"), usb=()',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  // Google's popup has to keep its handle on this window to hand the token back.
  'cross-origin-opener-policy': 'same-origin-allow-popups',
  'content-security-policy': CONTENT_SECURITY_POLICY,
};

/** gzip is only worthwhile above this size and for textual formats. */
const GZIP_MIN_BYTES = 1024;
const GZIP_CACHE_LIMIT = 64;
const gzip = promisify(gzipCallback);

function isCompressible(type) {
  return /^(?:text\/|application\/(?:javascript|json|manifest\+json|xml)|image\/svg\+xml)/.test(type);
}

function acceptsGzip(req) {
  return /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
}

/** The 404 sheet is part of the build; a minimal document keeps the status honest in tests. */
const FALLBACK_404 = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="robots" content="noindex"><title>Page not found — CloudBills</title></head><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f9fc;color:#11192c;font-family:Georgia,serif"><main style="text-align:center;padding:32px"><h1 style="font-size:32px;font-weight:400;margin:0 0 12px">Page not found</h1><p style="margin:0 0 20px;font-family:ui-monospace,monospace;font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#5b6b80">404 · This address is not a CloudBills page</p><a href="/" style="color:#0682c5">Back to CloudBills</a></main></body></html>`;

function readBody(req, cap = BODY_CAP) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let size = 0;
    let settled = false;

    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      settle(value);
    };

    const onData = (chunk) => {
      size += chunk.length;
      if (size > cap) {
        chunks.length = 0;
        req.removeListener('data', onData);
        // Keep consuming the rest instead of resetting the socket: the 413 response
        // has to reach the client, otherwise a reverse proxy reports a dead upstream
        // connection as 502.
        req.resume();
        finish(rejectBody, Object.assign(new Error('payload_too_large'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    };

    req.on('data', onData);
    req.on('end', () => finish(resolveBody, Buffer.concat(chunks)));
    req.on('error', (error) => finish(rejectBody, error));
  });
}

function headersOf(req) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  return headers;
}

/**
 * Behind Caddy the socket peer is the proxy, so the right-most forwarded hop is the
 * closest trustworthy statement about the client. Without a proxy (TRUST_PROXY=0)
 * the socket address is used and forwarded headers are ignored, so a direct caller
 * cannot invent an address to dodge the per-IP limiter.
 */
function addressOf(req, trustProxy) {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    const raw = Array.isArray(forwarded) ? forwarded.join(',') : forwarded;
    if (typeof raw === 'string') {
      const parts = raw.split(',');
      for (let index = parts.length - 1; index >= 0; index -= 1) {
        const candidate = parts[index].trim();
        if (candidate) return candidate.slice(0, 64);
      }
    }
    const real = req.headers['x-real-ip'];
    if (typeof real === 'string' && real.trim()) return real.trim().slice(0, 64);
  }
  return req.socket.remoteAddress ?? 'unknown';
}

function writeResponse(res, response, body) {
  const headers = {};
  for (const [name, value] of response.headers.entries()) {
    if (name === 'set-cookie') continue;
    headers[name] = value;
  }
  const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  if (cookies.length) headers['set-cookie'] = cookies;
  Object.assign(headers, SECURITY_HEADERS);
  res.writeHead(response.status, headers);
  res.end(Buffer.from(body));
}

/** Every terminal error path goes through here so a malformed request is never fatal. */
function sendError(res, status, message, type = 'text/plain; charset=utf-8') {
  if (res.headersSent || res.writableEnded) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': type,
    'cache-control': 'no-store',
  });
  res.end(message);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Give the shell the head of the page that was actually requested and add its breadcrumb
 * and FAQ JSON-LD. Crawlers that do not run JavaScript then see the right title,
 * canonical and structured data, and the app keeps the same values once it boots.
 */
function injectPageHead(html, meta) {
  if (!meta || !html.includes('</head>')) return html;
  const title = escapeHtml(meta.title);
  const description = escapeHtml(meta.description);
  const canonical = escapeHtml(meta.canonical);
  let out = html
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${title}</title>`)
    .replace(/<link rel="canonical" href="[^"]*"/, `<link rel="canonical" href="${canonical}"`)
    .replace(
      /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/,
      `<meta name="description" content="${description}" />`,
    )
    .replace(
      /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/,
      `<meta property="og:url" content="${canonical}" />`,
    )
    .replace(
      /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/,
      `<meta property="og:title" content="${title}" />`,
    )
    .replace(
      /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/,
      `<meta property="og:description" content="${description}" />`,
    )
    .replace(
      /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/,
      `<meta name="twitter:title" content="${title}" />`,
    )
    .replace(
      /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/,
      `<meta name="twitter:description" content="${description}" />`,
    );
  if (meta.ld) {
    out = out.replace(
      '</head>',
      `<script type="application/ld+json" data-route-ld>${meta.ld.replace(/</g, '\\u003c')}</script>\n</head>`,
    );
  }
  return out;
}

export function parseOrigins(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(',');
  return list.map((origin) => origin.trim().replace(/\/+$/, '')).filter(Boolean);
}

/**
 * Create the HTTP server without listening. The caller owns `server.listen()` and
 * `close()`; nothing here depends on process-wide state, so two instances can run in
 * one test file.
 */
export function createNexoraServer(options = {}) {
  const PUBLIC_DIR = resolve(options.publicDir ?? join(here, '..', 'dist'));
  const DB_PATH = resolve(options.dbPath ?? join(here, '..', 'data', 'nexora-books.db'));
  const APP_ORIGINS = parseOrigins(options.appOrigins ?? DEFAULT_APP_ORIGINS);
  const DEMO_MODE = options.demoMode === true;
  const REQUIRE_EMAIL_VERIFICATION = options.requireEmailVerification === true;
  const TRUST_PROXY = options.trustProxy !== false;
  const PERMISSIONS_ENFORCE = options.permissionsEnforce === true;
  const PERMISSIONS_SHADOW = options.permissionsShadow !== false;
  const ROSTER_SERVER_OWNED = options.rosterServerOwned === true;
  const OPERATOR_IDLE_MINUTES = Number(options.operatorIdleMinutes) || 15;
  const APP_ORIGIN = APP_ORIGINS[0];
  // The apex of the first allowed origin is the canonical host, so a domain change
  // is one env value rather than a second hardcoded name that can drift from it.
  const CANONICAL_HOST =
    options.canonicalHost === undefined
      ? (() => {
          try {
            return new URL(APP_ORIGIN).hostname;
          } catch {
            return null;
          }
        })()
      : options.canonicalHost;
  const gzipCache = new Map();
  let notFoundBytes = null;

  mkdirSync(dirname(DB_PATH), { recursive: true });
  const INTAKE_DIR = intakeDirFor(DB_PATH);
  mkdirSync(INTAKE_DIR, { recursive: true });
  const schema = readFileSync(join(here, 'schema.sql'), 'utf8');
  const db = createSqliteDb(DB_PATH, schema);

  // Older databases predate the reset-by-email column; add it in place, never rebuild.
  const userColumns = db.raw.prepare('PRAGMA table_info(users)').all();
  if (!userColumns.some((column) => column.name === 'email')) {
    db.raw.exec('ALTER TABLE users ADD COLUMN email TEXT');
  }
  if (!userColumns.some((column) => column.name === 'email_verified_at')) {
    db.raw.exec('ALTER TABLE users ADD COLUMN email_verified_at TEXT');
  }
  const resetColumns = db.raw.prepare('PRAGMA table_info(password_resets)').all();
  if (!resetColumns.some((column) => column.name === 'used_at')) {
    db.raw.exec('ALTER TABLE password_resets ADD COLUMN used_at TEXT');
  }

  const handleApi = createApplication({
    db,
    publicOrigins: APP_ORIGINS,
    demoMode: DEMO_MODE,
    requireEmailVerification: REQUIRE_EMAIL_VERIFICATION,
    permissionsEnforce: PERMISSIONS_ENFORCE,
    permissionsShadow: PERMISSIONS_SHADOW,
    rosterServerOwned: ROSTER_SERVER_OWNED,
    operatorIdleMinutes: OPERATOR_IDLE_MINUTES,
    intakeDir: INTAKE_DIR,
    superAdminAccounts: options.superAdminAccounts ?? process.env.NEXORA_SUPER_ADMIN_ACCOUNTS ?? [],
    razorpayKeyId: options.razorpayKeyId ?? process.env.RAZORPAY_KEY_ID ?? null,
    razorpayKeySecret: options.razorpayKeySecret ?? process.env.RAZORPAY_KEY_SECRET ?? null,
    razorpayFetch: options.razorpayFetch ?? null,
    mailReady: options.mailReady ?? mailReady,
    sendMail: options.sendMail ?? (async (message) => (message?.kind === 'verify'
      ? sendEmailVerification(message)
      : sendPasswordReset(message))),
  });

  function notFoundDocument() {
    if (notFoundBytes) return notFoundBytes;
    try {
      notFoundBytes = readFileSync(join(PUBLIC_DIR, '404.html'));
    } catch {
      notFoundBytes = Buffer.from(FALLBACK_404);
    }
    return notFoundBytes;
  }

  async function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...SECURITY_HEADERS, allow: 'GET, HEAD' });
      res.end();
      return;
    }

    let relative;
    try {
      relative = decodeURIComponent(pathname);
    } catch {
      sendError(res, 400, 'Bad request');
      return;
    }
    // The super-admin console keeps a real URL (/admin). Everything inside it still
    // hash-routes, so the server only has to answer the app shell.
    const cleanPath = relative.replace(/\/+$/, '') || '/';
    const sitePage = cleanPath === '/' || SITE_PAGES.has(cleanPath) ? cleanPath : null;
    if (pathname === '/admin' || pathname.startsWith('/admin/')) relative = '/index.html';
    // The public marketing pages work the same way: a real path, one shell. The app
    // picks the page from the path once it boots.
    if (sitePage) relative = '/index.html';
    if (relative.endsWith('/')) relative += 'index.html';

    const target = normalize(join(PUBLIC_DIR, relative));
    if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + sep)) {
      sendError(res, 403, 'Forbidden');
      return;
    }

    if (!existsSync(target)) {
      // A missing file with an extension is a missing asset. Anything else is a URL
      // that has no page: hash routing means the server never needs an SPA fallback,
      // and answering 200 here would turn every typo into a soft 404.
      if (extname(relative)) {
        sendError(res, 404, 'Not found');
        return;
      }
      const body = notFoundDocument();
      res.writeHead(404, {
        ...SECURITY_HEADERS,
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }

    const filePath = target;
    let bytes;
    try {
      bytes = await readFile(filePath);
    } catch {
      sendError(res, 404, 'Not found');
      return;
    }

    if (sitePage && relative === '/index.html' && SITE_PAGE_META[sitePage]) {
      bytes = Buffer.from(injectPageHead(bytes.toString('utf8'), SITE_PAGE_META[sitePage]));
    }

    const type = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream';
    const hashedAsset = filePath.startsWith(join(PUBLIC_DIR, 'assets') + sep) && extname(filePath) !== '.html';
    const cache = hashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache';
    const headers = { ...SECURITY_HEADERS, 'content-type': type, 'cache-control': cache };

    // Content hash, not length: two builds can produce an index.html of identical size,
    // and a length-based tag would then keep serving the previous bundle to the browser.
    const digest = createHash('sha1').update(bytes).digest('base64url');
    const compressible = isCompressible(type);
    const useGzip = compressible && acceptsGzip(req) && bytes.length >= GZIP_MIN_BYTES;
    const etag = useGzip ? `"${digest}-gz"` : `"${digest}"`;
    if (compressible) headers.vary = 'accept-encoding';

    if (req.headers['if-none-match'] === etag) {
      if (useGzip) headers['content-encoding'] = 'gzip';
      res.writeHead(304, headers);
      res.end();
      return;
    }

    let body = bytes;
    if (useGzip) {
      body = gzipCache.get(digest);
      if (!body) {
        body = await gzip(bytes, { level: 6 });
        if (gzipCache.size >= GZIP_CACHE_LIMIT) gzipCache.clear();
        gzipCache.set(digest, body);
      }
      headers['content-encoding'] = 'gzip';
    }

    headers.etag = etag;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function handleRequest(req, res) {
    const rawUrl = req.url || '/';
    if (rawUrl.length > MAX_URL_LENGTH) {
      sendError(res, 414, 'URI too long');
      return;
    }

    const host = req.headers.host || 'localhost';
    let pathname;
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl, `http://${host}`);
      pathname = parsedUrl.pathname;
    } catch {
      sendError(res, 400, 'Bad request');
      return;
    }

    // One canonical origin: `www` and the explicit index document both resolve to the
    // apex URL, so link equity and analytics never split across duplicates.
    const hostname = host.toLowerCase().replace(/:\d+$/, '');
    if (CANONICAL_HOST && hostname === `www.${CANONICAL_HOST}`) {
      res.writeHead(301, {
        ...SECURITY_HEADERS,
        location: `https://${CANONICAL_HOST}${parsedUrl.pathname}${parsedUrl.search}`,
        'cache-control': 'public, max-age=3600',
      });
      res.end();
      return;
    }
    if (pathname === '/index.html') {
      res.writeHead(301, {
        ...SECURITY_HEADERS,
        location: `/${parsedUrl.search}`,
        'cache-control': 'public, max-age=3600',
      });
      res.end();
      return;
    }

    if (pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end('ok');
      return;
    }

    // The entry bundle this deployment serves right now. An open tab compares it with the
    // script it loaded and reloads onto a newer build instead of running a stale one.
    if (pathname === '/api/version') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, {
          ...SECURITY_HEADERS,
          allow: 'GET, HEAD',
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
        });
        res.end();
        return;
      }
      let build = null;
      try {
        const html = await readFile(join(PUBLIC_DIR, 'index.html'), 'utf8');
        const match = html.match(/\/assets\/(index-[A-Za-z0-9_-]+\.js)/);
        if (match) build = match[1];
      } catch {
        // No built shell in this directory: answer with no build rather than an error.
      }
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ build }));
      return;
    }

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      let body;
      try {
        const bodyCap = pathname === '/api/intake' ? INTAKE_BODY_CAP : BODY_CAP;
        body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req, bodyCap);
      } catch (error) {
        if (error?.status === 413) {
          sendError(res, 413, 'payload too large');
        } else {
          sendError(res, 400, 'Bad request');
        }
        return;
      }

      let response;
      try {
        const request = new Request(`http://${host}${rawUrl}`, {
          method: req.method,
          headers: headersOf(req),
          body,
        });
        response = await handleApi({ request, clientIp: addressOf(req, TRUST_PROXY) });
      } catch (error) {
        console.error('[api] unhandled', error);
        sendError(res, 500, JSON.stringify({ error: 'service_unavailable' }), 'application/json');
        return;
      }
      writeResponse(res, response, await response.arrayBuffer());
      return;
    }

    await serveStatic(req, res, pathname);
  }

  // The listener itself is not async: every rejection ends in a response, never an
  // unhandled rejection that would take the process down.
  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((error) => {
      console.error('[server] unhandled request error', error);
      sendError(res, 500, 'Internal server error');
    });
  });

  let closed = false;
  const close = () =>
    new Promise((resolveClose) => {
      if (closed) {
        resolveClose();
        return;
      }
      closed = true;
      server.close(() => {
        try {
          db.close();
        } catch {
          // already closed
        }
        resolveClose();
      });
      setTimeout(() => {
        try {
          db.close();
        } catch {
          // already closed
        }
        resolveClose();
      }, 5000).unref();
    });

  return { server, db, close, publicDir: PUBLIC_DIR, dbPath: DB_PATH, appOrigin: APP_ORIGIN, demoMode: DEMO_MODE };
}
