import { centsToShannons, configureDisplayRate, DEMO_RATE, marketRate, RULES } from "@ownd/core";
import { afterEach, describe, expect, it } from "vitest";
import { badgeHtml, gameUrl } from "../lib/dev/badge";
import { revenueVsAds } from "../lib/dev/money";
import { centsText, dollarsFromCents, previewPlan, priceBounds, slugify } from "../lib/dev/plan";
import { niceTicks } from "../components/dev/charts";

const MAINNET_RATE = marketRate(0.00125, "2026-12-15");

describe("plan preview", () => {
  it("matches the demo profile: $3 and a 147 minute playthrough own at 110 minutes, 3c a minute", () => {
    const p = previewPlan({ priceCents: 300, medianMinutes: 147, freeMinutes: 10 });
    expect(p.errors).toEqual([]);
    expect(p.minutesToOwn).toBe(110);
    expect(p.paidMinutes).toBe(100);
    expect(centsText(p.rateCents)).toBe("3c");
    expect(centsText(p.developerCents)).toBe("2.7c");
    expect(centsText(p.feeCents)).toBe("0.3c");
    expect(p.developerCents + p.feeCents).toBeLessThanOrEqual(p.rateCents + 1e-9);
  });

  it("explains a rate outside 0.5-5c", () => {
    const p = previewPlan({ priceCents: 500, medianMinutes: 20, freeMinutes: 10 });
    expect(p.errors.join(" ")).toMatch(/the rate must be 0.5-5c/);
    const q = previewPlan({ priceCents: 100, medianMinutes: 300, freeMinutes: 0 });
    expect(q.errors.join(" ")).toMatch(/0\.44c a minute/);
  });

  it("asks for numbers when the inputs are not numbers", () => {
    expect(previewPlan({ priceCents: NaN, medianMinutes: 100, freeMinutes: 10 }).errors[0]).toMatch(/Enter a price/);
  });

  it("formats money", () => {
    expect(dollarsFromCents(299)).toBe("$2.99");
    expect(centsText(2.4285)).toBe("2.4c");
    expect(centsText(0)).toBe("0c");
  });

  it("testnet accepts $1-5, the same as the API", () => {
    expect(priceBounds(RULES.testnet.maxPrice)).toEqual({ minCents: 100, maxCents: 500, hint: "$1-5", error: "The price must be between $1 and $5." });
    expect(previewPlan({ priceCents: 600, medianMinutes: 300, freeMinutes: 10 }, RULES.testnet.maxPrice).errors).toEqual(["Price must be between $1 and $5."]);
  });
});

/** Mainnet: 1 CKB = $0.00125, so a cent is 8 CKB, and no game may cost more than 880 CKB. */
describe("plan preview at the mainnet rate and cap", () => {
  afterEach(() => configureDisplayRate(DEMO_RATE.shannonsPerCent));

  it("bounds the price at $1-1.10 (800-880 CKB), as the API does", () => {
    configureDisplayRate(MAINNET_RATE.shannonsPerCent);
    const b = priceBounds(RULES.mainnet.maxPrice);
    expect(b).toEqual({ minCents: 100, maxCents: 110, hint: "$1-1.10 (800-880 CKB)", error: "The price must be between $1 and $1.10 (800-880 CKB)." });
    expect(centsToShannons(b.maxCents)).toBe(RULES.mainnet.maxPrice);
    expect(previewPlan({ priceCents: 110, medianMinutes: 147, freeMinutes: 10 }, RULES.mainnet.maxPrice).errors).toEqual([]);
    expect(previewPlan({ priceCents: 300, medianMinutes: 147, freeMinutes: 10 }, RULES.mainnet.maxPrice).errors).toEqual(["Price must be between $1 and $1.10 (800-880 CKB)."]);
  });

  it("shows the rate and the 90/10 split in cents at the market rate, not as if 1 CKB were 1 cent", () => {
    configureDisplayRate(MAINNET_RATE.shannonsPerCent);
    // Cube Composer on mainnet: $1 (800 CKB) over 35 paid minutes.
    const p = previewPlan({ priceCents: 100, medianMinutes: 60, freeMinutes: 10 }, RULES.mainnet.maxPrice);
    expect(p.errors).toEqual([]);
    expect(centsText(p.rateCents)).toBe("2.9c");
    expect(centsText(p.developerCents)).toBe("2.6c");
    expect(centsText(p.feeCents)).toBe("0.3c");
    expect(p.developerCents + p.feeCents).toBeLessThanOrEqual(p.rateCents + 1e-9);
  });

  it("reads revenue per 1,000 minutes at the market rate", () => {
    configureDisplayRate(MAINNET_RATE.shannonsPerCent);
    // 10,428.57 CKB per 1,000 minutes is about $13.04 at $0.00125, about 4.3x the top of a $1-3 ads range.
    const r = revenueVsAds(1_042_857_142_857n, { low: 100, high: 300 });
    expect(r.owndDollars).toBeCloseTo(13.04, 2);
    expect(r.times.toFixed(1)).toBe("4.3");
    expect(r).toMatchObject({ adsLow: 1, adsHigh: 3 });
    // The same shannons on testnet's demo rate are $104.29.
    configureDisplayRate(DEMO_RATE.shannonsPerCent);
    expect(revenueVsAds(1_042_857_142_857n, { low: 100, high: 300 }).owndDollars).toBeCloseTo(104.29, 2);
    expect(revenueVsAds(0n, { low: 100, high: 300 }).times).toBe(0);
  });
});

describe("slugs, links and the badge", () => {
  it("slugifies titles into valid game links", () => {
    expect(slugify("Elevator Saga")).toBe("elevator-saga");
    expect(slugify("  Café -- Déjà Vu!  ")).toBe("cafe-deja-vu");
    expect(slugify("A".repeat(60)).length).toBeLessThanOrEqual(40);
  });

  it("escapes the badge snippet and links to the game page", () => {
    const url = gameUrl("https://play.ownd.example/", "cube-composer");
    expect(url).toBe("https://play.ownd.example/g/cube-composer");
    const html = badgeHtml(url, 'Tom & "Jerry" <3');
    expect(html).toContain('href="https://play.ownd.example/g/cube-composer"');
    expect(html).toContain("Tom &amp; &quot;Jerry&quot; &lt;3");
    expect(html).toContain("Play on Ownd");
    expect(html).not.toContain("<script");
  });
});

describe("axis ticks", () => {
  it("rounds to clean steps", () => {
    expect(niceTicks(640, 4)).toEqual([0, 200, 400, 600, 800]);
    expect(niceTicks(3, 5)).toEqual([0, 1, 2, 3]);
    expect(niceTicks(0)).toEqual([0, 1]);
  });
});
