import type { ProgressDto } from "@ownd/core";
import { describe, expect, it } from "vitest";
import { isPaying, minutesPlayed } from "../components/library/progress";

const row = (p: Partial<ProgressDto>): ProgressDto => ({
  slug: "cube-composer",
  title: "Cube Composer",
  activeMs: 0,
  freeMinutesUsed: 0,
  paidMinutes: 0,
  paidShannons: "0",
  creditsAvailable: 0,
  creditsUsed: 0,
  lockedPriceShannons: null,
  ownedAt: null,
  sporeId: null,
  licenceTxHash: null,
  licenceStatus: "none",
  ...p,
});

describe("library progress", () => {
  it("counts whole free minutes plus paid minutes, whatever the length of a metered minute", () => {
    expect(minutesPlayed(row({ freeMinutesUsed: 9.6, activeMs: 28_800 }))).toBe(9);
    expect(minutesPlayed(row({ freeMinutesUsed: 10, paidMinutes: 34, activeMs: 130_800 }))).toBe(44);
  });

  it("treats free play as a guest, and a paid minute or an owned game as paying", () => {
    expect(isPaying([])).toBe(false);
    expect(isPaying([row({ freeMinutesUsed: 6 })])).toBe(false);
    expect(isPaying([row({ freeMinutesUsed: 10, paidMinutes: 1 })])).toBe(true);
    expect(isPaying([row({ ownedAt: 1_765_000_000_000 })])).toBe(true);
  });
});
