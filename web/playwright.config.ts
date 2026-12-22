import { defineConfig, devices } from '@playwright/test'
import { OWNER_STATE, localStack } from './e2e/stack'

const stack = localStack()
const PORT = 3100
const YAHOO_STUB = 'http://127.0.0.1:3101'

/**
 * Browser tests against the local Supabase stack and a production build of the dashboard. The
 * tests share one database, so they run one at a time. On Windows they use the installed Edge;
 * elsewhere (CI) Playwright's Chromium (`npx playwright install chromium`).
 */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    channel: process.platform === 'win32' ? 'msedge' : undefined,
    locale: 'en-CA',
    timezoneId: 'America/Toronto',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    {
      name: 'desktop',
      dependencies: ['setup'],
      use: { ...devices['Desktop Chrome'], channel: process.platform === 'win32' ? 'msedge' : undefined, storageState: OWNER_STATE },
    },
  ],
  webServer: [
    // Yahoo's chart endpoint for the 1D charts, so no test calls Yahoo (e2e/yahoo-stub.mjs)
    { command: 'node e2e/yahoo-stub.mjs', url: `${YAHOO_STUB}/health`, reuseExistingServer: !process.env.CI },
    {
      command: `npm run build && npx next start -p ${PORT}`,
      // The icon is served before any page exists, and the proxy lets it through.
      url: `http://127.0.0.1:${PORT}/icon.svg`,
      reuseExistingServer: !process.env.CI,
      timeout: 240_000,
      // E2E_CLOCK lets a test pin the server's clock with a cookie (lib/clock.ts), so time-of-day pages test at any hour.
      // ALPACA_*: the flags' overnight Price now asks the stub too (lib/overnight-now.ts), with stand-in keys.
      env: {
        SUPABASE_URL: stack.API_URL,
        SUPABASE_PUBLISHABLE_KEY: stack.PUBLISHABLE_KEY,
        YAHOO_CHART_URL: YAHOO_STUB,
        ALPACA_DATA_URL: YAHOO_STUB,
        ALPACA_API_KEY_ID: 'e2e-key-id',
        ALPACA_API_SECRET_KEY: 'e2e-key-secret',
        E2E_CLOCK: '1',
      },
    },
  ],
})
