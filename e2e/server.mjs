// A disposable production-shaped server for the browser suite: the built SPA,
// a fresh SQLite database per run, demo mode off, and only the loopback origin
// trusted for writes. Playwright starts and stops this process.
//
// With E2E_RAZORPAY=1 the same file also stands in for a deployment that has live
// gateway keys: the key id is published to the browser, and `razorpayFetch` answers
// the two gateway calls in-process so no test ever reaches Razorpay. The keys here are
// fixtures from `fake-gateway.mjs`, shared with the fake checkout sheet in the specs.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexoraServer } from '../server/app.mjs';
import { GATEWAY_KEY_ID, GATEWAY_SECRET, stubRazorpayGateway } from './fake-gateway.mjs';

const PORT = Number(process.env.PORT || 4173);
const HOST = '127.0.0.1';
const BASE_URL = `http://${HOST}:${PORT}`;
const DATA_DIR = mkdtempSync(join(tmpdir(), 'nexora-e2e-'));
const armed = process.env.E2E_RAZORPAY === '1';

const instance = createNexoraServer({
  publicDir: join(process.cwd(), 'dist'),
  dbPath: join(DATA_DIR, 'e2e.db'),
  appOrigins: [BASE_URL],
  demoMode: false,
  superAdminAccounts: process.env.NEXORA_SUPER_ADMIN_ACCOUNTS ?? 'superadmin@cloudbills.in',
  razorpayKeyId: armed ? GATEWAY_KEY_ID : null,
  razorpayKeySecret: armed ? GATEWAY_SECRET : null,
  razorpayFetch: armed ? stubRazorpayGateway() : null,
});

instance.server.once('error', (error) => {
  console.error('[e2e] server failed:', error.message);
  rmSync(DATA_DIR, { recursive: true, force: true });
  process.exit(1);
});

instance.server.listen(PORT, HOST, () => {
  console.log(
    `[e2e] ${BASE_URL} · db ${instance.dbPath} · demo off · razorpay ${armed ? 'stubbed' : 'off'}`,
  );
});

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await instance.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
  process.exit(0);
};

process.on('SIGTERM', stop);
process.on('SIGINT', stop);
