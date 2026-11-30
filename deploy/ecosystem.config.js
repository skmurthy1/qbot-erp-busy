// Nexora Books — pm2 service definition.
//
// cwd is the `current` symlink, never a release directory: `pm2 reload`
// re-spawns from this path string, so flipping the symlink is what changes the
// running code. That is the whole zero-downtime trick on a single box.
//
// One instance only. better-sqlite3 opens data/nexora.db in WAL mode from this
// process, so two instances (cluster mode) would fight over the same file.
//
// APP_ROOT and APP_BIND_HOST come from the environment so the same file works
// on Lightsail (/home/ubuntu/nexora + 127.0.0.1) and on a VPS that already has
// a reverse proxy in Docker (e.g. /root/nexora + 172.17.0.1, where Caddy
// reaches the app through host.docker.internal).
const APP_ROOT = process.env.APP_ROOT || '/home/ubuntu/nexora';
const BIND_HOST = process.env.APP_BIND_HOST || '127.0.0.1';
// The one piece of state a deploy must never touch. It lives beside releases/,
// not inside a release, so the database survives every deploy and rollback.
const DB_PATH = process.env.NEXORA_DB_PATH || `${APP_ROOT}/data/nexora.db`;

// Secrets ride beside releases/, never inside one: a deploy replaces
// releases/<ts> wholesale, so a SMTP password stored there would vanish on the
// next ship. The file is chmod 600, owned by root, and never in git.
const fs = require('fs');
function readEnvFile(file) {
  try {
    const out = {};
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (!match || line.trim().startsWith('#')) continue;
      out[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
    }
    return out;
  } catch {
    return {};
  }
}
const SECRETS = readEnvFile(process.env.NEXORA_ENV_FILE || `${APP_ROOT}/env.secrets`);

module.exports = {
  apps: [
    {
      name: 'nexora',
      cwd: `${APP_ROOT}/current`,
      // Called directly, with an explicit bind address. Verified against
      // node_modules/next/dist/bin/next: `-H, --hostname` defaults to
      // 0.0.0.0 and PORT is the only option with an env fallback —
      // process.env.HOSTNAME is NOT read, so setting it would have left the
      // app on a public interface with only the cloud firewall in front.
      // interpreter:'none' makes pm2 exec node itself, so signals reach Next
      // without an npm-shim layer in between.
      script: 'node',
      args: `node_modules/next/dist/bin/next start -H ${BIND_HOST} -p 3000`,
      interpreter: 'none',
      instances: 1,
      exec_mode: 'fork',

      env: {
        // NODE_ENV=production is what makes the session cookie secure:true
        // (src/lib/server/session.ts:158).
        NODE_ENV: 'production',
        NEXORA_DB_PATH: DB_PATH,
        ...SECRETS,
      },

      // Give SQLite a chance to checkpoint and close on reload/restart.
      wait_ready: false,
      kill_timeout: 10000,
      listen_timeout: 15000,
      restart_delay: 2000,
      max_restarts: 10,
      min_uptime: '10s',

      // A 2 GB plan has room for roughly this much after the OS and nginx.
      max_memory_restart: '700M',

      error_file: `${APP_ROOT}/logs/app-error.log`,
      out_file: `${APP_ROOT}/logs/app-out.log`,
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
    },
  ],
};