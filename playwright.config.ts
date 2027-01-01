import { defineConfig, devices } from '@playwright/test';

// The e2e gate drives a real browser over the real stack: an isolated
// `taskoid_e2e` database (drop/create/migrate/seed) with `localhost`
// registered as a single-tenant custom domain, serving the built web bundle
// from `entry.node.ts` — the same server production runs. Kept out of
// `pnpm run check` (needs a browser + Postgres); runs as its own CI job.
const PORT = 29390;
const baseURL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: 'e2e',
  tsconfig: './e2e/tsconfig.json',
  testMatch: `${import.meta.dirname}/e2e/*.spec.ts`,
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: 1,
  // The seeded stack is shared; concurrent Chromium workers contend with Postgres on shared hosts.
  workers: 1,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'tsx scripts/e2e-server.ts',
      url: `${baseURL}/api/health`,
      reuseExistingServer: !process.env['CI'],
      timeout: 120_000,
    },
    {
      command: 'tsx scripts/e2e-together-server.ts',
      url: 'http://localhost:29391/api/health',
      reuseExistingServer: !process.env['CI'],
      timeout: 240_000,
    },
    {
      command: 'tsx scripts/e2e-oauth-server.ts',
      url: 'http://localhost:29393/api/health',
      reuseExistingServer: !process.env['CI'],
      timeout: 240_000,
    },
    {
      command: 'tsx scripts/e2e-closed-server.ts',
      url: 'http://localhost:29394/api/health',
      reuseExistingServer: !process.env['CI'],
      timeout: 240_000,
    },
  ],
});
