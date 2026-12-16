"use client";

import type { Dashboard, GamePublic } from "@ownd/core";
import Link from "next/link";
import { useEffect, type ReactNode } from "react";
import { describeError, getApi, isApiError } from "../../lib/api";
import { expireDevSession, useDevSession } from "../../lib/dev/session";
import { gameRate, priceShort, rateText } from "../../lib/format";
import { useAsync } from "../../lib/hooks";
import { Button, Icon, LinkButton, PageHeader, Pill, Skeleton, ui } from "../ui";
import s from "./dev.module.css";
import { SignInCard } from "./SignInCard";

type GameTab = "dashboard" | "price";

/** The header every page of one game shares: back link, title and facts, and (for the owner) the tabs between its pages. */
export function GameHeader({ game, current, readOnly = false }: { game: GamePublic; current: GameTab; readOnly?: boolean }) {
  const price = BigInt(game.priceShannons);
  const base = `/dev/games/${encodeURIComponent(game.id)}`;
  return (
    <>
      <a href="/dev" className={s.back}>
        <Icon name="arrow-left" size={16} /> {readOnly ? "For developers" : "Your games"}
      </a>
      <PageHeader
        eyebrow={readOnly ? "Pilot game" : "Your game"}
        title={<span data-testid="dashboard-title">{game.title}</span>}
        description={
          <span className={s.facts}>
            {game.status === "live" ? <Pill tone="ok">Live</Pill> : game.status === "review" ? <Pill>In review - hidden from new players</Pill> : <Pill>{game.status === "draft" ? "Draft" : "Delisted"}</Pill>}
            <span>{priceShort(price)}</span>
            <span>{rateText(gameRate(game))} a minute</span>
            <span>{game.freeMinutes} min free</span>
            <span>owned after {game.minutesToOwn} min</span>
          </span>
        }
        actions={
          <Link href={`/g/${game.slug}`} className={`${ui.btn} ${ui.secondary}`}>
            Game page <Icon name="arrow-right" size={16} />
          </Link>
        }
      />
      {!readOnly && (
        <nav className={s.tabs} aria-label="Game pages">
          <a href={base} className={s.tab} aria-current={current === "dashboard" ? "page" : undefined}>
            <Icon name="chart" size={16} /> Revenue and funnel
          </a>
          <a href={`${base}/price`} className={s.tab} aria-current={current === "price" ? "page" : undefined}>
            <Icon name="sliders" size={16} /> Price and length
          </a>
        </nav>
      )}
    </>
  );
}

export function GameLoading() {
  return (
    <div aria-busy="true" className={s.loadingPage}>
      <Skeleton width={160} height={14} />
      <Skeleton width="40%" height={44} />
      <Skeleton width="100%" height={110} radius={18} />
      <Skeleton width="100%" height={300} radius={18} />
    </div>
  );
}

export function GameError({ error, notFound, reload, backLabel }: { error: unknown; notFound: string; reload(): void; backLabel: string }) {
  return (
    <div className={s.empty} role="alert">
      <strong>{isApiError(error, "not_found") ? notFound : "The dashboard didn't load"}</strong>
      <p>{describeError(error)}</p>
      <div className={s.saveRow}>
        <Button onClick={reload}>Try again</Button>
        <LinkButton href="/dev" variant="ghost">
          {backLabel}
        </LinkButton>
      </div>
    </div>
  );
}

function OwnerLoaded({ gameId, refresh, children }: { gameId: string; refresh: boolean; children: (data: Dashboard, reload: () => void) => ReactNode }) {
  const q = useAsync(() => getApi().dashboard(gameId), [gameId]);
  const unauthorized = isApiError(q.error, "unauthorized");
  const { reload } = q;
  useEffect(() => {
    if (unauthorized) expireDevSession();
  }, [unauthorized]);
  useEffect(() => {
    if (!refresh) return;
    const t = setInterval(reload, 10_000);
    return () => clearInterval(t);
  }, [reload, refresh]);
  if (q.data) return children(q.data, reload);
  if (q.error && !unauthorized) return <GameError error={q.error} notFound="No such game in your account" reload={reload} backLabel="Your games" />;
  return <GameLoading />;
}

/** One of the signed-in developer's games: asks to sign in, loads the game's dashboard, and drops the session on `unauthorized`. */
export function OwnerGame({ gameId, signInTitle, refresh = false, children }: { gameId: string; signInTitle: string; refresh?: boolean; children: (data: Dashboard, reload: () => void) => ReactNode }) {
  const session = useDevSession();
  if (session.status === "loading") return <GameLoading />;
  if (session.status === "signed-out")
    return (
      <div className={s.narrow}>
        <SignInCard title={signInTitle} />
      </div>
    );
  return (
    <OwnerLoaded gameId={gameId} refresh={refresh}>
      {children}
    </OwnerLoaded>
  );
}
