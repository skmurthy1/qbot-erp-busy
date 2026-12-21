// Both per-address ceilings are read when the limiter module loads, so each case is
// checked in a child process that carries the environment. The browser suite signs up
// and signs in from one loopback address dozens of times over a few minutes; a
// deployment must be able to raise the address windows for that host without moving the
// per-account windows, which are what bound password guessing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LIMITER = pathToFileURL(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'cloud', 'limiter.mjs'),
).href;

function ceilings(env) {
  const printed = execFileSync(
    process.execPath,
    ['-e', `import(${JSON.stringify(LIMITER)}).then((m) => console.log(JSON.stringify(m.LIMITS)))`],
    {
      // Cleared first so the runner's own environment cannot answer for the defaults.
      env: { ...process.env, NEXORA_LOGIN_IP_LIMIT: '', NEXORA_REGISTER_IP_LIMIT: '', ...env },
      encoding: 'utf8',
    },
  );
  return JSON.parse(printed);
}

test('the published defaults for both address windows hold', () => {
  const limits = ceilings({});
  assert.equal(limits.loginIp.maxAttempts, 30);
  assert.equal(limits.registerIp.maxAttempts, 10);
});

test('a deployment can raise both address windows together', () => {
  const limits = ceilings({ NEXORA_LOGIN_IP_LIMIT: '250', NEXORA_REGISTER_IP_LIMIT: '300' });
  assert.equal(limits.loginIp.maxAttempts, 250);
  assert.equal(limits.registerIp.maxAttempts, 300);
});

test('a non-numeric override leaves a window at its default rather than open', () => {
  const limits = ceilings({ NEXORA_LOGIN_IP_LIMIT: 'all', NEXORA_REGISTER_IP_LIMIT: 'all' });
  assert.equal(limits.loginIp.maxAttempts, 30);
  assert.equal(limits.registerIp.maxAttempts, 10);
});

test('the per-account windows do not move with an address override', () => {
  const limits = ceilings({ NEXORA_LOGIN_IP_LIMIT: '250', NEXORA_REGISTER_IP_LIMIT: '300' });
  assert.equal(limits.login.maxAttempts, 10);
  assert.equal(limits.register.maxAttempts, 5);
});
