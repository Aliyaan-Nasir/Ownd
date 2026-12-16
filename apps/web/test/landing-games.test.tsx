import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = { listGames: vi.fn() };
vi.mock("../lib/api", async (original) => ({ ...(await original<object>()), getApi: () => api }));
// PrefetchLink warms the route through the app router, which a unit test does not mount.
vi.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: () => undefined }) }));

const { LandingGames } = await import("../components/landing/LandingGames");

const game = (n: number) => ({
  id: `g${n}`,
  slug: `game-${n}`,
  title: `Game ${n}`,
  authorCredit: "Ada",
  licenceSpdx: "MIT",
  permission: "granted",
  blurb: "A short game.",
  coverUrl: null,
  priceShannons: "30000000000",
  rateShannons: "300000000",
  medianMinutes: 110,
  freeMinutes: 10,
});

/** The landing's games: one large card and up to two beside it, whatever the API lists. */
describe("LandingGames", () => {
  beforeEach(() => api.listGames.mockReset());

  for (const n of [1, 2, 3]) {
    it(`lays out ${n} ${n === 1 ? "game" : "games"} with the first one large and no gap`, async () => {
      api.listGames.mockResolvedValue(Array.from({ length: n }, (_, i) => game(i + 1)));
      render(<LandingGames />);
      const first = await screen.findByTestId("game-card-game-1");
      expect(first).toHaveAttribute("href", "/g/game-1");
      expect(first).toHaveTextContent("Featured");
      // Only with three games does the large card span two rows (the other two stack beside it).
      expect(first.className.includes("lg:row-span-2")).toBe(n === 3);
      expect(screen.getAllByTestId(/^game-card-/)).toHaveLength(n);
      expect(screen.queryByText(/more games? in the/)).toBeNull();
    });
  }

  it("shows three and points to the library for the rest", async () => {
    api.listGames.mockResolvedValue([1, 2, 3, 4, 5].map(game));
    render(<LandingGames />);
    await screen.findByTestId("game-card-game-1");
    expect(screen.getAllByTestId(/^game-card-/)).toHaveLength(3);
    expect(screen.getByText(/2 more games in the/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "library" })).toHaveAttribute("href", "/library");
  });
});
