"use client";

import { formatUsd, type Dashboard, type GamePublic } from "@ownd/core";
import Link from "next/link";
import { useEffect } from "react";
import { describeError, getApi, isApiError } from "../../lib/api";
import { ckbRounded, count } from "../../lib/dev/money";
import { priceBounds } from "../../lib/dev/plan";
import { expireDevSession, signOutDev, useDevSession } from "../../lib/dev/session";
import { gameRate, priceShort, rateText, shortHash } from "../../lib/format";
import { useAsync } from "../../lib/hooks";
import { GameCover } from "../GameCover";
import { IS_MAINNET } from "../../lib/env";
import { LIVE_DASHBOARD } from "../library/TryTestnet";
import { Button, EmptyState, Icon, LinkButton, PageHeader, Panel, Pill, Skeleton, Stat, StatRow, ui } from "../ui";
import s from "./dev.module.css";
import { SignInCard } from "./SignInCard";

const PILOT_GAMES = [
  { slug: "elevator-saga", title: "Elevator Saga" },
  { slug: "cube-composer", title: "Cube Composer" },
];

function PilotDashboards() {
  return (
    <div data-testid="pilot-dashboards">
      <Panel title="Pilot dashboards" description="Live figures from the pilot games Ownd runs, no account needed.">
        <div className={s.pilotLinks}>
          {PILOT_GAMES.map((g) => (
            <a key={g.slug} href={`/dev/pilot/${g.slug}`} className={s.pilotLink}>
              <span className={ui.chip} aria-hidden="true">
                <Icon name="chart" size={16} />
              </span>
              <span className={s.pilotName}>{g.title}</span>
              <Icon name="arrow-right" size={16} />
            </a>
          ))}
        </div>
      </Panel>
    </div>
  );
}

function SignedOut() {
  return (
    <>
      <PageHeader
        eyebrow="For developers"
        title="Earn from every minute someone chooses to keep playing."
        description="Upload your HTML5 build, set a price and a typical playthrough, and share a link. Players get 10 free minutes, then pay a few cents a minute until they own your game."
      />
      <div className={s.intro}>
        <div className={s.introFigures}>
          <StatRow label="What developers get">
            <Stat label="Paid to you" value="90%" tone="accent" icon="coin" note="Of every paid minute, per minute, not per month. Ownd keeps 10% as the hub's forwarding fee." />
            <Stat label="Per 1,000 paid minutes" value="$10-30" icon="chart" note="At 1-3c a minute, against roughly $1-3 per 1,000 minutes from ads." />
            <Stat label="Share it anywhere" value="1 link" icon="external" note={'Your game page, a "Play on Ownd" badge for itch.io or your own site, and a live dashboard.'} />
          </StatRow>
        </div>
        <div className={s.introHow}>
          <Panel title="How it works">
            <ol className={s.how}>
              <li className={s.howItem}>
                <span className={s.howText}>
                  <strong>Upload your build</strong>A zip of your HTML5 game. It is checked in your browser first, then again by the server before the game goes live.
                </span>
              </li>
              <li className={s.howItem}>
                <span className={s.howText}>
                  <strong>Set a price and a typical playthrough</strong>A price of {priceBounds().hint}. Players own the game after three quarters of a typical playthrough; the rate a minute is worked out from your price.
                </span>
              </li>
              <li className={s.howItem}>
                <span className={s.howText}>
                  <strong>Share the link and the badge</strong>Your game page, and a &quot;Play on Ownd&quot; badge for itch.io, your website or a devlog.
                </span>
              </li>
              <li className={s.howItem}>
                <span className={s.howText}>
                  <strong>Each minute reaches your Fiber node within a second</strong>Every paid minute is an invoice on your node for 90% of the minute; the hub keeps 10% as it forwards. No node yet? A pilot account holds your minutes until you connect one.
                </span>
              </li>
            </ol>
          </Panel>
        </div>
        <div className={s.introPilots}>
          <PilotDashboards />
        </div>
        <div className={s.introCard}>
          <SignInCard />
          {!IS_MAINNET && (
            // Developer pages load as their own document (they never share the player pages' isolation).
            <a href={LIVE_DASHBOARD} className={s.liveLink} data-testid="live-dashboard-link">
              <span className={ui.chip} aria-hidden="true">
                <Icon name="chart" size={17} />
              </span>
              <span className={s.liveText}>
                <strong>See a live dashboard</strong>
                <span>Real testnet minutes and payments from a pilot game. No account needed.</span>
              </span>
              <Icon name="arrow-right" size={16} />
            </a>
          )}
        </div>
      </div>
    </>
  );
}

