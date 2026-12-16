"use client";

import type { GamePublic } from "@ownd/core";
import { getApi } from "../../lib/api";
import { creditLine, gameRate, priceShort, rateText } from "../../lib/format";
import { useAsync } from "../../lib/hooks";
import { GameCover } from "../GameCover";
import { PrefetchLink } from "../site/PrefetchLink";
import { NextArrow } from "./Arrows";
import { RiseIn } from "./RiseIn";
import { GlowCard } from "./GlowCard";

const SHOWN = 3;

function Facts({ g, large }: { g: GamePublic; large: boolean }) {
  return (
    <>
      <p className={`leading-snug tracking-[-0.01em] text-foreground ${large ? "text-[26px] font-light" : "text-[19px]"}`}>{g.title}</p>
      <p className={`mt-1 text-mute ${large ? "text-[15px]" : "text-[14px]"}`}>
        {creditLine(g.authorCredit)}
        {g.permission === "not_endorsed" ? " - not endorsed by the author" : ""}
      </p>
      {large && <p className="mt-3 max-w-[44ch] text-[15px] leading-relaxed text-mute">{g.blurb}</p>}
      <div className={`flex flex-wrap items-center gap-2 text-[12.5px] text-soft ${large ? "mt-6" : "mt-4"}`}>
        <span className="rounded-full border border-gold-deep/40 bg-gold-soft px-3 py-1 font-medium text-foreground">Own it for {priceShort(BigInt(g.priceShannons))}</span>
        <span className="rounded-full border border-line px-3 py-1">{g.licenceSpdx} licence</span>
        {large && (
          <span className="rounded-full border border-line px-3 py-1">
            {g.freeMinutes} min free, then {rateText(gameRate(g))} a minute
          </span>
        )}
      </div>
    </>
  );
}

/** The games listed right now, read from the API: the first three as cards (one large), each linking to its game page. */
export function LandingGames() {
  const games = useAsync(() => getApi().listGames(), []);

  if (games.loading && !games.data)
    return (
      <div className="mt-10 grid gap-3 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] lg:grid-rows-2" aria-busy="true" aria-label="Loading games">
        <div className="ow-shimmer min-h-[260px] rounded-[18px] lg:row-span-2 lg:min-h-[420px]" />
        <div className="ow-shimmer min-h-[200px] rounded-[18px]" />
        <div className="ow-shimmer min-h-[200px] rounded-[18px]" />
      </div>
    );

  if (games.error)
    return (
      <div className="mt-10 flex flex-col items-start gap-3 rounded-[18px] border border-line bg-surface px-5 py-6 sm:flex-row sm:items-center sm:justify-between" role="alert">
        <div>
          <p className="text-[15px] text-foreground">Could not load the games just now</p>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-mute">Ownd&apos;s API did not answer. Try again in a moment.</p>
        </div>
        <button type="button" onClick={games.reload} className="ow-btn ow-btn-ghost ow-btn-sm">
          Try again
        </button>
      </div>
    );

  if (!games.data || games.data.length === 0)
    return (
      <div className="mt-10 rounded-[18px] border border-line bg-surface px-5 py-6 text-[15px]">
        <p className="text-foreground">No games are listed yet.</p>
        {/* A plain link: developer pages load as their own document (wallet popups need window.opener). */}
        <a href="/dev" className="ow-next mt-3">
          List the first one <NextArrow />
        </a>
      </div>
    );

  // Two games: two full cards side by side. Three: one large card, the other two stacked beside it.
  const shown = games.data.slice(0, SHOWN);
  const more = games.data.length - shown.length;
  const layout =
    shown.length === 3
      ? "lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] lg:grid-rows-2"
      : shown.length === 2
        ? "lg:grid-cols-2"
        : "";
  return (
    <>
      <RiseIn className={`mt-10 grid gap-3 ${layout}`}>
        {shown.map((g, i) => {
          const large = i === 0 || shown.length < 3;
          return (
            <GlowCard
              key={g.id}
              href={`/g/${g.slug}`}
              data-testid={`game-card-${g.slug}`}
              data-appear-item
              className={`ow-lit group flex flex-col rounded-[18px] border border-line bg-panel p-6 transition-colors hover:border-line-strong ${
                large ? `min-h-[260px] lg:min-h-[420px] lg:px-9 lg:pb-9 ${shown.length === 3 ? "lg:row-span-2" : ""}` : "min-h-[200px]"
              }`}
            >
              <div className="flex items-start justify-between gap-4">
                {large ? (
                  <span className="ow-label">{i === 0 ? "Featured" : "Also live"}</span>
                ) : (
                  <GameCover
                    title={g.title}
                    slug={g.slug}
                    coverUrl={g.coverUrl}
                    priority
                    className="aspect-auto h-14 w-[90px] rounded-[10px] border border-line [&_span]:text-[22px]"
                  />
                )}
                <span className="text-[12px] tabular-nums text-faint">0{i + 1}</span>
              </div>
              {large && (
                // The cover fills whatever height the row leaves, so a tall image never stretches the grid.
                <div className="relative mt-5 aspect-[2/1] overflow-hidden rounded-[12px] border border-line lg:aspect-auto lg:min-h-[180px] lg:flex-1">
                  <GameCover title={g.title} slug={g.slug} coverUrl={g.coverUrl} priority className="absolute inset-0 aspect-auto h-full w-full" />
                </div>
              )}
              <div className={large ? "pt-6" : "mt-auto pt-8"}>
                <Facts g={g} large={large} />
              </div>
            </GlowCard>
          );
        })}
      </RiseIn>
      {more > 0 && (
        <p className="mt-4 text-[14px] text-mute">
          {more} more {more === 1 ? "game" : "games"} in the{" "}
          <PrefetchLink href="/library" className="text-foreground underline-offset-4 hover:underline">
            library
          </PrefetchLink>
          .
        </p>
      )}
    </>
  );
}
