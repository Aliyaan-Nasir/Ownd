import type { Dashboard } from "@ownd/core";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const api = { pilotDashboard: vi.fn() };
vi.mock("../lib/api", async (original) => ({ ...(await original<object>()), getApi: () => api }));

const { PilotDashboardPage } = await import("../components/dev/Dashboard");

/** A new pilot game: one player, no plays charted yet, no levels reported. */
const board: Dashboard = {
  game: {
    id: "gm_new",
    slug: "new-game",
    title: "New Game",
    developerName: "Ownd pilot",
    authorCredit: "Someone",
    licenceSpdx: "MIT",
    sourceUrl: null,
    permission: "granted",
    coverUrl: null,
    blurb: "A new game.",
    priceShannons: "30000000000",
    medianMinutes: 147,
    freeMinutes: 10,
    minutesToOwn: 110,
    paidMinutes: 100,
    rateShannons: "300000000",
    idleTimeoutS: 60,
    priceVersion: 1,
    gameUrl: "https://new-game.games.example/",
    gameOrigin: "https://new-game.games.example",
    viewport: null,
    status: "live",
  },
  totals: {
    minutes: 0,
    paidMinutes: 0,
    players: 1,
    payingPlayers: 0,
    pastFreeShare: 0,
    owningShare: 0,
    revenue: "0",
    owndFee: "0",
    revenuePer1000Minutes: "0",
    adsBaselinePer1000MinutesCents: { low: 100, high: 300 },
    owed: "0",
  },
  dropOff: [{ minute: 0, players: 0 }],
  levels: [],
  funnel: [],
  recentPayments: [],
  payout: { mode: "pilot_account", nodePubkey: null, channelId: null },
};

/** The read-only dashboard speaks about "this game" to a visitor, never as if they were its developer. */
describe("pilot dashboard (read-only)", () => {
  it("talks about this game, and counts one player in the singular", async () => {
    api.pilotDashboard.mockResolvedValue(board);
    render(<PilotDashboardPage slug="new-game" />);
    expect(await screen.findByTestId("dashboard-title")).toHaveTextContent("New Game");
    expect(screen.getByText("of 1 player")).toBeInTheDocument();
    expect(screen.getByText("No plays yet. The curve appears as soon as players start this game.")).toBeInTheDocument();
    expect(screen.getByText(/This game does not report levels yet/)).toBeInTheDocument();
    expect(screen.queryByText(/your game/i)).toBeNull();
    expect(screen.queryByText(/Call ownd\.level\(n\) from your game/)).toBeNull();
  });
});
