import { defineConfig, devices } from '@playwright/test';

// The e2e gate drives a real browser over the real stack: an isolated
// `taskoid_e2e` database (drop/create/migrate/seed) with `localhost`
// registered as a single-tenant custom domain, serving the built web bundle
// from `entry.node.ts` — the same server production runs. Kept out of
// `pnpm run check` (needs a browser + Postgres); runs as its own CI job.
const PORT = 46390;
const baseURL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: 'e2e',
  tsconfig: './e2e/tsconfig.json',
  testMatch: `${import.meta.dirname}/e2e/*.spec.ts`,
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: 1,
  // CI runners are slower and have fewer cores than dev machines: serial
  // workers avoid sign-in/db contention, and the default 5s expect timeout
  // is the classic source of CI-only flakes.
  ...(process.env['CI'] ? { workers: 1 } : {}),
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
  webServer: {
    command: 'tsx scripts/e2e-server.ts',
    url: `${baseURL}/api/health`,
    reuseExistingServer: !process.env['CI'],
    timeout: 120_000,
  },
});
