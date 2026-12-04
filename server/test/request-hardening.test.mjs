// Regression cover for the request path that used to be able to kill the process:
// a malformed percent escape reached an unguarded decodeURIComponent, and the async
// request handler had no terminal catch. Each case asserts the status *and* that the
// next request is still answered — i.e. the listener survived.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createNexoraServer } from '../app.mjs';

function call(port, path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method, headers: { host: `127.0.0.1:${port}` } },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function start(t) {
  const dir = mkdtempSync(join(tmpdir(), 'nexora-http-'));
  const publicDir = join(dir, 'public');
  mkdirSync(join(publicDir, 'assets'), { recursive: true });
  writeFileSync(join(publicDir, 'index.html'), '<!doctype html><title>Nexora Books</title>');
  writeFileSync(join(publicDir, 'assets', 'app.js'), 'console.log("ok");\n');

  const instance = createNexoraServer({
    publicDir,
    dbPath: join(dir, 'data', 'test.db'),
    appOrigins: ['http://127.0.0.1'],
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
  assert.match(root.body, /Nexora Books/);
});

test('an absurdly long request line answers 414 instead of parsing it', async (t) => {
  const port = await start(t);

  const response = await call(port, `/${'a'.repeat(9000)}`);
  assert.equal(response.status, 414);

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
  assert.equal(route.status, 200);
  assert.match(route.body, /Nexora Books/);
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
  });
});
