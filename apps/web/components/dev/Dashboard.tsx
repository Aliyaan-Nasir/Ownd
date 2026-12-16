"use client";

import { FUNNEL_STAGES, formatCkb, formatUsd, storeCopy, type Dashboard, type FunnelStage } from "@ownd/core";
import { useEffect, useId, useState } from "react";
import { describeError, getApi, isApiError } from "../../lib/api";
import { ckbRounded, count, revenueVsAds } from "../../lib/dev/money";
import { expireDevSession } from "../../lib/dev/session";
import { CHAIN, IS_MAINNET, rateNote } from "../../lib/env";
import { clockTime, gameRate, money, pct, priceShort, rateText } from "../../lib/format";
import { useAsync } from "../../lib/hooks";
import { Button, Hash, Icon, Note, Panel, Stat, StatRow } from "../ui";
import { ChartCard, DropOffChart, DropOffTable, FunnelChart, FunnelTable, Legend, LevelsChart, LevelsTable, RevenueCompare, type FunnelRow } from "./charts";
import c from "./charts.module.css";
import d from "./dashboard.module.css";
import s from "./dev.module.css";
import { GameError, GameHeader, GameLoading, OwnerGame } from "./GameHeader";
import { readScreen, ScreenFields, screenDraft } from "./ScreenFields";
import { SharePanel } from "./SharePanel";

const STAGE_LABELS: Record<FunnelStage, string> = {
  opened: "Opened the page",
  pressed_play: "Pressed Play",
  channel_ready: "Wallet ready",
  first_paid_minute: "First paid minute",
  paid_minutes: "Kept paying",
  second_session: "Came back",
  reached_cap: "Own it",
};

/** The design viewport: how the play page fits the game to phones. Never touches the price. */
function ScreenEditor({ data, onSaved }: { data: Dashboard; onSaved(): void }) {
  const g = data.game;
  const id = useId();
  const [draft, setDraft] = useState(() => screenDraft(g.viewport));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const read = readScreen(draft);
  const same = JSON.stringify(read.viewport) === JSON.stringify(g.viewport);
  return (
    <div className={d.span2} data-testid="screen-editor">
      <Panel title="Screen" description="How the play page fits your game to phones and small windows. Changing it never changes the price.">
      <form
        className={d.screenForm}
        onSubmit={async (e) => {
          e.preventDefault();
          if (read.error) {
            setMsg({ ok: false, text: read.error });
            return;
          }
          setBusy(true);
          setMsg(null);
          try {
            await getApi().updateSettings(g.id, { viewport: read.viewport });
            setMsg({ ok: true, text: "Saved. Players see the new fit the next time the game loads." });
            onSaved();
          } catch (err) {
            if (isApiError(err, "unauthorized")) expireDevSession();
            setMsg({ ok: false, text: describeError(err) });
          } finally {
            setBusy(false);
          }
        }}
      >
        <ScreenFields value={draft} onChange={(next) => (setDraft(next), setMsg(null))} showError={!!msg && !msg.ok} name={`${id}-screen`} />
        <div className={s.saveRow}>
          <Button type="submit" variant="secondary" busy={busy} disabled={same} data-testid="screen-save">
            Save screen
          </Button>
          {msg && (
            <span className={msg.ok ? s.saved : s.error} role="status">
              {msg.text}
            </span>
          )}
        </div>
      </form>
      </Panel>
    </div>
  );
}

