"use client";

import { storeCopy } from "@ownd/core";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { describeError, getApi, isApiError } from "../../lib/api";
import { NETWORK_RULES } from "../../lib/env";
import { aboutDuration, creditLine, gamePlan, gameRate, money, plural, priceShort, rateText } from "../../lib/format";
import { recordFunnel } from "../../lib/funnel";
import { useAsync, useStoredValue } from "../../lib/hooks";
import { progressPercent, usePlayerMe } from "../../lib/player";
import { browserStore, KEYS, visitorId } from "../../lib/storage";
import { GameCover } from "../GameCover";
import { minutesPlayed } from "../library/progress";
import { Ring } from "../Ring";
import { Button, Icon, NetworkLabel, Panel, Pill, Skeleton, Stat, StatRow, ui } from "../ui";
import s from "./game.module.css";

/**
 * The way to owning the game, in minutes of play: the free minutes, then the paid ones up to the price. A player who
 * started sees how far along they are.
 */
function OwnPath({ freeMinutes, minutesToOwn, reached }: { freeMinutes: number; minutesToOwn: number; reached: number | null }) {
  const free = Math.min(1, freeMinutes / Math.max(1, minutesToOwn));
  const label = `${freeMinutes} free minutes, then paid minutes until you own it at minute ${minutesToOwn}${reached !== null ? `; you are ${Math.round(reached * 100)}% of the way` : ""}.`;
  return (
    <div className={`${ui.surface} ${s.path}`} data-testid="own-path">
      <div className={s.pathTrack} role="img" aria-label={label}>
        <span className={s.pathFree} style={{ width: `${free * 100}%` }} />
        <span className={s.pathPaid} />
        {reached !== null && <span className={s.pathReached} style={{ width: `${Math.min(1, reached) * 100}%` }} />}
      </div>
      <div className={s.pathLabels} aria-hidden="true">
        <span className={s.pathFreeLabel}>First {freeMinutes} min free</span>
        {reached !== null && <span>You are {Math.round(Math.min(1, reached) * 100)}% of the way</span>}
        <span>Yours at {minutesToOwn} min</span>
      </div>
    </div>
  );
}

function BackLink() {
  return (
    <Link href="/library" className={s.back}>
      <Icon name="arrow-left" size={16} /> Library
    </Link>
  );
}

