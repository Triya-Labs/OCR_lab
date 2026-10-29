import { defineConfig, devices } from '@playwright/test';

// End-to-end tests against the real Worker (wrangler dev: static assets + local R2).
// Run `pnpm e2e` (builds first). Every pack file is put into local R2 first, from .cache/models
// (tools/r2-seed.mjs fetches what is missing from the pinned upstreams), as `pnpm r2:seed` does
// for the real bucket.
const PORT = 8788;

export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `node tools/r2-seed.mjs --local --persist-to .wrangler/e2e-state --quiet && pnpm exec wrangler dev --port ${PORT} --ip 127.0.0.1 --persist-to .wrangler/e2e-state`,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
