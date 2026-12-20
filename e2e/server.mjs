// A disposable production-shaped server for the browser suite: the built SPA,
// a fresh SQLite database per run, demo mode off, and only the loopback origin
// trusted for writes. Playwright starts and stops this process.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexoraServer } from '../server/app.mjs';

const PORT = Number(process.env.PORT || 4173);
const HOST = '127.0.0.1';
const BASE_URL = `http://${HOST}:${PORT}`;
const DATA_DIR = mkdtempSync(join(tmpdir(), 'nexora-e2e-'));

const instance = createNexoraServer({
  publicDir: join(process.cwd(), 'dist'),
  dbPath: join(DATA_DIR, 'e2e.db'),
  appOrigins: [BASE_URL],
  demoMode: false,
  superAdminAccounts: process.env.NEXORA_SUPER_ADMIN_ACCOUNTS ?? 'superadmin@cloudbills.in',
});

instance.server.once('error', (error) => {
  console.error('[e2e] server failed:', error.message);
  rmSync(DATA_DIR, { recursive: true, force: true });
  process.exit(1);
});

instance.server.listen(PORT, HOST, () => {
  console.log(`[e2e] ${BASE_URL} · db ${instance.dbPath} · demo off`);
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