export function GamePage({ slug }: { slug: string }) {
  const data = useAsync(() => getApi().getGame(slug, visitorId()), [slug]);
  const me = usePlayerMe();
  const storedAdult = useStoredValue(KEYS.adult) === "1";
  // A browser with no wallet yet may be a returning player whose data was cleared: restoring first keeps their wallet
  // (pressing Play would make a new one, and a browser with a wallet cannot restore another).
  const hasWallet = !!useStoredValue(KEYS.playerToken);
  const [adultChoice, setAdult] = useState<boolean | null>(null);
  const adult = adultChoice ?? storedAdult;
  const [needAdult, setNeedAdult] = useState(false);
  const [going, setGoing] = useState(false);
  const adultRef = useRef<HTMLInputElement>(null);
  const adultId = useId();

  useEffect(() => {
    if (data.data) void recordFunnel(getApi(), browserStore(), { visitorId: visitorId(), slug, arm: data.data.arm, stage: "opened" });
  }, [data.data, slug]);

  if (data.loading && !data.data)
    return (
      <div className={s.page} aria-busy="true">
        <BackLink />
        <div className={s.head}>
          <Skeleton width="40%" height={44} />
          <Skeleton width="25%" height={16} />
        </div>
        <div className={s.layout}>
          <Skeleton className={s.coverSkeleton} />
          <div className={`${ui.panel} ${s.side}`}>
            <Skeleton width="70%" height={30} />
            <Skeleton width="100%" height={70} />
            <Skeleton width="100%" height={52} />
          </div>
        </div>
      </div>
    );

  if (data.error || !data.data) {
    const missing = isApiError(data.error, "not_found");
    return (
      <div className={s.page}>
        <section className={s.lost} aria-labelledby="lost-title">
          <div className={s.lostCopy}>
            <span className={s.lostIndex}>{missing ? "Not found" : "Could not load"}</span>
            <h1 id="lost-title" className={s.lostTitle}>
              {missing ? "That game isn't here" : "Something went wrong"}
            </h1>
            <p className={s.lostLead}>{missing ? "It may have been renamed or taken down by its developer." : describeError(data.error)}</p>
            <div className={s.lostActions}>
              {!missing && (
                <Button variant="secondary" size="lg" onClick={data.reload}>
                  Try again
                </Button>
              )}
              <Link href="/library" className={`${ui.btn} ${ui.primary} ${ui.lg}`}>
                Back to the library
              </Link>
            </div>
          </div>
        </section>
      </div>
    );
  }

  const { game, arm } = data.data;
  const plan = gamePlan(game);
  const price = priceShort(plan.priceShannons);
  const rate = rateText(gameRate(game));
  const copy = storeCopy(arm, { price, rate, freeMinutes: game.freeMinutes });
  const progress = me.data?.progress.find((p) => p.slug === slug);
  const pr = progressPercent(game, progress);
  // In review: hidden from new players; players who already started may keep playing.
  const closed = (game.status === "review" || game.status === "delisted") && !pr;

  const play = async () => {
    if (!adult) {
      setNeedAdult(true);
      adultRef.current?.focus();
      return;
    }
    setGoing(true);
    browserStore().set(KEYS.adult, "1");
    await Promise.race([recordFunnel(getApi(), browserStore(), { visitorId: visitorId(), slug, arm, stage: "pressed_play" }), new Promise((r) => setTimeout(r, 400))]);
    // /play is cross-origin isolated: it must load as a new document.
    window.location.assign(`/play/${encodeURIComponent(slug)}`);
  };

  return (
    <div className={s.page} data-stagger>
      <BackLink />
      <header className={s.head}>
        <h1 id="game-title" className={s.title}>
          <span className={ui.gradientText}>{game.title}</span>
        </h1>
        <p className={s.credit}>
          {creditLine(game.authorCredit)}
          {game.developerName && !game.developerName.includes(game.authorCredit) && !game.authorCredit.includes(game.developerName) ? ` - listed by ${game.developerName}` : ""}
        </p>
        <div className={s.meta}>
          <Pill>{game.licenceSpdx} licence</Pill>
          {game.sourceUrl && (
            <a className={s.sourceLink} href={game.sourceUrl} target="_blank" rel="noreferrer noopener">
              Source <Icon name="external" size={12} />
            </a>
          )}
          {game.permission === "not_endorsed" && <Pill tone="warn">Not endorsed by the author</Pill>}
          {pr?.owned && <span className={s.ownedBadge}>Owned</span>}
        </div>
      </header>

      <div className={s.layout}>
        <div className={`${ui.surface} ${ui.lift} ${s.coverWrap}`}>
          <GameCover title={game.title} slug={game.slug} coverUrl={game.coverUrl} priority />
        </div>

        <div className={s.side}>
          {pr && progress ? (
            <Panel title="Your progress" className={s.progressPanel}>
              <div className={s.progressRow}>
                <Ring
                  size={76}
                  free={pr.free}
                  paid={pr.paid}
                  owned={pr.owned}
                  ariaLabel={pr.owned ? "Owned" : `${pr.percent}% owned`}
                  label={<span className={s.ringPct}>{pr.owned ? "100%" : `${pr.percent}%`}</span>}
                />
                <div className={s.progressText}>
                  <strong>{pr.owned ? "You own this game" : `You own ${pr.percent}% of it`}</strong>
                  <span>
                    {plural(minutesPlayed(progress), "minute")} played, {money(BigInt(progress.paidShannons))} paid
                  </span>
                  <span>{pr.owned ? "No meter: play as long as you like." : "Your progress carries over. Pick up where you left off."}</span>
                  {pr.owned && (
                    <Link href="/licences" className={s.licenceLink}>
                      {progress.licenceStatus === "confirmed" ? "See your licence" : "Licence status"} <Icon name="arrow-right" size={14} />
                    </Link>
                  )}
                </div>
              </div>
            </Panel>
          ) : null}

          <Panel className={`${ui.lift} ${s.offerPanel}`}>
            {pr?.owned ? (
              <p className={s.headline}>Yours to keep</p>
            ) : (
              <div className={s.offer}>
                <p className={s.headline} data-testid="store-headline">
                  {copy.headline}
                </p>
                <p className={s.detail}>{copy.detail}</p>
                <p className={s.ownsAfter}>You own it after {aboutDuration(game.minutesToOwn)} of play.</p>
              </div>
            )}

            {/* Asked once per browser (the play page's gate reads the same stored answer); kept while the visitor is answering. */}
            {(!storedAdult || adultChoice !== null) && (
              <label className={s.adult} htmlFor={adultId}>
                <input
                  ref={adultRef}
                  id={adultId}
                  type="checkbox"
                  checked={adult}
                  onChange={(e) => {
                    setAdult(e.target.checked);
                    setNeedAdult(false);
                  }}
                  aria-invalid={needAdult || undefined}
                  aria-describedby={needAdult ? `${adultId}-err` : undefined}
                />
                <span>I&apos;m 18 or older. Ownd is for adults; games here are not aimed at children.</span>
              </label>
            )}
            {needAdult && (
              <span id={`${adultId}-err`} className={ui.fieldError} role="alert">
                Please confirm you&apos;re 18 or older to play.
              </span>
            )}

            {game.status === "review" && (
              <p className={s.reviewNote} role="status">
                {pr ? "This game is being reviewed. You can keep playing; new players can start once it is approved." : "This game is being reviewed and will open to new players once it is approved."}
              </p>
            )}
            <Button variant="primary" size="lg" block onClick={() => void play()} busy={going} disabled={closed} data-testid="play-button">
              <Icon name="play" size={18} />
              {pr?.owned ? "Play" : pr ? "Keep playing" : `Play ${game.freeMinutes} minutes free`}
            </Button>
            <div className={s.fine} data-testid="play-fine">
              {!hasWallet ? (
                <>
                  <p>
                    {NETWORK_RULES.deposit
                      ? "No sign-up. A wallet is created in this browser when you press Play; you protect it with a passkey and add your own CKB."
                      : "No sign-up. A testnet wallet is created in this browser when you press Play."}
                  </p>
                  <p data-testid="restore-hint">
                    Played here before and cleared your browser?{" "}
                    {/* /wallet is cross-origin isolated: a full document load, never next/link. */}
                    <a href="/wallet" className={s.restoreLink}>
                      Restore your wallet with your passkey
                    </a>{" "}
                    first.
                  </p>
                </>
              ) : pr?.owned ? null : (
                <p>Your wallet in this browser pays after the free minutes, and never more than the price.</p>
              )}
              <NetworkLabel />
            </div>
          </Panel>
        </div>

        <div className={s.facts}>
          <StatRow label="Price and terms">
            <Stat label="Price" value={price} note="never more" />
            <Stat label="Free to start" value={`${game.freeMinutes} min`} />
            <Stat label="After that" value={rate} note="a minute" />
            <Stat label="Yours after" value={`${game.minutesToOwn} min`} note="of play" />
          </StatRow>
          <OwnPath freeMinutes={game.freeMinutes} minutesToOwn={game.minutesToOwn} reached={pr ? (pr.owned ? 1 : pr.free + pr.paid) : null} />
        </div>

        <Panel title="About the game" className={s.about}>
          <p className={s.blurb}>{game.blurb || "The developer hasn't written a description yet."}</p>
        </Panel>
      </div>
    </div>
  );
}
