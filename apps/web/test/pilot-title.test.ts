import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/site", async (original) => ({
  ...(await original<object>()),
  liveGames: async () => [{ slug: "cube-composer", title: "Cube Composer" }],
}));

const { generateMetadata } = await import("../app/(app)/dev/pilot/[slug]/page");

/** A pilot dashboard's tab names its game (the root layout appends " - Ownd"). */
describe("pilot dashboard title", () => {
  it("is the game's title and the word dashboard", async () => {
    expect(await generateMetadata({ params: Promise.resolve({ slug: "cube-composer" }) })).toEqual({ title: "Cube Composer dashboard" });
  });

  it("falls back to a plain title for a game the list does not have", async () => {
    expect(await generateMetadata({ params: Promise.resolve({ slug: "gone" }) })).toEqual({ title: "Pilot dashboard" });
  });
});
