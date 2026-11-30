// Nexora Books — production host for the single-page ERP and its cloud application.
//
// One process serves two things:
//   1. the built SPA (`dist/`) with its assets, and
//   2. the cloud application under `/api/*` — accounts, the per-account workspace
//      document and password reset — using the same router the Qoder-hosted build
//      runs, against a local SQLite file.
//
// Configuration is environment only (see deploy/README):
//   PORT, HOST, PUBLIC_DIR, DB_PATH, APP_ORIGIN, NEXORA_SMTP_USER, NEXORA_SMTP_PASS
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApplication } from './cloud/router.mjs';
import { createSqliteDb } from './cloud-db.mjs';
import { sendPasswordReset } from './mail.mjs';

const here = dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT || 3300);
const HOST = process.env.HOST || '172.17.0.1';
const PUBLIC_DIR = resolve(process.env.PUBLIC_DIR || join(here, '..', 'dist'));
const DB_PATH = resolve(process.env.DB_PATH || join(here, '..', 'data', 'nexora-books.db'));
// A site can answer on its apex and its `www` host; both are trusted for writes.
const APP_ORIGINS = (process.env.APP_ORIGINS || process.env.APP_ORIGIN || 'https://nexorasoftwares.space')
  .split(',')
  .map((origin) => origin.trim().replace(/\/+$/, ''))
  .filter(Boolean);
const APP_ORIGIN = APP_ORIGINS[0];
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

mkdirSync(dirname(DB_PATH), { recursive: true });
const schema = readFileSync(join(here, 'schema.sql'), 'utf8');
const db = createSqliteDb(DB_PATH, schema);

// Older databases predate the reset-by-email column; add it in place, never rebuild.
const userColumns = db.raw.prepare('PRAGMA table_info(users)').all();
if (!userColumns.some((column) => column.name === 'email')) {
  db.raw.exec('ALTER TABLE users ADD COLUMN email TEXT');
}

const handleApi = createApplication({
  db,
  publicOrigins: APP_ORIGINS,
  sendMail: async ({ to, link, account, expiresMinutes }) =>
    sendPasswordReset({ to, link, account, expiresMinutes }),
});

function readBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_CAP) {
        rejectBody(Object.assign(new Error('payload_too_large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', rejectBody);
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

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { ...SECURITY_HEADERS, allow: 'GET, HEAD' });
    res.end();
    return;
  }

  let relative = decodeURIComponent(pathname);
  if (relative.endsWith('/')) relative += 'index.html';
  const target = normalize(join(PUBLIC_DIR, relative));
  if (!target.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, SECURITY_HEADERS);
    res.end('Forbidden');
    return;
  }

  let filePath = target;
  if (!existsSync(filePath) || !extname(filePath)) {
    // The application is a hash-routed SPA: every unknown path is the shell.
    filePath = join(PUBLIC_DIR, 'index.html');
  }

  let bytes;
  try {
    bytes = await readFile(filePath);
  } catch {
    res.writeHead(404, { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const type = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream';
  const hashedAsset = filePath.includes(`${'assets'}`) && extname(filePath) !== '.html';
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

const server = createServer(async (req, res) => {
  const host = req.headers.host || 'localhost';
  const url = new URL(req.url || '/', `http://${host}`);
  const pathname = url.pathname;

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
      res.writeHead(error.status || 413, { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' });
      res.end('payload too large');
      return;
    }

    let response;
    try {
      const request = new Request(`http://${host}${req.url}`, {
        method: req.method,
        headers: headersOf(req),
        body,
      });
      response = await handleApi({ request });
    } catch (error) {
      console.error('[api] unhandled', error);
      res.writeHead(500, { ...SECURITY_HEADERS, 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'service_unavailable' }));
      return;
    }
    writeResponse(res, response, await response.arrayBuffer());
    return;
  }

  await serveStatic(req, res, pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`[nexora-books] ${APP_ORIGIN} on http://${HOST}:${PORT} · db ${DB_PATH}`);
});

function shutdown() {
  server.close(() => {
    try {
      db.close();
    } catch {
      // already closed
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
