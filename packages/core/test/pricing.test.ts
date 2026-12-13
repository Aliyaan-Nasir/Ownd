import { describe, expect, it } from "vitest";
import {
  DEMO_PLAN,
  OWND_FEE_PPM,
  averageRate,
  ckb,
  forwardingFee,
  formatCkb,
  formatUsd,
  maxFeeRatePerThousand,
  minuteCharge,
  minutesToOwn,
  ownership,
  paidTotal,
  planPrice,
  splitCharge,
  validatePlan,
} from "../src";

describe("plan", () => {
  it("matches the demo profile", () => {
    expect(DEMO_PLAN.minutesToOwn).toBe(110);
    expect(DEMO_PLAN.paidMinutes).toBe(100);
    expect(averageRate(DEMO_PLAN)).toBe(ckb(3));
    expect(validatePlan(DEMO_PLAN)).toEqual([]);
  });

  it("matches the $2.99, 3-hour example", () => {
    const plan = planPrice({ priceShannons: ckb(299), medianMinutes: 180, freeMinutes: 10 });
    expect(plan.minutesToOwn).toBe(135);
    expect(plan.paidMinutes).toBe(125);
    expect(Number(averageRate(plan)) / 1e8).toBeCloseTo(2.392, 3);
  });

  it("rounds minutes to own", () => {
    expect(minutesToOwn(147)).toBe(110);
    expect(minutesToOwn(20)).toBe(15);
    expect(minutesToOwn(30)).toBe(23);
  });

  it("rejects out-of-range plans", () => {
    expect(validatePlan(planPrice({ priceShannons: ckb(50), medianMinutes: 147, freeMinutes: 10 }))).toHaveLength(1);
    expect(validatePlan(planPrice({ priceShannons: ckb(300), medianMinutes: 20, freeMinutes: 20 }))[0]).toMatch(/fewer than/);
    // $5 over 5 paid minutes is 100c/min: rate too high
    expect(validatePlan(planPrice({ priceShannons: ckb(500), medianMinutes: 20, freeMinutes: 10 })).join()).toMatch(/rate must be/);
    // $1 over 290 paid minutes is 0.34c/min: rate too low
    expect(validatePlan(planPrice({ priceShannons: ckb(100), medianMinutes: 400, freeMinutes: 10 })).join()).toMatch(/playthrough|rate/);
  });
});

describe("minute charges", () => {
  it("sum to exactly the price for awkward prices", () => {
    for (const [price, median, free] of [
      [ckb(299), 180, 10],
      [ckb("2.99999999"), 147, 10],
      [ckb(100), 41, 7],
      [ckb(500), 300, 0],
    ] as const) {
      const plan = planPrice({ priceShannons: price, medianMinutes: median, freeMinutes: free });
      let sum = 0n;
      for (let k = 1; k <= plan.paidMinutes; k++) sum += minuteCharge(plan, k);
      expect(sum).toBe(price);
      expect(paidTotal(plan, plan.paidMinutes)).toBe(price);
    }
  });

  it("differ by at most one shannon", () => {
    const plan = planPrice({ priceShannons: ckb(299), medianMinutes: 180, freeMinutes: 10 });
    const charges = Array.from({ length: plan.paidMinutes }, (_, i) => minuteCharge(plan, i + 1));
    const min = charges.reduce((a, b) => (a < b ? a : b));
    const max = charges.reduce((a, b) => (a > b ? a : b));
    expect(max - min <= 1n).toBe(true);
  });

  it("refuses minutes outside the plan", () => {
    expect(() => minuteCharge(DEMO_PLAN, 0)).toThrow(RangeError);
    expect(() => minuteCharge(DEMO_PLAN, 101)).toThrow(RangeError);
  });
});

describe("fee split", () => {
  it("rounds the forwarding fee up like fnn", () => {
    expect(forwardingFee(1_000_000n, 111_111n)).toBe(111_111n);
    expect(forwardingFee(1n, 111_111n)).toBe(1n);
    expect(forwardingFee(0n, 111_111n)).toBe(0n);
    expect(forwardingFee(9n, 111_111n)).toBe(1n);
  });

  it("never exceeds the charge and is maximal", () => {
    for (const charge of [ckb(3), ckb("2.4"), 299_999_999n, 1_000n, 123_456_789n]) {
      const s = splitCharge(charge);
      expect(s.total).toBeLessThanOrEqual(charge);
      expect(s.fee).toBe(forwardingFee(s.invoiceAmount));
      const bigger = s.invoiceAmount + 1n;
      expect(bigger + forwardingFee(bigger)).toBeGreaterThan(charge);
    }
  });

  it("gives Ownd about 10% of a 3 CKB minute", () => {
    const s = splitCharge(ckb(3));
    expect(s.invoiceAmount).toBe(270_000_027n);
    expect(s.fee).toBe(29_999_973n);
    expect(s.total).toBe(ckb(3));
    expect(Number(s.fee) / Number(s.total)).toBeCloseTo(0.1, 6);
  });

  it("sets max_fee_rate just above the hub fee", () => {
    expect(maxFeeRatePerThousand(OWND_FEE_PPM)).toBe(112n);
    const s = splitCharge(ckb(3));
    expect(s.fee * 1000n <= s.invoiceAmount * maxFeeRatePerThousand()).toBe(true);
  });
});

describe("ownership ring", () => {
  const minute = 60_000;
  it("shows 9% at minute 10 and 20% at minute 22 with 12 paid", () => {
    expect(ownership(DEMO_PLAN, 10 * minute, minute, 0).percent).toBe(9);
    expect(ownership(DEMO_PLAN, 22 * minute, minute, 12).percent).toBe(20);
  });
  it("draws free progress separately from paid progress", () => {
    const o = ownership(DEMO_PLAN, 5 * minute, minute, 0);
    expect(o.freeFraction).toBeCloseTo(5 / 110);
    expect(o.paidFraction).toBe(0);
  });
  it("is 100% and owned at the cap, never before", () => {
    expect(ownership(DEMO_PLAN, 109 * minute, minute, 99).percent).toBe(99);
    const o = ownership(DEMO_PLAN, 110 * minute, minute, 100);
    expect(o.owned).toBe(true);
    expect(o.percent).toBe(100);
  });
});

describe("formatting", () => {
  it("formats CKB and dollars", () => {
    expect(formatCkb(ckb(3))).toBe("3 CKB");
    expect(formatCkb(270_000_027n)).toBe("2.70000027 CKB");
    expect(formatUsd(ckb(300))).toBe("$3.00");
    expect(formatUsd(ckb(36), { centsBelowDollar: true })).toBe("36c");
    expect(formatUsd(ckb("2.4"), { centsBelowDollar: true })).toBe("2.4c");
  });
  it("parses CKB strings exactly", () => {
    expect(ckb("0.00000001")).toBe(1n);
    expect(() => ckb("1.000000001")).toThrow();
  });
});
