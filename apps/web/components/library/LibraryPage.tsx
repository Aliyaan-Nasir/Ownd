"use client";

import type { GamePublic, ProgressDto } from "@ownd/core";
import Link from "next/link";
import { describeError, getApi } from "../../lib/api";
import { IS_MAINNET } from "../../lib/env";
import { creditLine, gameRate, money, plural, priceShort, rateText } from "../../lib/format";
import { useAsync, useStoredValue } from "../../lib/hooks";
import { progressPercent, usePlayerMe } from "../../lib/player";
import { KEYS } from "../../lib/storage";
import { GameCover } from "../GameCover";
import { Ring } from "../Ring";
import { Button, EmptyState, Icon, Note, PageHeader, Panel, Pill, Skeleton, Stat, StatRow, ui } from "../ui";
import { GuestCard } from "./GuestCard";
import { isPaying, minutesPlayed } from "./progress";
import { TryTestnet } from "./TryTestnet";
import s from "./library.module.css";

export function LibraryPage() {
  const games = useAsync(() => getApi().listGames(), []);
  const me = usePlayerMe();
  const rows = me.data?.progress ?? [];
  const progress = new Map(rows.map((p) => [p.slug, p]));
  const freeMinutes = games.data?.length ? Math.min(...games.data.map((g) => g.freeMinutes)) : 10;
  const guest = !me.loading && !me.error && !isPaying(rows);

  return (
    <div className={s.page} data-stagger>
      <PageHeader title="Library" description="The games on Ownd, and how much of each you own." />

      {me.error ? (
        <Note
          tone="danger"
          role="alert"
          action={
            <Button size="sm" onClick={me.reload}>
              Try again
            </Button>
          }
        >
          Your progress could not be loaded. {describeError(me.error)}
        </Note>
      ) : (
        <LibraryStats loading={me.loading || (games.loading && !games.data)} rows={rows} games={games.data} freeMinutes={freeMinutes} />
      )}

      {guest && <GuestCard freeMinutes={freeMinutes} />}
      {guest && <TryTestnet />}
      {games.data && <ProgressPanel games={games.data} progress={progress} />}

      <section aria-labelledby="games-title" className={s.games}>
        <div className={s.sectionHead}>
          <h2 id="games-title" className={s.sectionTitle}>
            Games
            {games.data && games.data.length > 0 && <span className={s.count}>{games.data.length}</span>}
          </h2>
          <span className={s.sectionNote}>Prices settle in {IS_MAINNET ? "CKB on mainnet" : "testnet CKB"}</span>
        </div>

        {games.loading && !games.data ? (
          <div className={s.grid} aria-busy="true" aria-label="Loading games">
            {[0, 1, 2].map((i) => (
              <div key={i} className={`${ui.surface} ${s.card}`}>
                <Skeleton className={s.skeletonCover} radius={0} />
                <div className={s.cardBody}>
                  <Skeleton width="60%" height={24} />
                  <Skeleton width="40%" height={14} />
                  <Skeleton width="90%" height={14} />
                </div>
              </div>
            ))}
          </div>
        ) : games.error ? (
          <div role="alert">
            <EmptyState icon="alert" title="The games could not be loaded" description={describeError(games.error)} action={<Button onClick={games.reload}>Try again</Button>} />
          </div>
        ) : games.data && games.data.length === 0 ? (
          <EmptyState
            icon="grid"
            title="No games are listed yet"
            description="Developers list a game with a zip of its HTML5 build, a price and a typical playthrough."
            /* /dev must load as a full document (it never shares the player pages' isolation). */
            action={<a href="/dev">List the first one</a>}
          />
        ) : (
          <div className={s.grid}>
            {games.data?.map((g, i) => (
              <GameCard key={g.id} game={g} progress={progress.get(g.slug)} priority={i < 3} />
            ))}
          </div>
        )}
        <p className={s.adults}>Ownd is for adults (18+). Games listed here are not aimed at children.</p>
      </section>
      {!guest && !me.loading && <TryTestnet />}
    </div>
  );
}

/** How much of each started game the player owns: the free minutes used, then what they paid, toward the price. */
function ProgressPanel({ games, progress }: { games: GamePublic[]; progress: Map<string, ProgressDto> }) {
  const started = games
    .map((g) => ({ g, p: progress.get(g.slug), pr: progressPercent(g, progress.get(g.slug)) }))
    .filter((x): x is { g: GamePublic; p: ProgressDto; pr: NonNullable<ReturnType<typeof progressPercent>> } => !!x.p && !!x.pr)
    .sort((a, b) => b.pr.percent - a.pr.percent);
  if (started.length === 0) return null;
  return (
    <Panel title="Your progress" description="Each bar is the whole price: the free minutes you used, then the minutes you paid for.">
      <ul className={s.bars} data-testid="library-progress">
        {started.map(({ g, p, pr }) => (
          <li key={g.slug} className={s.barRow}>
            <Link href={`/g/${g.slug}`} className={s.barTitle}>
              {g.title}
            </Link>
            <span className={s.barTrack} role="img" aria-label={pr.owned ? `${g.title}: owned` : `${g.title}: ${pr.percent}% owned`}>
              {pr.owned ? (
                <span className={s.barPaid} style={{ width: "100%" }} />
              ) : (
                <>
                  <span className={s.barFree} style={{ width: `${pr.free * 100}%` }} />
                  <span className={s.barPaid} style={{ width: `${pr.paid * 100}%` }} />
                </>
              )}
            </span>
            <span className={s.barFigure}>
              <strong>{pr.owned ? "Owned" : `${pr.percent}%`}</strong>
              <span>
                {plural(minutesPlayed(p), "minute")}, {money(BigInt(p.paidShannons))} paid
              </span>
            </span>
          </li>
        ))}
      </ul>
      <p className={s.barKey} aria-hidden="true">
        <span>
          <i className={s.keyFree} /> Free minutes
        </span>
        <span>
          <i className={s.keyPaid} /> Paid toward the price
        </span>
      </p>
    </Panel>
  );
}

