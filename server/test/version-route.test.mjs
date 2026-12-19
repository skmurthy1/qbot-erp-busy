// `/api/version` names the entry bundle the deployment currently serves. A tab left
// open across a release compares its own script tag with this answer and reloads onto
// the new build, so the old bundle cannot keep making routing decisions.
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
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body = null;
          try { body = JSON.parse(text); } catch { /* status-only assertions */ }
          resolve({ status: res.statusCode, headers: res.headers, body, text });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const shell = (entry) =>
  `<!doctype html><html><head><script type="module" crossorigin src="/assets/${entry}"></script></head><body></body></html>`;

async function start(t, { indexHtml } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nexora-version-'));
  const publicDir = join(dir, 'public');
  mkdirSync(publicDir, { recursive: true });
  if (indexHtml !== undefined) writeFileSync(join(publicDir, 'index.html'), indexHtml);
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
  return { port: instance.server.address().port, publicDir };
}

test('names the built entry bundle and forbids caching', async (t) => {
  const { port } = await start(t, { indexHtml: shell('index-Du-SzBiA.js') });
  const res = await call(port, '/api/version');
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(res.headers['content-type'], /application\/json/);
  assert.deepEqual(res.body, { build: 'index-Du-SzBiA.js' });
});

test('reads the build fresh on every request', async (t) => {
  const { port, publicDir } = await start(t, { indexHtml: shell('index-AAAAAAAA.js') });
  assert.equal((await call(port, '/api/version')).body.build, 'index-AAAAAAAA.js');
  writeFileSync(join(publicDir, 'index.html'), shell('index-BBBBBBBB.js'));
  assert.equal((await call(port, '/api/version')).body.build, 'index-BBBBBBBB.js');
});

test('answers null when the directory has no built shell', async (t) => {
  const { port } = await start(t);
  const res = await call(port, '/api/version');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { build: null });
});

test('is read-only', async (t) => {
  const { port } = await start(t, { indexHtml: shell('index-Du-SzBiA.js') });
  const res = await call(port, '/api/version', 'POST');
  assert.equal(res.status, 405);
  assert.equal(res.headers.allow, 'GET, HEAD');
  const head = await call(port, '/api/version', 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.text, '');
});
