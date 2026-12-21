// Regression cover for the request path that used to be able to kill the process:
// a malformed percent escape reached an unguarded decodeURIComponent, and the async
// request handler had no terminal catch. Each case asserts the status *and* that the
// next request is still answered — i.e. the listener survived.
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { request } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { createNexoraServer } from '../app.mjs';

const REPO_PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');

function call(port, path, method = 'GET', extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: { host: `127.0.0.1:${port}`, ...extraHeaders },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            raw,
            body: raw.toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function sendOversizedBody(port, path, size) {
  return new Promise((resolve, reject) => {
    let responded = false;
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'PUT',
        headers: {
          host: `127.0.0.1:${port}`,
          'content-type': 'application/json',
          'content-length': size,
        },
      },
      (res) => {
        responded = true;
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      },
    );
    req.on('error', (error) => {
      if (!responded) reject(error);
    });

    const block = Buffer.alloc(64 * 1024, 0x61);
    let written = 0;
    const pump = () => {
      while (written < size) {
        if (req.destroyed) return;
        const remaining = size - written;
        const piece = remaining >= block.length ? block : block.subarray(0, remaining);
        written += piece.length;
        if (!req.write(piece)) {
          req.once('drain', pump);
          return;
        }
      }
      req.end();
    };
    pump();
  });
}

const SHELL_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <link rel="canonical" href="https://cloudbills.in/" />
    <meta
      name="description"
      content="Home description"
    />
    <meta property="og:url" content="https://cloudbills.in/" />
    <meta property="og:title" content="Home title" />
    <meta
      property="og:description"
      content="Home description"
    />
    <meta name="twitter:title" content="Home title" />
    <meta
      name="twitter:description"
      content="Home description"
    />
    <title>Home title</title>
    <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization"}]}</script>
  </head>
  <body><div id="root"></div></body>
