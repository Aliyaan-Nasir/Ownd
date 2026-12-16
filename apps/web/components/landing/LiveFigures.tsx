"use client";

import type { Dashboard, GamePublic } from "@ownd/core";
import { useCallback, useEffect, useState } from "react";
import { getApi, isApiError } from "../../lib/api";
import { IS_MAINNET, IS_MOCK } from "../../lib/env";

/**
 * Live figures for the "how a minute is paid" section: the number of listed games, plus the totals of every game that
 * has a public (pilot) dashboard. Read at runtime; if the API fails, an error with a retry replaces the numbers.
 */

type State =
  | { status: "loading" }
  | { status: "ready"; games: GamePublic[]; boards: Dashboard[]; at: number }
  | { status: "error" };

const intFmt = new Intl.NumberFormat("en-US");
const when = (ms: number) =>
  new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Every listed game, and the dashboards of those that have a public one (the others answer not found). */
async function readFigures(): Promise<{ games: GamePublic[]; boards: Dashboard[] }> {
  const api = getApi();
  const games = await api.listGames();
  const results = await Promise.allSettled(games.map((g) => api.pilotDashboard(g.slug)));
  const boards: Dashboard[] = [];
  for (const r of results) {
    if (r.status === "fulfilled") boards.push(r.value);
    else if (!isApiError(r.reason, "not_found")) throw r.reason;
  }
  return { games, boards };
}

function useFigures() {
  const [state, setState] = useState<State>({ status: "loading" });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let live = true;
    readFigures().then(
      ({ games, boards }) => {
        if (live) setState({ status: "ready", games, boards, at: Date.now() });
      },
      () => {
        if (live) setState({ status: "error" });
      },
    );
    return () => {
      live = false;
    };
  }, [nonce]);

  const retry = useCallback(() => {
    setState({ status: "loading" });
    setNonce((n) => n + 1);
  }, []);
  return { state, retry };
}

function Tile({ label, value, gold = false }: { label: string; value: number; gold?: boolean }) {
  return (
    <div className="flex min-h-[96px] flex-col justify-between rounded-[14px] bg-surface p-4">
      <span className="flex items-center justify-between gap-2 text-[12.5px] text-mute">
        {label}
        {gold && <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-gold-deep" />}
      </span>
      <span className="tnum mt-3 text-[28px] font-light leading-none tracking-[-0.02em] text-foreground">{intFmt.format(value)}</span>
    </div>
  );
}

export function LiveFigures() {
  const { state, retry } = useFigures();
  const sum = (boards: Dashboard[], key: "minutes" | "paidMinutes" | "players") => boards.reduce((n, b) => n + b.totals[key], 0);

  return (
    <div className="ow-rim p-2" data-testid="live-figures">
      <div className="rounded-[12px] bg-panel p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="inline-flex items-center gap-2 text-[13px] text-mute">
            <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${state.status === "ready" ? "ow-pulse bg-gold-deep" : "bg-line-strong"}`} />
            {IS_MOCK ? "Mock data in this build, read like the live API" : `Read from Ownd's API on ${IS_MAINNET ? "mainnet" : "testnet"}, in your browser`}
          </p>
          {state.status === "ready" && (
            <p className="tnum text-[12.5px] text-faint">Updated {new Date(state.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</p>
          )}
        </div>

        <div aria-live="polite" className="mt-4">
          {state.status === "loading" && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Loading the figures">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="ow-shimmer h-[96px] rounded-[14px]" />
              ))}
            </div>
          )}

          {state.status === "error" && (
            <div className="flex flex-col items-start gap-3 rounded-[14px] bg-surface px-4 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-5" role="alert">
              <div>
                <p className="text-[15px] text-foreground">Could not read the figures just now</p>
                <p className="mt-1.5 max-w-[56ch] text-[13.5px] leading-relaxed text-mute">Ownd&apos;s API did not answer. No number is shown rather than an old one.</p>
              </div>
              <button type="button" onClick={retry} className="ow-btn ow-btn-ghost ow-btn-sm shrink-0">
                Try again
              </button>
            </div>
          )}

          {state.status === "ready" && (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Tile label="Games listed" value={state.games.length} />
                <Tile label="Minutes played" value={sum(state.boards, "minutes")} />
                <Tile label="Paid minutes" value={sum(state.boards, "paidMinutes")} gold />
                <Tile label="Players" value={sum(state.boards, "players")} />
              </div>
              {state.boards.length > 0 ? (
                <ul className="mt-3 divide-y divide-line rounded-[14px] border border-line px-4">
                  {state.boards.map((b) => {
                    const last = b.recentPayments.find((p) => p.arrivedAt !== null)?.arrivedAt;
                    return (
                      <li key={b.game.slug} className="flex min-h-[52px] flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-[13.5px]">
                        {/* A plain link: developer pages load as their own document (wallet popups need window.opener). */}
                        <a href={`/dev/pilot/${b.game.slug}`} className="ow-touch text-foreground underline-offset-4 hover:underline">
                          {b.game.title}
                          <span className="ml-2 text-mute">Pilot dashboard</span>
                        </a>
                        <span className="inline-flex items-center gap-2 text-soft">
                          <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-gold-deep" />
                          <span className="tnum">{intFmt.format(b.totals.paidMinutes)} paid {b.totals.paidMinutes === 1 ? "minute" : "minutes"}</span>
                          {last && <span className="tnum text-faint">last {when(last)}</span>}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="mt-3 rounded-[14px] bg-surface px-4 py-3 text-[13.5px] text-mute">No game has a public dashboard yet.</p>
              )}
              <p className="mt-3 text-[12.5px] leading-relaxed text-mute">
                Minutes and players are the totals of the {state.boards.length} {state.boards.length === 1 ? "game" : "games"} with a public dashboard, out of{" "}
                {state.games.length} listed. Players are counted per game.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