/** Figures that exist: the player's own totals once they have played, otherwise what a guest gets. */
function LibraryStats({ loading, rows, games, freeMinutes }: { loading: boolean; rows: ProgressDto[]; games: GamePublic[] | null; freeMinutes: number }) {
  const wait = <Skeleton width="3ch" height={34} />;
  if (loading)
    return (
      <div className={s.stats3}>
        <StatRow label="Your library">
          <Stat label="Games" value={wait} icon="grid" />
          <Stat label="Free to start" value={wait} icon="clock" />
          <Stat label="Paid so far" value={wait} icon="coin" />
        </StatRow>
      </div>
    );

  const played = rows.reduce((t, p) => t + minutesPlayed(p), 0);
  if (!isPaying(rows))
    return (
      <div className={played > 0 ? s.stats4 : s.stats3}>
        <StatRow label="Your library">
          <Stat label="Games" value={games?.length ?? "-"} note="on Ownd" icon="grid" />
          <Stat label="Free to start" value={`${freeMinutes} min`} note="in every game" icon="clock" />
          {played > 0 && <Stat label="Minutes played" value={played} note="all of them free" icon="play" />}
          <Stat label="Paid so far" value="Nothing" note="until you choose to keep playing" icon="coin" />
        </StatRow>
      </div>
    );

  const owned = rows.filter((p) => p.ownedAt).length;
  const inProgress = rows.filter((p) => !p.ownedAt && minutesPlayed(p) > 0).length;
  const paidMinutes = rows.reduce((t, p) => t + p.paidMinutes, 0);
  const paid = rows.reduce((t, p) => t + BigInt(p.paidShannons), 0n);
  return (
    <div className={s.stats4}>
      <StatRow label="Your library">
        <Stat label="Games owned" value={owned} note={games ? `of ${games.length} on Ownd` : undefined} tone={owned > 0 ? "accent" : undefined} icon="seal" bar={games?.length ? owned / games.length : undefined} />
        <Stat label="In progress" value={inProgress} note={inProgress === 1 ? "game" : "games"} icon="grid" />
        <Stat label="Minutes played" value={played} note={`${paidMinutes} paid`} icon="clock" bar={played > 0 ? paidMinutes / played : undefined} />
        <Stat label="Paid so far" value={money(paid)} note="never more than a game's price" icon="coin" />
      </StatRow>
    </div>
  );
}

function GameCard({ game: g, progress: p, priority }: { game: GamePublic; progress: ProgressDto | undefined; priority: boolean }) {
  const adult = useStoredValue(KEYS.adult) === "1";
  const pr = progressPercent(g, p);
  const played = p ? minutesPlayed(p) : 0;
  return (
    <article className={`${ui.surface} ${s.card}`} data-testid={`game-card-${g.slug}`}>
      <div className={s.coverWrap}>
        <GameCover title={g.title} slug={g.slug} coverUrl={g.coverUrl} priority={priority} />
        {pr?.owned && <span className={s.ownedBadge}>Owned</span>}
      </div>
      <div className={s.cardBody}>
        <h3 className={s.cardTitle}>
          <Link href={`/g/${g.slug}`} className={s.cardLink}>
            {g.title}
          </Link>
        </h3>
        <p className={s.credit}>{creditLine(g.authorCredit)}</p>
        <div className={s.meta}>
          <Pill>{g.licenceSpdx} licence</Pill>
          {g.permission === "not_endorsed" && <Pill tone="warn">Not endorsed by the author</Pill>}
        </div>
        <p className={s.blurb}>{g.blurb}</p>
        <div className={s.progress}>
          {pr ? (
            <>
              <Ring size={40} free={pr.free} paid={pr.paid} owned={pr.owned} ariaLabel={pr.owned ? "Owned" : `${pr.percent}% owned`} />
              <span className={s.progressText}>
                <strong>{pr.owned ? "100% owned" : `${pr.percent}% owned`}</strong>
                <span>{plural(played, "minute")} played</span>
              </span>
            </>
          ) : (
            <>
              <Ring size={40} free={0} paid={0} ariaLabel="Not started" />
              <span className={s.progressText}>
                <strong>Not started</strong>
                <span>{g.freeMinutes} minutes free</span>
              </span>
            </>
          )}
        </div>
      </div>
      <div className={s.cardFoot}>
        <span className={s.price}>{pr?.owned ? "Yours" : `Own it for ${priceShort(BigInt(g.priceShannons))}`}</span>
        <span className={s.terms}>{pr?.owned ? "No meter" : `${g.freeMinutes} min free, then ${rateText(gameRate(g))} a minute`}</span>
        {pr && adult ? (
          // A player who already started goes straight back to the game; /play is cross-origin isolated (a full load).
          <a className={s.play} href={`/play/${encodeURIComponent(g.slug)}`} data-testid={`play-${g.slug}`}>
            <Icon name="play" size={14} />
            {pr.owned ? "Play" : "Keep playing"}
          </a>
        ) : (
          <span className={s.play} aria-hidden="true">
            <Icon name="play" size={14} />
            Play
          </span>
        )}
      </div>
    </article>
  );
}
