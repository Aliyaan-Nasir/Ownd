import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ckb, configureDisplayRate, DEMO_RATE, gamesResponse, marketRate } from "@ownd/core";
import * as s from "../src/db/schema";
import { MAINNET_SEED_FILE, seed, SEED_FILE, type SeedFile } from "../src/seed";
import { call, setup, type T } from "./helpers";

let t: T;
beforeEach(async () => {
  t = await setup();
});
afterEach(async () => t.close());

const seedFile = () => JSON.parse(readFileSync(SEED_FILE, "utf8")) as SeedFile;
const bundled = (slug: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../games/${slug}/game.json`, import.meta.url)), "utf8")) as { viewport: unknown };

describe("seed", () => {
  it("mainnet: every pilot game is $1 at the market rate, under the mainnet cap, paid to the mainnet developer node", async () => {
    configureDisplayRate(marketRate(0.00125, "2026-12-15").shannonsPerCent);
    try {
      const file = JSON.parse(readFileSync(MAINNET_SEED_FILE, "utf8")) as SeedFile;
      expect(file.developers.every((d) => d.ckbAddress === null && d.nodeRpcUrl === "http://127.0.0.1:43026")).toBe(true);
      await seed(t.db, file, Date.now(), "mainnet");
      const games = await t.db.select().from(s.games);
      expect(games.map((g) => [g.slug, g.priceShannons])).toEqual(expect.arrayContaining([["cube-composer", ckb(800)], ["elevator-saga", ckb(800)]]));
      expect(games.every((g) => g.priceShannons <= ckb(880))).toBe(true);
    } finally {
      configureDisplayRate(DEMO_RATE.shannonsPerCent);
    }
  });

  it("lists the bundled games with the design viewports measured in games/*/game.json", async () => {
    const file = seedFile();
    for (const g of file.games) expect(g.viewport, g.slug).toEqual(bundled(g.slug).viewport);
    await seed(t.db, file);
    const games = gamesResponse.parse((await call(t, { method: "GET", url: "/api/games" })).json()).games;
    expect(Object.fromEntries(games.map((g) => [g.slug, g.viewport]))).toEqual({
      "cube-composer": { width: 820, height: 816 },
      "elevator-saga": { width: 1240, height: 500 },
    });
  });

  it("updates the viewport of an already seeded game when re-run", async () => {
    const file = seedFile();
    await seed(t.db, file);
    const changed = { ...file, games: file.games.map((g) => (g.slug === "cube-composer" ? { ...g, viewport: null } : g)) };
    await seed(t.db, changed);
    const [row] = await t.db.select().from(s.games).where(eq(s.games.slug, "cube-composer"));
    expect(row).toMatchObject({ viewportWidth: null, viewportHeight: null });
  });
});
