// CloudBills — command-line entry for the self-hosted application.
//
// Configuration is environment only (see README):
//   PORT, HOST, PUBLIC_DIR, DB_PATH, APP_ORIGINS, DEMO_MODE, TRUST_PROXY,
//   REQUIRE_EMAIL_VERIFICATION, NEXORA_SMTP_USER, NEXORA_SMTP_PASS
import { createNexoraServer, DEFAULT_APP_ORIGINS, parseOrigins } from './app.mjs';

const PORT = Number(process.env.PORT || 3300);
const HOST = process.env.HOST || '172.17.0.1';
const DEMO_MODE = /^(1|true|yes|on)$/i.test(process.env.DEMO_MODE || '');
const REQUIRE_EMAIL_VERIFICATION = /^(1|true|yes|on)$/i.test(process.env.REQUIRE_EMAIL_VERIFICATION || '');
// Permission mechanism, not enforcement. The shadow classifier is on so staging can
// show what a future gate would decide; PERMISSIONS_ENFORCE stays 0 until that
// evidence is reviewed and the owner opt-in exists in the UI.
const PERMISSIONS_ENFORCE = /^(1|true|yes|on)$/i.test(process.env.PERMISSIONS_ENFORCE || '');
const PERMISSIONS_SHADOW = !/^(0|false|no|off)$/i.test(process.env.PERMISSIONS_SHADOW || '1');
const ROSTER_SERVER_OWNED = /^(1|true|yes|on)$/i.test(process.env.ROSTER_SERVER_OWNED || '');
const OPERATOR_IDLE_MINUTES = Number(process.env.OPERATOR_IDLE_MINUTES || 15);
// Caddy is the only intended peer; set TRUST_PROXY=0 to ignore forwarded headers.
const TRUST_PROXY = !/^(0|false|no|off)$/i.test(process.env.TRUST_PROXY || '1');
const APP_ORIGINS = parseOrigins(process.env.APP_ORIGINS || process.env.APP_ORIGIN || DEFAULT_APP_ORIGINS);

const { server, close, dbPath, appOrigin } = createNexoraServer({
  publicDir: process.env.PUBLIC_DIR || undefined,
  dbPath: process.env.DB_PATH || undefined,
  appOrigins: APP_ORIGINS,
  demoMode: DEMO_MODE,
  requireEmailVerification: REQUIRE_EMAIL_VERIFICATION,
  permissionsEnforce: PERMISSIONS_ENFORCE,
  permissionsShadow: PERMISSIONS_SHADOW,
  rosterServerOwned: ROSTER_SERVER_OWNED,
  operatorIdleMinutes: OPERATOR_IDLE_MINUTES,
  trustProxy: TRUST_PROXY,
  superAdminAccounts: process.env.NEXORA_SUPER_ADMIN_ACCOUNTS || '',
});

server.listen(PORT, HOST, () => {
  console.log(`[cloudbills] ${appOrigin} on http://${HOST}:${PORT} · db ${dbPath} · demo ${DEMO_MODE ? 'ON' : 'off'}` +
  ` · permissions ${PERMISSIONS_ENFORCE ? 'ENFORCE' : 'shadow'}${PERMISSIONS_SHADOW ? '' : ' (logging off)'}`);
  if (DEMO_MODE) {
    console.warn(
      '[cloudbills] !!! DEMO MODE ENABLED: the shared ERP OTP, console PIN and CA-firm password are accepted. ' +
        'This is for demonstrations only. Unset DEMO_MODE (or set it to 0) on a public host.',
    );
  }
});

let stopping = false;
function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`[cloudbills] ${signal}: shutting down`);
  void close().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
