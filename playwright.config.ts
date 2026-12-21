import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;
const BASE_URL = `http://127.0.0.1:${PORT}`;
/** Second server on the same code, armed with fake Razorpay keys and a stubbed gateway. */
const GATEWAY_PORT = 4181;
const GATEWAY_URL = `http://127.0.0.1:${GATEWAY_PORT}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'node e2e/server.mjs',
      url: `${BASE_URL}/api/health`,
      timeout: 120_000,
      reuseExistingServer: !process.env.CI,
      env: {
        PORT: String(PORT),
        // Every test signs up and signs in from loopback; the address windows would
        // otherwise block the last specs of a full run while the product behaviour is fine.
        NEXORA_REGISTER_IP_LIMIT: '250',
        NEXORA_LOGIN_IP_LIMIT: '250',
      },
    },
    {
      command: 'node e2e/server.mjs',
      url: `${GATEWAY_URL}/api/health`,
      timeout: 120_000,
      reuseExistingServer: !process.env.CI,
      env: {
        PORT: String(GATEWAY_PORT),
        E2E_RAZORPAY: '1',
        NEXORA_REGISTER_IP_LIMIT: '250',
        NEXORA_LOGIN_IP_LIMIT: '250',
      },
    },
  ],
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