function DashboardView({ data, reload, readOnly = false }: { data: Dashboard; reload(): void; readOnly?: boolean }) {
  const g = data.game;
  const t = data.totals;
  const price = BigInt(g.priceShannons);
  const rate = gameRate(g);
  const copyA = storeCopy("A", { price: priceShort(price), rate: rateText(rate), freeMinutes: g.freeMinutes });
  const copyB = storeCopy("B", { price: priceShort(price), rate: rateText(rate), freeMinutes: g.freeMinutes });
  const funnel: FunnelRow[] = FUNNEL_STAGES.map((stage) => ({
    stage,
    label: STAGE_LABELS[stage],
    a: data.funnel.find((f) => f.arm === "A" && f.stage === stage)?.visitors ?? 0,
    b: data.funnel.find((f) => f.arm === "B" && f.stage === stage)?.visitors ?? 0,
  }));
  const { owndDollars: per1000, adsLow, adsHigh, times } = revenueVsAds(BigInt(t.revenuePer1000Minutes), t.adsBaselinePer1000MinutesCents);
  const owed = BigInt(t.owed);
  // The owner reads "you"; a pilot dashboard is read by anyone, so it names the developer.
  const to = readOnly ? "the developer" : "you";

  return (
    <>
      <GameHeader game={g} current="dashboard" readOnly={readOnly} />

      <Note className={d.pilot} tone={readOnly ? "accent" : "neutral"}>
        {readOnly ? `Read-only view of a pilot game Ownd runs on ${CHAIN.label}; sign in to list your own game. ` : ""}
        Developer nodes run by Ownd for the pilot. {IS_MAINNET ? `Figures are CKB, shown in dollars at ${rateNote()}.` : `Figures are testnet CKB, ${rateNote()}.`}
      </Note>

      <div className={d.stats} data-testid="dashboard-tiles">
        <StatRow label="Totals">
          <Stat label={`Revenue to ${to}`} icon="coin" tone="accent" value={<span data-testid="tile-revenue">{formatUsd(BigInt(t.revenue))}</span>} note={ckbRounded(BigInt(t.revenue))} />
          <Stat label="Minutes played" icon="clock" value={<span data-testid="tile-minutes">{count(t.minutes)}</span>} note={`${count(t.paidMinutes)} paid`} />
          <Stat label="Paying players" icon="users" value={count(t.payingPlayers)} note={`of ${count(t.players)} ${t.players === 1 ? "player" : "players"}`} />
          <Stat label="Kept playing" icon="play" value={pct(t.pastFreeShare)} note={`past minute ${g.freeMinutes}`} bar={t.pastFreeShare} />
          <Stat label="Own the game" icon="seal" value={pct(t.owningShare)} note="reached the price" bar={t.owningShare} />
          <Stat label="Ownd fee" icon="spark" value={formatUsd(BigInt(t.owndFee))} note="10% of each minute" />
        </StatRow>
      </div>

      <div className={d.grid}>
        <div className={d.span2}>
          <ChartCard
            title="Players still playing, by minute"
            sub="Where players stop. The first dashed line marks the end of the free minutes; the second, the minute they own it."
            table={<DropOffTable data={data.dropOff} />}
            testId="chart-dropoff"
          >
            <DropOffChart data={data.dropOff} freeMinutes={g.freeMinutes} minutesToOwn={g.minutesToOwn} readOnly={readOnly} />
          </ChartCard>
        </div>

        <ChartCard
          title="Revenue per 1,000 minutes"
          sub={`What 1,000 minutes of play earn ${to} here, beside what ads typically pay.`}
          table={
            <table className={c.table}>
              <thead>
                <tr>
                  <th scope="col">Source</th>
                  <th scope="col">Per 1,000 minutes</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>{readOnly ? "On Ownd, to the developer" : "Ownd, to you"}</td>
                  <td>{formatUsd(BigInt(t.revenuePer1000Minutes))}</td>
                </tr>
                <tr>
                  <td>Ads, typical</td>
                  <td>
                    ${adsLow.toFixed(2)}-{adsHigh.toFixed(2)}
                  </td>
                </tr>
              </tbody>
            </table>
          }
          testId="chart-revenue"
        >
          <RevenueCompare label={readOnly ? "On Ownd" : "Ownd, to you"} owndDollars={per1000} adsLow={adsLow} adsHigh={adsHigh} />
          <p className={d.ratio}>
            {times >= 1.05 ? (
              <>
                About <strong>{times >= 10 ? Math.round(times) : times.toFixed(1)}x</strong> the top of the ads range.
              </>
            ) : per1000 > 0 ? (
              "In the range ads pay."
            ) : (
              "Appears once players pay for minutes."
            )}
          </p>
        </ChartCard>

        <Panel title="Payout" description={`Each paid minute is an invoice on ${readOnly ? "the developer's" : "your"} payout node for 90% of the minute; the hub keeps 10% as it forwards.`}>
          <dl className={d.kv}>
            <div className={d.kvRow}>
              <dt>Receives</dt>
              <dd>{data.payout.mode === "own_node" ? (readOnly ? "The developer's Fiber node" : "Your Fiber node") : "Pilot account (custodial, run by Ownd)"}</dd>
            </div>
            {data.payout.nodePubkey && (
              <div className={d.kvRow}>
                <dt>Node</dt>
                <dd>
                  <Hash value={data.payout.nodePubkey} head={8} tail={6} />
                </dd>
              </div>
            )}
            <div className={d.kvRow}>
              <dt>Hub channel</dt>
              <dd>{data.payout.channelId ? <Hash value={data.payout.channelId} head={8} tail={6} /> : <span className={s.muted}>opens with the first payment</span>}</dd>
            </div>
            <div className={d.kvRow}>
              <dt>Received so far</dt>
              <dd className="tnum">{ckbRounded(BigInt(t.revenue))}</dd>
            </div>
            <div className={d.kvRow}>
              <dt>Owed to {to}</dt>
              <dd className="tnum">
                {owed > 0n ? formatUsd(owed) : "$0.00"} <span className={s.muted}>{owed > 0n ? `queued while ${readOnly ? "the developer's" : "your"} node was offline` : "nothing outstanding"}</span>
              </dd>
            </div>
          </dl>
        </Panel>

        <div className={d.span2}>
          <ChartCard
            title="Funnel by game page headline"
            sub="Each visitor sees one of two headlines on the game page, at random. Percentages are of visitors who opened the page."
            legend={
              <Legend
                items={[
                  { label: `A: "${copyA.headline}"`, series: "a" },
                  { label: `B: "${copyB.headline}"`, series: "b" },
                ]}
              />
            }
            table={<FunnelTable rows={funnel} />}
            testId="chart-funnel"
          >
            <FunnelChart rows={funnel} />
          </ChartCard>
        </div>

        <div className={d.span2} data-testid="recent-payments">
          <Panel
            title="Arriving payments"
            description={`The latest minutes paid to ${readOnly ? "the developer's" : "your"} node, by payment hash. Refreshes every 10 seconds.`}
            actions={<span className={d.live}>Live</span>}
          >
            {data.recentPayments.length === 0 ? (
              <p className={s.muted}>No payments yet. They appear here within seconds of a player&apos;s first paid minute.</p>
            ) : (
              <table className={d.payTable}>
                <thead>
                  <tr>
                    <th scope="col">Minute</th>
                    <th scope="col">{readOnly ? "To developer" : "To you"}</th>
                    <th scope="col">Hub fee</th>
                    <th scope="col">Payment hash</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recentPayments.slice(0, 6).map((p) => (
                    <tr key={p.paymentHash}>
                      <td className={d.payMinute}>min {p.minute}</td>
                      <td className={d.payAmount} title={`${formatCkb(BigInt(p.invoiceAmount))} to ${to}`}>
                        {money(BigInt(p.invoiceAmount))}
                      </td>
                      <td className={d.payFee} title={`fee ${formatCkb(BigInt(p.fee))}`}>
                        <span className={d.payLabel}>fee </span>
                        {money(BigInt(p.fee))}
                      </td>
                      <td className={d.payHash}>
                        <Hash value={p.paymentHash} />
                      </td>
                      <td className={d.payStatus}>
                        {p.arrivedAt ? (
                          <span className={d.arrived}>
                            <Icon name="check" size={14} /> Arrived {clockTime(p.arrivedAt)}
                          </span>
                        ) : (
                          <span className={d.pending}>On its way</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
        </div>

        {data.levels.length > 0 ? (
          <ChartCard title="Players reaching each level" sub="Reported by games that use the optional Ownd SDK." table={<LevelsTable levels={data.levels} />} testId="chart-levels">
            <LevelsChart levels={data.levels} />
          </ChartCard>
        ) : (
          <Panel title="Levels">
            <p className={s.muted}>{readOnly ? "This game does not report levels yet. A game that calls ownd.level(n) (optional SDK) shows where players stop, level by level." : "Call ownd.level(n) from your game (optional SDK) to see where players stop, level by level."}</p>
          </Panel>
        )}

        <SharePanel slug={g.slug} title={g.title} />

        {!readOnly && <ScreenEditor data={data} onSaved={reload} />}
      </div>
    </>
  );
}

export function DashboardPage({ gameId }: { gameId: string }) {
  return (
    <OwnerGame gameId={gameId} signInTitle="Sign in to see your dashboard" refresh>
      {(data, reload) => <DashboardView data={data} reload={reload} />}
    </OwnerGame>
  );
}

/** Read-only dashboard of a pilot game (no developer account needed); refreshes every 10 seconds. */
export function PilotDashboardPage({ slug }: { slug: string }) {
  const q = useAsync(() => getApi().pilotDashboard(slug), [slug]);
  const { reload } = q;
  useEffect(() => {
    const t = setInterval(reload, 10_000);
    return () => clearInterval(t);
  }, [reload]);
  if (q.data) return <DashboardView data={q.data} reload={reload} readOnly />;
  if (q.error) return <GameError error={q.error} notFound="No public dashboard for this game" reload={reload} backLabel="For developers" />;
  return <GameLoading />;
}
