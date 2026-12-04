// Nexora Books — HTTP application factory.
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
import { createApplication } from './cloud/router.mjs';
import { createSqliteDb } from './cloud-db.mjs';
import { mailReady, sendEmailVerification, sendPasswordReset } from './mail.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** A request line longer than this is rejected before it reaches URL parsing. */
export const MAX_URL_LENGTH = 8 * 1024;

/** Both apex and `www` are trusted for writes; `www` is redirected at the edge. */
export const DEFAULT_APP_ORIGINS = ['https://nexorasoftwares.space', 'https://www.nexorasoftwares.space'];

const BODY_CAP = 2 * 1024 * 1024 + 64 * 1024;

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
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json; charset=utf-8',
};

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'SAMEORIGIN',
};

function readBody(req) {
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
      if (size > BODY_CAP) {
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

  mkdirSync(dirname(DB_PATH), { recursive: true });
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
    mailReady: options.mailReady ?? mailReady,
    sendMail: options.sendMail ?? (async (message) => (message?.kind === 'verify'
      ? sendEmailVerification(message)
      : sendPasswordReset(message))),
  });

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
    if (relative.endsWith('/')) relative += 'index.html';

    const target = normalize(join(PUBLIC_DIR, relative));
    if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + sep)) {
      sendError(res, 403, 'Forbidden');
      return;
    }

    let filePath = target;
    if (!existsSync(filePath)) {
      // A missing file with an extension is a missing asset, not an SPA route.
      if (extname(relative)) {
        sendError(res, 404, 'Not found');
        return;
      }
      filePath = join(PUBLIC_DIR, 'index.html');
    }

    let bytes;
    try {
      bytes = await readFile(filePath);
    } catch {
      sendError(res, 404, 'Not found');
      return;
    }

    const type = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream';
    const hashedAsset = filePath.startsWith(join(PUBLIC_DIR, 'assets') + sep) && extname(filePath) !== '.html';
    const cache = hashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache';
    const headers = { ...SECURITY_HEADERS, 'content-type': type, 'cache-control': cache };

    // Content hash, not length: two builds can produce an index.html of identical size,
    // and a length-based tag would then keep serving the previous bundle to the browser.
    const etag = `"${createHash('sha1').update(bytes).digest('base64url')}"`;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    headers.etag = etag;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : bytes);
  }

  async function handleRequest(req, res) {
    const rawUrl = req.url || '/';
    if (rawUrl.length > MAX_URL_LENGTH) {
      sendError(res, 414, 'URI too long');
      return;
    }

    const host = req.headers.host || 'localhost';
    let pathname;
    try {
      pathname = new URL(rawUrl, `http://${host}`).pathname;
    } catch {
      sendError(res, 400, 'Bad request');
      return;
    }

    if (pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end('ok');
      return;
    }

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      let body;
      try {
        body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req);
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
