// pm2 definition for the self-hosted Nexora Books ERP.
//
// Secrets are read from a file outside every release, so a rollback to an older release
// never rolls the mail password back with it.
const fs = require('node:fs');
const path = require('node:path');

// ship-busy.sh copies this file into $APP_ROOT, so its own directory is the release
// root: /root/nexora-busy for live on the Oracle host, /srv/nexora for the bootstrap layout.
const APP_ROOT = process.env.NEXORA_BUSY_ROOT || __dirname;
const ENV_FILE = process.env.NEXORA_BUSY_ENV || path.join(APP_ROOT, 'env.secrets');

function readSecrets(path) {
  try {
    const secrets = {};
    for (const line of fs.readFileSync(path, 'utf8').split('\n')) {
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
      name: 'nexora-busy',
      script: `${APP_ROOT}/current/server/index.mjs`,
      cwd: APP_ROOT,
      exec_mode: 'fork',
      instances: 1,
      max_memory_restart: '400M',
      env: {
        NODE_ENV: 'production',
        PORT: '3301',
        // Traefik runs in Docker and reaches the host through the docker0 gateway
        // (10.0.1.1), so bind every host interface. The firewall allows 3301 only
        // from 10.0.0.0/8.
        HOST: '0.0.0.0',
        DB_PATH: `${APP_ROOT}/data/nexora-books.db`,
        PUBLIC_DIR: `${APP_ROOT}/current/dist`,
        // Set APP_ORIGINS in env.secrets (comma-separated) when the public hostnames
        // change. No deployment address is baked in here.
        APP_ORIGINS: process.env.APP_ORIGINS
          || 'https://nexorasoftwares.space,https://www.nexorasoftwares.space',
        // Demo mode is off unless env.secrets explicitly turns it on. The fixed OTP,
        // console PIN and seeded credentials are rejected while it is off.
        DEMO_MODE: '0',
        ...readSecrets(ENV_FILE),
      },
    },
  ],
};