function StatusPills({ game }: { game: GamePublic }) {
  return (
    <span className={s.pills}>
      {game.status === "live" ? <Pill tone="ok">Live</Pill> : game.status === "draft" ? <Pill>Draft</Pill> : game.status === "review" ? <Pill>In review</Pill> : <Pill tone="warn">Delisted</Pill>}
      {game.permission === "not_endorsed" && <Pill tone="warn">Not endorsed by the author</Pill>}
    </span>
  );
}

/** One listed game. Minutes played and earnings come from the game's own dashboard. */
function GameRow({ game, totals: t, pending }: { game: GamePublic; totals: Totals | undefined; pending: boolean }) {
  return (
    <tr data-testid={`dev-game-${game.slug}`}>
      <td>
        <span className={s.gameCell}>
          <span className={s.thumb}>
            <GameCover title={game.title} slug={game.slug} coverUrl={game.coverUrl} />
          </span>
          <span className={s.gameName}>
            <span className={s.gameTitle}>{game.title}</span>
            <span className={s.gameSlug}>/g/{game.slug}</span>
          </span>
        </span>
      </td>
      <td className={s.cellStatus}>
        <span className={s.cellLabel}>Status</span>
        <StatusPills game={game} />
      </td>
      <td>
        <span className={s.cellLabel}>Price</span>
        <span className={s.figure}>
          <strong>{priceShort(BigInt(game.priceShannons))}</strong>
          <span>{rateText(gameRate(game))} a minute</span>
        </span>
      </td>
      <td>
        <span className={s.cellLabel}>Minutes played</span>
        <span className={s.figure}>
          {pending ? <Skeleton width={56} height={16} /> : <strong>{t ? count(t.minutes) : "-"}</strong>}
          {t && <span>{count(t.paidMinutes)} paid</span>}
        </span>
      </td>
      <td>
        <span className={s.cellLabel}>Earned</span>
        <span className={s.figure}>
          {pending ? <Skeleton width={64} height={16} /> : <strong>{t ? formatUsd(BigInt(t.revenue)) : "-"}</strong>}
          {t && <span>{ckbRounded(BigInt(t.revenue))}</span>}
        </span>
      </td>
      <td>
        <span className={s.rowActions}>
          <Link href={`/g/${game.slug}`} className={`${ui.btn} ${ui.ghost} ${ui.sm}`}>
            Game page
          </Link>
          <LinkButton href={`/dev/games/${encodeURIComponent(game.id)}`} size="sm">
            Dashboard <Icon name="arrow-right" size={16} />
          </LinkButton>
        </span>
      </td>
    </tr>
  );
}

type Totals = Dashboard["totals"];

/** Every listed game added up: what the developer has earned on Ownd so far (games whose dashboard failed are left out). */
function DevTotals({ games, totals }: { games: GamePublic[]; totals: Map<string, Totals | undefined> | null }) {
  const rows = totals ? [...totals.values()].filter((t): t is Totals => !!t) : [];
  const wait = <Skeleton width="4ch" height={30} />;
  const live = games.filter((g) => g.status === "live").length;
  const minutes = rows.reduce((a, t) => a + t.minutes, 0);
  const paid = rows.reduce((a, t) => a + t.paidMinutes, 0);
  const revenue = rows.reduce((a, t) => a + BigInt(t.revenue), 0n);
  const owed = rows.reduce((a, t) => a + BigInt(t.owed), 0n);
  return (
    <div className={s.devTotals} data-testid="dev-totals">
      <StatRow label="All your games">
        <Stat label="Games listed" value={games.length} note={`${live} live`} icon="grid" bar={games.length ? live / games.length : undefined} />
        <Stat label="Minutes played" value={totals ? count(minutes) : wait} note={totals ? `${count(paid)} paid` : undefined} icon="clock" bar={totals && minutes > 0 ? paid / minutes : undefined} />
        <Stat label="Earned" tone="accent" value={totals ? formatUsd(revenue) : wait} note={totals ? ckbRounded(revenue) : undefined} icon="coin" />
        <Stat label="Owed to you" value={totals ? formatUsd(owed) : wait} note={totals ? (owed > 0n ? "queued while your node was offline" : "nothing outstanding") : undefined} icon="clock" />
      </StatRow>
    </div>
  );
}

