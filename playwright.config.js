import { defineConfig, devices } from '@playwright/test'

/**
 * Playwright E2E config (M-8.1).
 *
 * Specs live in ./e2e. The dev server is started automatically via `webServer`
 * unless one is already running on the port (reused locally). CI sets CI=1.
 */
const PORT = 5173
const BASE_URL = process.env.E2E_BASE_URL || `http://localhost:${PORT}`
// Set E2E_CHANNEL=msedge to run the same suite in Microsoft Edge.
const EDGE_CHANNEL = process.env.E2E_CHANNEL === 'msedge'

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure'
  },
  projects: [
    {
      name: EDGE_CHANNEL ? 'msedge' : 'chromium',
      use: { ...devices['Desktop Chrome'], ...(EDGE_CHANNEL ? { channel: 'msedge' } : {}) }
    }
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: 'npm run dev',
        url: BASE_URL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000
      }
})
