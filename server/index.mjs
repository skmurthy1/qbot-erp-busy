// Nexora Books — command-line entry for the self-hosted application.
//
// Configuration is environment only (see README):
//   PORT, HOST, PUBLIC_DIR, DB_PATH, APP_ORIGINS, DEMO_MODE,
//   NEXORA_SMTP_USER, NEXORA_SMTP_PASS
import { createNexoraServer, DEFAULT_APP_ORIGINS, parseOrigins } from './app.mjs';

const PORT = Number(process.env.PORT || 3300);
const HOST = process.env.HOST || '172.17.0.1';
const DEMO_MODE = /^(1|true|yes|on)$/i.test(process.env.DEMO_MODE || '');
const APP_ORIGINS = parseOrigins(process.env.APP_ORIGINS || process.env.APP_ORIGIN || DEFAULT_APP_ORIGINS);

const { server, close, dbPath, appOrigin } = createNexoraServer({
  publicDir: process.env.PUBLIC_DIR || undefined,
  dbPath: process.env.DB_PATH || undefined,
  appOrigins: APP_ORIGINS,
  demoMode: DEMO_MODE,
});

server.listen(PORT, HOST, () => {
  console.log(`[nexora-books] ${appOrigin} on http://${HOST}:${PORT} · db ${dbPath} · demo ${DEMO_MODE ? 'ON' : 'off'}`);
  if (DEMO_MODE) {
    console.warn(
      '[nexora-books] !!! DEMO MODE ENABLED: the shared ERP OTP, console PIN and CA-firm password are accepted. ' +
        'This is for demonstrations only. Unset DEMO_MODE (or set it to 0) on a public host.',
    );
  }
});

let stopping = false;
function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`[nexora-books] ${signal}: shutting down`);
  void close().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
