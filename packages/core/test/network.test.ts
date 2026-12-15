import { afterEach, describe, expect, it } from "vitest";
import { addressNetwork, CHAINS, ckb, configureDisplayRate, centsToShannons, DEMO_RATE, formatUsd, marketRate, planPrice, priceRange, priceRangeText, RULES, shannonsToCents, validatePlan } from "../src";

afterEach(() => configureDisplayRate(DEMO_RATE.shannonsPerCent));

describe("network profiles", () => {
  it("each chain has its own genesis hash, address prefix and invoice currency", () => {
    expect(CHAINS.testnet).toMatchObject({ addressPrefix: "ckt", invoiceCurrency: "Fibt" });
    expect(CHAINS.mainnet).toMatchObject({ addressPrefix: "ckb", invoiceCurrency: "Fibb", chainHash: "0x92b197aa1fba0f63633922c61c92375c9c074a93e85963554f5499fe1450d0e5" });
    expect(CHAINS.testnet.chainHash).not.toBe(CHAINS.mainnet.chainHash);
  });

  it("mainnet rules never sponsor, ask for a passkey before a deposit and cap prices", () => {
    expect(RULES.mainnet).toMatchObject({ sponsor: false, deposit: true, passkeyBeforeDeposit: true });
    expect(RULES.mainnet.channelFunding - ckb(100)).toBeGreaterThanOrEqual(RULES.mainnet.maxPrice); // a capped game fits one channel after its reserve
    expect(RULES.mainnet.suggestedDeposit).toBeGreaterThan(RULES.mainnet.channelNeed);
    expect(RULES.testnet.sponsor).toBe(true);
  });

  it("reads the network from an address prefix", () => {
    expect(addressNetwork("ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqfwtel5v6fhp5qa5aerrgdv4vr5pwc83hsm3gds4")).toBe("testnet");
    expect(addressNetwork("ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqfwtel5v6fhp5qa5aerrgdv4vr5pwc83hsm3gds4")).toBe("mainnet");
    expect(addressNetwork("0x1234")).toBeNull();
  });
});

describe("display rate", () => {
  it("a market rate converts dollars and CKB both ways", () => {
    const r = marketRate(0.00125, "2026-12-15");
    expect(r.shannonsPerCent).toBe(ckb(8));
    configureDisplayRate(r.shannonsPerCent);
    expect(centsToShannons(100)).toBe(ckb(800));
    expect(shannonsToCents(ckb(800))).toBe(100);
    expect(formatUsd(ckb(800))).toBe("$1.00");
    expect(formatUsd(ckb(4), { centsBelowDollar: true })).toBe("0.5c");
  });

  it("plan validation follows the active rate", () => {
    configureDisplayRate(marketRate(0.00125, "2026-12-15").shannonsPerCent);
    expect(validatePlan(planPrice({ priceShannons: ckb(800), medianMinutes: 60, freeMinutes: 10 }))).toEqual([]);
    expect(validatePlan(planPrice({ priceShannons: ckb(100), medianMinutes: 60, freeMinutes: 10 })).join(" ")).toMatch(/between \$1 and \$5 \(800-4000 CKB\)/);
  });

  it("the price range is LIMITS at the display rate, capped by the network's highest price", () => {
    // Testnet: 1 CKB shown as 1 cent, and its 100,000 CKB cap never binds.
    expect(priceRange(RULES.testnet.maxPrice)).toEqual({ min: ckb(100), max: ckb(500) });
    expect(priceRangeText(priceRange(RULES.testnet.maxPrice))).toBe("between $1 and $5");
    configureDisplayRate(marketRate(0.00125, "2026-12-15").shannonsPerCent);
    // Mainnet: $1 is 800 CKB and the 880 CKB cap ($1.10) is the top.
    const main = priceRange(RULES.mainnet.maxPrice);
    expect(main).toEqual({ min: ckb(800), max: ckb(880) });
    expect(priceRangeText(main)).toBe("between $1 and $1.10 (800-880 CKB)");
    const plan = (n: number) => planPrice({ priceShannons: ckb(n), medianMinutes: 147, freeMinutes: 10 });
    expect(validatePlan(plan(880), RULES.mainnet.maxPrice)).toEqual([]);
    expect(validatePlan(plan(881), RULES.mainnet.maxPrice)).toEqual(["Price must be between $1 and $1.10 (800-880 CKB)."]);
    expect(validatePlan(plan(799), RULES.mainnet.maxPrice)).toEqual(["Price must be between $1 and $1.10 (800-880 CKB)."]);
    // Without the network's cap only LIMITS apply: $2 (1,600 CKB) passes.
    expect(validatePlan(plan(1600))).toEqual([]);
  });

  it("rejects nonsense rates", () => {
    expect(() => marketRate(0, "2026-12-15")).toThrow();
    expect(() => marketRate(0.001, "yesterday")).toThrow();
    expect(() => configureDisplayRate(0n)).toThrow();
  });
});