function SignedIn({ address, name }: { address: string; name: string | null }) {
  const games = useAsync(() => getApi().devGames(), [address]);
  const ids = games.data?.map((g) => g.id).join(",") ?? null;
  // Each game's all-time totals come from its own dashboard; a game whose dashboard fails shows dashes.
  const dashes = useAsync(async () => {
    const list = games.data ?? [];
    const all = await Promise.all(list.map((g) => getApi().dashboard(g.id).then((d) => d.totals, () => null)));
    return new Map(list.map((g, i) => [g.id, all[i] ?? undefined]));
  }, [ids]);
  const unauthorized = isApiError(games.error, "unauthorized");
  useEffect(() => {
    if (unauthorized) expireDevSession();
  }, [unauthorized]);

  return (
    <>
      <PageHeader
        eyebrow="Developers"
        title="Your games"
        description={
          <span className={s.signedAs}>
            <span>Signed in as{name && <strong> {name}</strong>}</span>
            <span className={s.address} title={address}>
              {shortHash(address, 10, 6)}
            </span>
          </span>
        }
        actions={
          <>
            <Button variant="ghost" onClick={signOutDev}>
              Sign out
            </Button>
            <LinkButton href="/dev/new" variant="primary" data-testid="new-game">
              <Icon name="upload" size={18} /> Upload a game
            </LinkButton>
          </>
        }
      />

      <div className={s.stack}>
        {games.loading && !games.data ? (
          <Panel title="Listed games" className={s.gamesPanel}>
            <div aria-busy="true" aria-label="Loading your games" className={s.loadingRows}>
              <Skeleton height={56} />
              <Skeleton height={56} />
            </div>
          </Panel>
        ) : games.error && !unauthorized ? (
          <div role="alert">
            <EmptyState icon="alert" title="Your games could not be loaded" description={describeError(games.error)} action={<Button onClick={games.reload}>Try again</Button>} />
          </div>
        ) : games.data && games.data.length === 0 ? (
          <EmptyState
            icon="upload"
            title="No games yet"
            description="Upload a zip of your HTML5 build to list your first game. It takes about two minutes."
            action={
              <LinkButton href="/dev/new" variant="primary">
                <Icon name="upload" size={18} /> Upload a game
              </LinkButton>
            }
          />
        ) : (
          <>
          <DevTotals games={games.data ?? []} totals={dashes.loading ? null : dashes.data} />
          <Panel title="Listed games" description="Minutes played and earnings are all-time totals; open a game's dashboard for the detail." className={s.gamesPanel}>
            <table className={s.table}>
              <thead>
                <tr>
                  <th scope="col">Game</th>
                  <th scope="col" className={s.cellStatus}>
                    Status
                  </th>
                  <th scope="col">Price</th>
                  <th scope="col">Minutes played</th>
                  <th scope="col">Earned</th>
                  <th scope="col">
                    <span className="visually-hidden">Links</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {games.data?.map((g) => (
                  <GameRow key={g.id} game={g} totals={dashes.data?.get(g.id)} pending={dashes.loading && !dashes.data} />
                ))}
              </tbody>
            </table>
          </Panel>
          </>
        )}
        <PilotDashboards />
      </div>
    </>
  );
}

export function DevHome() {
  const session = useDevSession();
  if (session.status === "loading")
    return (
      <div aria-busy="true" className={s.loadingPage}>
        <Skeleton width={140} height={14} />
        <Skeleton width="55%" height={46} />
        <Skeleton width="40%" height={18} />
      </div>
    );
  return session.status === "signed-out" ? <SignedOut /> : <SignedIn address={session.profile.address} name={session.profile.name} />;
}
