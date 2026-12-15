import { defineConfig, devices } from "@playwright/test";

/**
 * The same app built for mainnet (mock mode): the network label and switch, market-rate dollars, the deposit flow behind a
 * passkey, the admission gate and withdraw. Its own port (43082) and build folder.
 */
const PORT = Number(process.env.E2E_MAINNET_PORT ?? 43082);
const BASE = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "e2e",
  testMatch: "mainnet.spec.ts",
  outputDir: "test-results/playwright-mainnet",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: BASE, trace: "retain-on-failure", screenshot: "only-on-failure", colorScheme: "light" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: `pnpm exec next dev --port ${PORT}`,
    url: BASE,
    reuseExistingServer: true,
    timeout: 240_000,
    env: {
      NEXT_PUBLIC_OWND_MOCK: "1",
      NEXT_DIST_DIR: ".next-e2e-mainnet",
      NEXT_PUBLIC_OWND_NETWORK: "mainnet",
      NEXT_PUBLIC_USD_PER_CKB: "0.00125",
      NEXT_PUBLIC_USD_RATE_DATE: "2026-12-15",
      NEXT_PUBLIC_OTHER_NETWORK_URL: "https://ownd-rose.vercel.app",
    },
  },
});
