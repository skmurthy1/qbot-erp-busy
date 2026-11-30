// pm2 definition for the self-hosted Nexora Books ERP.
//
// Secrets are read from a file outside every release, so a rollback to an older release
// never rolls the mail password back with it.
const fs = require('node:fs');

const APP_ROOT = process.env.NEXORA_BUSY_ROOT || '/root/nexora-busy';
const ENV_FILE = process.env.NEXORA_BUSY_ENV || `${APP_ROOT}/env.secrets`;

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
        // Caddy runs in Docker and reaches the host through this bridge address.
        HOST: '172.17.0.1',
        DB_PATH: `${APP_ROOT}/data/nexora-books.db`,
        PUBLIC_DIR: `${APP_ROOT}/current/dist`,
        APP_ORIGINS: [
          'https://nexorasoftwares.space',
          'https://www.nexorasoftwares.space',
          'https://busy.189-72-183-121.sslip.io',
        ].join(','),
        ...readSecrets(ENV_FILE),
      },
    },
  ],
};
