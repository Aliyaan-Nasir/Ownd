import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests run against the mock-mode dev server (in-memory API, FakeWallet, stand-in games
 * served from <slug>.games.localhost). Ports 43080-43084 only: this machine is shared.
 */
const PORT = Number(process.env.E2E_PORT ?? 43081);
const BASE = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "e2e",
  // The mainnet build has its own config (playwright.mainnet.config.ts).
  testIgnore: "mainnet.spec.ts",
  outputDir: "test-results/playwright",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: BASE,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    colorScheme: "light",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: `pnpm exec next dev --port ${PORT}`,
    url: BASE,
    reuseExistingServer: true,
    timeout: 240_000,
    // Its own build folder: a `next dev` on the `.next` of a production build fails to resolve next/font.
    env: { NEXT_PUBLIC_OWND_MOCK: "1", NEXT_DIST_DIR: ".next-e2e" },
  },
});
