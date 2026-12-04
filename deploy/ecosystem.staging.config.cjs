// pm2 definition for the Nexora Books staging instance on the Oracle host.
//
// It runs beside the live site (/root/nexora-busy, port 3301) under its own root and
// port, so a staging release never touches live data or the live pm2 process.
// ship-busy.sh copies this file into $APP_ROOT, so its own directory is the staging
// root: /srv/nexora-staging.
const fs = require('node:fs');
const path = require('node:path');

const APP_ROOT = process.env.NEXORA_BUSY_ROOT || __dirname;
const ENV_FILE = process.env.NEXORA_BUSY_ENV || path.join(APP_ROOT, 'env.secrets');

function readSecrets(secretsPath) {
  try {
    const secrets = {};
    for (const line of fs.readFileSync(secretsPath, 'utf8').split('\n')) {
      const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
      if (match) secrets[match[1]] = match[2];
    }
    return secrets;
  } catch {
    return {};
  }
}

module.exports = {
  apps: [
    {
      name: 'nexora-busy-staging',
      script: `${APP_ROOT}/current/server/index.mjs`,
      cwd: APP_ROOT,
      exec_mode: 'fork',
      instances: 1,
      max_memory_restart: '400M',
      // Keep staging logs next to the staging data instead of the shared ~/.pm2/logs,
      // where they are easy to confuse with the live process.
      out_file: path.join(APP_ROOT, 'logs/out.log'),
      error_file: path.join(APP_ROOT, 'logs/error.log'),
      env: {
        // Read secrets first, then pin the listener, database and document root:
        // copying live's env.secrets here must never point staging at live's port
        // or books. SMTP and verification settings still come through.
        ...readSecrets(ENV_FILE),
        NODE_ENV: 'production',
        PORT: '3302',
        // Traefik reaches the host through the docker0 gateway (10.0.1.1), so bind all
        // host interfaces; the host firewall allows 3302 only from 10.0.0.0/8.
        HOST: '0.0.0.0',
        DB_PATH: `${APP_ROOT}/data/nexora-books.db`,
        PUBLIC_DIR: `${APP_ROOT}/current/dist`,
        APP_ORIGINS: process.env.APP_ORIGINS
          || 'https://staging.nexorasoftwares.space',
        // A public staging host never serves the seeded demo credentials.
        DEMO_MODE: '0',
      },
    },
  ],
};
