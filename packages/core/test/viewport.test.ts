import { describe, expect, it } from "vitest";
import { createGameRequest, gamePublicSchema, updateGameSettingsRequest, viewportErrors, viewportSchema, VIEWPORT_LIMITS } from "../src";

const game = {
  id: "g1",
  slug: "cube-composer",
  title: "Cube Composer",
  developerName: "Pilot",
  authorCredit: "David Peter",
  licenceSpdx: "MIT",
  sourceUrl: null,
  permission: "granted",
  coverUrl: null,
  blurb: "",
  priceShannons: "10000000000",
  medianMinutes: 60,
  freeMinutes: 10,
  minutesToOwn: 45,
  paidMinutes: 35,
  rateShannons: "285714285",
  idleTimeoutS: 60,
  priceVersion: 1,
  gameUrl: "https://cube-composer.games.example/",
  gameOrigin: "https://cube-composer.games.example",
  status: "live",
};

describe("design viewport", () => {
  it("accepts sizes inside the limits and rejects the rest", () => {
    expect(viewportSchema.safeParse({ width: 820, height: 788 }).success).toBe(true);
    expect(viewportSchema.safeParse({ width: VIEWPORT_LIMITS.width.min, height: VIEWPORT_LIMITS.height.min }).success).toBe(true);
    expect(viewportSchema.safeParse({ width: VIEWPORT_LIMITS.width.max, height: VIEWPORT_LIMITS.height.max }).success).toBe(true);
    expect(viewportSchema.safeParse({ width: VIEWPORT_LIMITS.width.min - 1, height: 600 }).success).toBe(false);
    expect(viewportSchema.safeParse({ width: 800, height: VIEWPORT_LIMITS.height.max + 1 }).success).toBe(false);
    expect(viewportSchema.safeParse({ width: 800.5, height: 600 }).success).toBe(false);
    expect(viewportSchema.safeParse({ width: 800 }).success).toBe(false);
  });

  it("explains a bad size in words", () => {
    expect(viewportErrors(820, 788)).toEqual([]);
    expect(viewportErrors(100, 788)).toEqual(["Width must be 320-2560 px."]);
    expect(viewportErrors(820, 5000)).toEqual(["Height must be 240-1600 px."]);
    expect(viewportErrors(NaN, NaN)).toHaveLength(2);
  });

  it("reads a game without a viewport (an older API) as one that fills any screen", () => {
    expect(gamePublicSchema.parse(game).viewport).toBeNull();
    expect(gamePublicSchema.parse({ ...game, viewport: { width: 1240, height: 500 } }).viewport).toEqual({ width: 1240, height: 500 });
  });

  it("defaults a new game to filling any screen and lets settings set or clear it", () => {
    const body = {
      title: "Cube Composer",
      slug: "cube-composer",
      authorCredit: "David Peter",
      licenceSpdx: "MIT",
      sourceUrl: null,
      permission: "granted",
      permissionStatement: "I made this game myself.",
      priceCents: 100,
      medianMinutes: 60,
    };
    expect(createGameRequest.parse(body).viewport).toBeNull();
    expect(createGameRequest.parse({ ...body, viewport: { width: 820, height: 788 } }).viewport).toEqual({ width: 820, height: 788 });
    expect(updateGameSettingsRequest.parse({ viewport: null }).viewport).toBeNull();
    expect(updateGameSettingsRequest.safeParse({}).success).toBe(false);
  });
});
