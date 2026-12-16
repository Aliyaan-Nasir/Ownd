import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OwndApiError } from "../lib/api/errors";

const api = { listGames: vi.fn(), pilotDashboard: vi.fn() };
vi.mock("../lib/api", async (original) => ({ ...(await original<object>()), getApi: () => api }));

const { LiveFigures } = await import("../components/landing/LiveFigures");

const game = (slug: string, title: string) => ({ slug, title });
const board = (slug: string, title: string, minutes: number, paidMinutes: number, players: number) => ({
  game: game(slug, title),
  totals: { minutes, paidMinutes, players },
  recentPayments: [{ arrivedAt: Date.UTC(2026, 11, 14, 16, 46) }],
});

/** The landing's live figures: totals of the games with a public dashboard, read from the API at runtime. */
describe("LiveFigures", () => {
  beforeEach(() => {
    api.listGames.mockReset();
    api.pilotDashboard.mockReset();
  });

  it("adds up the games with a public dashboard and skips the ones without", async () => {
    api.listGames.mockResolvedValue([game("elevator-saga", "Elevator Saga"), game("cube-composer", "Cube Composer"), game("their-own", "Their Own")]);
    api.pilotDashboard.mockImplementation(async (slug: string) => {
      if (slug === "elevator-saga") return board(slug, "Elevator Saga", 120, 80, 7);
      if (slug === "cube-composer") return board(slug, "Cube Composer", 45, 30, 4);
      throw new OwndApiError("not_found", "game not found", 404);
    });
    render(<LiveFigures />);

    const figures = screen.getByTestId("live-figures");
    expect(await within(figures).findByText("Games listed")).toBeInTheDocument();
    const tile = (label: string) => within(figures).getByText(label).closest("div")!;
    expect(tile("Games listed")).toHaveTextContent("3");
    expect(tile("Minutes played")).toHaveTextContent("165");
    expect(tile("Paid minutes")).toHaveTextContent("110");
    expect(tile("Players")).toHaveTextContent("11");
    expect(within(figures).getByRole("link", { name: /Elevator Saga/ })).toHaveAttribute("href", "/dev/pilot/elevator-saga");
    expect(within(figures).queryByRole("link", { name: /Their Own/ })).toBeNull();
    expect(figures).toHaveTextContent("the totals of the 2 games with a public dashboard, out of 3 listed");
  });

  it("shows no number when the API fails, and tries again on request", async () => {
    api.listGames.mockRejectedValueOnce(new OwndApiError("internal", "down", 502)).mockResolvedValue([game("elevator-saga", "Elevator Saga")]);
    api.pilotDashboard.mockResolvedValue(board("elevator-saga", "Elevator Saga", 10, 5, 2));
    render(<LiveFigures />);

    expect(await screen.findByText("Could not read the figures just now")).toBeInTheDocument();
    expect(screen.queryByText("Games listed")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Games listed")).toBeInTheDocument();
    expect(screen.getByText("Paid minutes").closest("div")).toHaveTextContent("5");
  });

  it("treats any other dashboard failure as an error rather than a smaller total", async () => {
    api.listGames.mockResolvedValue([game("elevator-saga", "Elevator Saga")]);
    api.pilotDashboard.mockRejectedValue(new OwndApiError("internal", "down", 500));
    render(<LiveFigures />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not read the figures just now");
  });

  it("labels the time it read the figures and counts one paid minute in the singular", async () => {
    api.listGames.mockResolvedValue([game("elevator-saga", "Elevator Saga"), game("cube-composer", "Cube Composer")]);
    api.pilotDashboard.mockImplementation(async (slug: string) => (slug === "elevator-saga" ? board(slug, "Elevator Saga", 12, 1, 1) : board(slug, "Cube Composer", 20, 2, 1)));
    render(<LiveFigures />);

    const figures = screen.getByTestId("live-figures");
    expect(await within(figures).findByText(/^Updated \d\d:\d\d$/)).toBeInTheDocument();
    expect(within(figures).getByText("1 paid minute")).toBeInTheDocument();
    expect(within(figures).getByText("2 paid minutes")).toBeInTheDocument();
  });
});
