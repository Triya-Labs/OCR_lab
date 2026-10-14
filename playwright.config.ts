import { defineConfig, devices } from '@playwright/test';

// End-to-end tests against the real Worker (wrangler dev: static assets + local R2).
// Run `pnpm e2e` (builds first). E2E_NETWORK=1 also runs tests that pull models from Hugging Face.
// Models come from .cache/models (`pnpm models`) through local R2 otherwise.
const PORT = 8788;

export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // Local R2 is seeded from .cache/models first (e2e/seed-r2.mjs), so OCR tests run offline.
    command: `node e2e/seed-r2.mjs && pnpm exec wrangler dev --port ${PORT} --ip 127.0.0.1 --persist-to .wrangler/e2e-state`,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