</html>`;

async function start(t, { origins, canonicalHost, shell } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nexora-http-'));
  const publicDir = join(dir, 'public');
  mkdirSync(join(publicDir, 'assets'), { recursive: true });
  writeFileSync(
    join(publicDir, 'index.html'),
    shell ??
      `<!doctype html><title>CloudBills</title>\n${'<!-- padding for the compression check -->\n'.repeat(40)}`,
  );
  writeFileSync(join(publicDir, 'assets', 'app.js'), 'console.log("ok");\n');
  for (const name of ['llms.txt', 'robots.txt', 'sitemap.xml']) {
    copyFileSync(join(REPO_PUBLIC, name), join(publicDir, name));
  }

  const instance = createNexoraServer({
    publicDir,
    dbPath: join(dir, 'data', 'test.db'),
    appOrigins: origins ?? ['http://127.0.0.1'],
    ...(canonicalHost ? { canonicalHost } : {}),
  });
  await new Promise((resolve, reject) => {
    instance.server.once('error', reject);
    instance.server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return instance.server.address().port;
}

test('malformed request paths answer 400 and the server keeps serving', async (t) => {
  const port = await start(t);

  for (const path of ['/%E0%A4', '/%C3', '/%FF%FE']) {
    const response = await call(port, path);
    assert.equal(response.status, 400, `${path} should be rejected`);
    assert.equal(response.body, 'Bad request');
  }

  const health = await call(port, '/healthz');
  assert.equal(health.status, 200);
  assert.equal(health.body, 'ok');

  const root = await call(port, '/');
  assert.equal(root.status, 200);
  assert.match(root.body, /CloudBills/);
});

test('an absurdly long request line answers 414 instead of parsing it', async (t) => {
  const port = await start(t);

  const response = await call(port, `/${'a'.repeat(9000)}`);
  assert.equal(response.status, 414);

  const health = await call(port, '/healthz');
  assert.equal(health.status, 200);
});

test('a body over the cap answers 413 and the server keeps serving', async (t) => {
  const port = await start(t);

  const response = await sendOversizedBody(port, '/api/workspace', 7 * 1024 * 1024);
  assert.equal(response.status, 413);
  assert.equal(response.body, 'payload too large');

  const health = await call(port, '/healthz');
  assert.equal(health.status, 200);
});

// A bill costs ~1,660 bytes (the voucher plus its ledger rows), so two thousand of them push
// the document past 3 MB. Rejecting that size strands the books in one browser, so the gate
// must answer on the body's merits — session or JSON — rather than with 413.
test('a 4 MB workspace body clears the size gate and is not rejected as too large', async (t) => {
  const port = await start(t);

  const response = await sendOversizedBody(port, '/api/workspace', 4 * 1024 * 1024);
  assert.notEqual(response.status, 413, `size gate rejected a book-sized document: ${response.status} ${response.body}`);

  const health = await call(port, '/healthz');
  assert.equal(health.status, 200);
});

test('static assets are cached immutably and missing assets are 404, not the shell', async (t) => {
  const port = await start(t);

  const asset = await call(port, '/assets/app.js');
  assert.equal(asset.status, 200);
  assert.equal(asset.headers['cache-control'], 'public, max-age=31536000, immutable');

  const missing = await call(port, '/assets/missing.js');
  assert.equal(missing.status, 404);

  const route = await call(port, '/some/spa/route');
  assert.equal(route.status, 404, 'an unknown path must not answer 200 with the marketing page');
  assert.match(route.headers['content-type'], /text\/html/);
  assert.match(route.headers['content-security-policy'], /default-src 'self'/);
  assert.match(route.body, /Page not found/);
  assert.match(route.body, /noindex/);

  const page = await call(port, '/index.html');
  assert.equal(page.status, 301);
  assert.equal(page.headers.location, '/');

  for (const path of [
    '/product',
    '/demo',
    '/pricing',
    '/portals',
    '/privacy',
    '/pricing/',
    '/compare',
    '/compare/tally',
    '/compare/busy',
    '/compare/zoho-books',
    '/compare/vyapar',
    '/compare/mybillbook',
    '/compare/tally/',
    '/about',
    '/terms',
    '/refund',
  ]) {
    const sitePage = await call(port, path);
    assert.equal(sitePage.status, 200, `${path} should serve the app shell`);
    assert.match(sitePage.headers['content-type'], /text\/html/);
    assert.match(sitePage.body, /CloudBills/);
  }

  const unknownNearMiss = await call(port, '/productz');
  assert.equal(unknownNearMiss.status, 404, 'a typo near a real page must still 404');

  const compareNearMiss = await call(port, '/compare/tally-prime');
  assert.equal(compareNearMiss.status, 404, 'an unknown comparison slug must 404, not soft-serve home');

  const llms = await call(port, '/llms.txt');
  assert.equal(llms.status, 200);
  assert.match(llms.headers['content-type'], /text\/plain/);
  assert.match(llms.body, /# CloudBills/);
  assert.match(llms.body, /https:\/\/cloudbills\.in\/compare\/tally/);
  assert.match(llms.body, /https:\/\/cloudbills\.in\/terms/);
  assert.match(llms.body, /https:\/\/cloudbills\.in\/refund/);

  const robots = await call(port, '/robots.txt');
  assert.equal(robots.status, 200);
  assert.match(robots.body, /GPTBot/);
  assert.match(robots.body, /Sitemap: https:\/\/cloudbills\.in\/sitemap\.xml/);

  const sitemap = await call(port, '/sitemap.xml');
  assert.equal(sitemap.status, 200);
  for (const loc of [
    'https://cloudbills.in/compare',
    'https://cloudbills.in/compare/busy',
    'https://cloudbills.in/about',
    'https://cloudbills.in/terms',
    'https://cloudbills.in/refund',
  ]) {
    assert.ok(sitemap.body.includes(`<loc>${loc}</loc>`), `sitemap lists ${loc}`);
  }
});

test('the canonical host redirects www to the apex and text responses are gzipped', async (t) => {
  const port = await start(t, { canonicalHost: 'cloudbills.in' });

  const www = await call(port, '/pricing?ref=x', 'GET', { host: 'www.cloudbills.in' });
  assert.equal(www.status, 301);
  assert.equal(www.headers.location, 'https://cloudbills.in/pricing?ref=x');

  const home = await call(port, '/', 'GET', { 'accept-encoding': 'gzip' });
  assert.equal(home.status, 200);
  assert.equal(home.headers['content-encoding'], 'gzip');
  assert.equal(home.headers.vary, 'accept-encoding');
  assert.match(gunzipSync(home.raw).toString('utf8'), /CloudBills/);

  for (const [name, value] of Object.entries({
    'strict-transport-security': /max-age=31536000/,
    'x-content-type-options': /nosniff/,
    'referrer-policy': /strict-origin-when-cross-origin/,
    'permissions-policy': /camera=\(\)/,
  })) {
    assert.match(home.headers[name], value, `${name} should be set on the document`);
  }
});

test('the document policy lets Google sign-in and Drive through and keeps the popup opener alive', async (t) => {
  const port = await start(t);
  const home = await call(port, '/');
  const csp = home.headers['content-security-policy'];

  // The backup screens load Google's library, let it open its own window, then call Drive from the page.
  assert.match(csp, /script-src [^;]*https:\/\/accounts\.google\.com/);
  assert.match(csp, /frame-src [^;]*https:\/\/accounts\.google\.com/);
  assert.match(csp, /connect-src [^;]*https:\/\/accounts\.google\.com/);
  assert.match(csp, /connect-src [^;]*https:\/\/www\.googleapis\.com/);
  assert.equal(home.headers['cross-origin-opener-policy'], 'same-origin-allow-popups');
});

test('each public page gets its own head and FAQ schema in the raw HTML', async (t) => {
  const port = await start(t, { shell: SHELL_HTML });

  const busy = await call(port, '/compare/busy');
  assert.equal(busy.status, 200);
  const busyTitle = '<title>CloudBills vs BUSY — honest comparison &amp; price check</title>';
  assert.ok(busy.body.includes(busyTitle), 'title is the page title');
  assert.ok(
    busy.body.includes('<link rel="canonical" href="https://cloudbills.in/compare/busy"'),
    'canonical points at the page',
  );
  assert.match(busy.body, /<meta name="description" content="CloudBills vs BUSY: direct portal uploads/);
  assert.ok(
    busy.body.includes('<meta property="og:url" content="https://cloudbills.in/compare/busy" />'),
    'og:url follows the canonical',
  );
  assert.ok(
    busy.body.includes(
      '<meta property="og:title" content="CloudBills vs BUSY — honest comparison &amp; price check" />',
    ),
  );
  assert.match(busy.body, /<meta name="twitter:description" content="CloudBills vs BUSY: direct portal uploads/);

  const scripts = [
    ...busy.body.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g),
  ].map((match) => match[1]);
  assert.equal(scripts.length, 2, 'static graph plus route graph');
  assert.equal(JSON.parse(scripts[0])['@graph'][0]['@type'], 'Organization');
  const routeGraph = JSON.parse(scripts[1])['@graph'];
  assert.deepEqual(
    routeGraph.map((node) => node['@type']),
    ['BreadcrumbList', 'FAQPage'],
  );
  assert.ok(routeGraph[1].mainEntity.length >= 3);

  const home = await call(port, '/');
  assert.ok(
    home.body.includes('<title>CloudBills — GST billing software for Indian businesses &amp; CA firms</title>'),
  );
  assert.ok(home.body.includes('<link rel="canonical" href="https://cloudbills.in/"'));
  assert.ok(home.body.includes('data-route-ld'), 'home carries its FAQ schema');
  assert.ok(home.body.includes('"@type":"FAQPage"'));

  const productSlash = await call(port, '/product/');
  assert.equal(productSlash.status, 200);
  assert.ok(productSlash.body.includes('<link rel="canonical" href="https://cloudbills.in/product"'));

  const privacy = await call(port, '/privacy');
  assert.equal(privacy.status, 200);
  assert.ok(privacy.body.includes('<title>Privacy policy · CloudBills</title>'));
  assert.ok(privacy.body.includes('<link rel="canonical" href="https://cloudbills.in/privacy"'));
  assert.ok(!privacy.body.includes('data-route-ld'), 'privacy has no route schema');

  for (const [path, title] of [
    ['/terms', 'Terms of service · CloudBills'],
    ['/refund', 'Cancellation &amp; refund policy · CloudBills'],
  ]) {
    const legal = await call(port, path);
    assert.equal(legal.status, 200, `${path} serves the app shell`);
    assert.ok(legal.body.includes(`<title>${title}</title>`), `${path} carries its own title`);
    assert.ok(
      legal.body.includes(`<link rel="canonical" href="https://cloudbills.in${path}"`),
      `${path} carries its own canonical`,
    );
    assert.ok(!legal.body.includes('data-route-ld'), `${path} has no route schema`);
  }

  const admin = await call(port, '/admin');
  assert.equal(admin.status, 200);
  assert.ok(!admin.body.includes('data-route-ld'), 'admin keeps the static head');
  assert.ok(admin.body.includes('<title>Home title</title>'));

  const unknown = await call(port, '/pricing-2025');
  assert.equal(unknown.status, 404);
});

test('the apex comes from the first allowed origin when no canonical host is given', async (t) => {
  const port = await start(t, {
    origins: ['https://cloudbills.in', 'https://www.cloudbills.in'],
  });

  const www = await call(port, '/product', 'GET', { host: 'www.cloudbills.in' });
  assert.equal(www.status, 301);
  assert.equal(www.headers.location, 'https://cloudbills.in/product');
});

test('the config route reports demo mode as off by default', async (t) => {
  const port = await start(t);

  const response = await call(port, '/api/config');
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), {
    demoMode: false,
    requireEmailVerification: false,
    permissions: { enforce: false, shadow: true, rosterServerOwned: false },
    operatorSessions: true,
    razorpay: { enabled: false, keyId: null },
  });
});
