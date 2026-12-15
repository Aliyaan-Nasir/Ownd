// @vitest-environment node
import type { GamePublic } from "@ownd/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Modules as a mainnet build sees them (NEXT_PUBLIC_OWND_NETWORK=mainnet at the market rate): their defaults follow the
 * deployment's rules and rate, and the agent-facing copy says what mainnet does.
 */
beforeAll(() => {
  vi.stubEnv("NEXT_PUBLIC_OWND_NETWORK", "mainnet");
  vi.stubEnv("NEXT_PUBLIC_USD_PER_CKB", "0.00125");
  vi.stubEnv("NEXT_PUBLIC_USD_RATE_DATE", "2026-12-15");
  vi.resetModules();
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const GAME = {
  slug: "cube-composer",
  title: "Cube Composer",
  authorCredit: "David Peter",
  licenceSpdx: "MIT",
  priceShannons: "80000000000",
  rateShannons: "2285714285",
  freeMinutes: 10,
  minutesToOwn: 45,
} as GamePublic;

describe("a mainnet build", () => {
  it("the developer form's bounds and preview use mainnet's rate and 880 CKB cap", async () => {
    const { priceBounds, previewPlan } = await import("../lib/dev/plan");
    expect(priceBounds()).toMatchObject({ minCents: 100, maxCents: 110, hint: "$1-1.10 (800-880 CKB)" });
    expect(previewPlan({ priceCents: 200, medianMinutes: 147, freeMinutes: 10 }).errors).toEqual(["Price must be between $1 and $1.10 (800-880 CKB)."]);
  });

  it("llms.txt prices at the market rate and says a few cents a minute; minute 10 is one tap", async () => {
    const { llmsFullTxt, llmsTxt } = await import("../lib/llms");
    const short = llmsTxt([GAME]);
    expect(short).toContain("then the page pays a few cents for each minute");
    expect(short).not.toMatch(/fraction of a cent/);
    expect(short).toContain("$1.00 to own, 2.9c a minute");
    const full = llmsFullTxt([GAME]);
    expect(full).toContain("and a daily budget. One tap approves; after that there is nothing to confirm each minute.");
    expect(full).not.toContain("One passkey approval");
  });
});
