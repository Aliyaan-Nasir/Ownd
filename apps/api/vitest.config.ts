import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // PGlite runs a WASM Postgres per test; a few files in parallel keep memory reasonable.
    maxWorkers: 4,
  },
});
