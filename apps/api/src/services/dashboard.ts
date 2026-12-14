/**
 * Developer dashboard: minutes, paying players, share past the free minutes, share owning,
 * drop-off by minute and level, revenue against an ads baseline, Ownd's fee, arriving payment hashes,
 * the 7-stage funnel by arm and what the hub owes in fallback mode.
 */
import { and, count, desc, eq, sql } from "drizzle-orm";
import { ARMS, FUNNEL_STAGES, toDecimal, type Dashboard } from "@ownd/core";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { publicGames, ownGame } from "./games";
import { owedFor } from "./payouts";
import type { DeveloperRow } from "./plan";

/** Display ads earn roughly $1-3 per 1,000 minutes of play, in cents. */
export const ADS_BASELINE_CENTS = { low: 100, high: 300 };
const MAX_DROPOFF_POINTS = 600;

const share = (n: number, d: number) => (d === 0 ? 0 : Math.round((n / d) * 1000) / 1000);

export async function dashboard(ctx: Ctx, dev: DeveloperRow, gameId: string): Promise<Dashboard> {
  const game = await ownGame(ctx, dev, gameId);
  const [pub] = await publicGames(ctx, { slug: game.slug });
  const minuteMs = ctx.config.minuteMs;

  const players = await ctx.db
    .select({ activeMs: s.progress.activeMs, paidMinutes: s.progress.paidMinutes, ownedAt: s.progress.ownedAt, maxLevel: s.progress.maxLevel, free: s.progress.planFreeMinutes })
    .from(s.progress)
    .where(eq(s.progress.gameId, game.id));
  const minutesOf = players.map((p) => Math.floor(p.activeMs / minuteMs));
  const minutes = minutesOf.reduce((a, b) => a + b, 0);
  const paying = players.filter((p) => p.paidMinutes > 0).length;
  const pastFree = players.filter((p) => p.paidMinutes > 0 || p.activeMs >= p.free * minuteMs).length;
  const owning = players.filter((p) => p.ownedAt).length;

  const [money] = await ctx.db
    .select({
      n: count(),
      revenue: sql<string>`coalesce(sum(${s.invoices.developerShare}), 0)`,
      fee: sql<string>`coalesce(sum(${s.invoices.owndFee}), 0)`,
    })
    .from(s.invoices)
    .where(and(eq(s.invoices.gameId, game.id), eq(s.invoices.status, "paid")));
  const revenue = BigInt(money?.revenue ?? "0");
  const [paidRow] = await ctx.db
    .select({ n: count() })
    .from(s.minutes)
    .where(and(eq(s.minutes.gameId, game.id), eq(s.minutes.kind, "paid"), eq(s.minutes.status, "paid")));

  const maxMinute = Math.min(MAX_DROPOFF_POINTS, Math.max(0, ...minutesOf));
  const dropOff = Array.from({ length: maxMinute }, (_, i) => ({ minute: i + 1, players: minutesOf.filter((m) => m >= i + 1).length }));
  const maxLevel = Math.max(-1, ...players.map((p) => p.maxLevel ?? -1));
  // Levels are 1-based as games report them through ownd.level(n); 0 means "no level reported".
  const levels = Array.from({ length: Math.max(0, maxLevel) }, (_, i) => ({ level: i + 1, players: players.filter((p) => (p.maxLevel ?? 0) >= i + 1).length }));

  const funnelRows = await ctx.db
    .select({ arm: s.funnelEvents.arm, stage: s.funnelEvents.stage, n: count() })
    .from(s.funnelEvents)
    .where(eq(s.funnelEvents.gameId, game.id))
    .groupBy(s.funnelEvents.arm, s.funnelEvents.stage);
  const funnel = ARMS.flatMap((arm) =>
    FUNNEL_STAGES.map((stage) => ({ arm, stage, visitors: Number(funnelRows.find((r) => r.arm === arm && r.stage === stage)?.n ?? 0) })),
  );

  const recent = await ctx.db
    .select()
    .from(s.invoices)
    .where(and(eq(s.invoices.gameId, game.id), eq(s.invoices.status, "paid")))
    .orderBy(desc(s.invoices.paidAt))
    .limit(20);

  return {
    game: pub!,
    totals: {
      minutes,
      paidMinutes: Number(paidRow?.n ?? 0),
      players: players.length,
      payingPlayers: paying,
      pastFreeShare: share(pastFree, players.length),
      owningShare: share(owning, players.length),
      revenue: toDecimal(revenue),
      owndFee: String(money?.fee ?? "0"),
      revenuePer1000Minutes: toDecimal(minutes > 0 ? (revenue * 1000n) / BigInt(minutes) : 0n),
      adsBaselinePer1000MinutesCents: ADS_BASELINE_CENTS,
      owed: toDecimal(await owedFor(ctx, game.id)),
    },
    dropOff,
    levels,
    funnel,
    recentPayments: recent.map((r) => ({
      paymentHash: r.paymentHash,
      minute: r.minuteIndex,
      invoiceAmount: toDecimal(r.developerShare),
      fee: toDecimal(r.owndFee),
      arrivedAt: r.arrivedAt ? r.arrivedAt.getTime() : null,
    })),
    payout: { mode: dev.payoutMode as "own_node" | "pilot_account", nodePubkey: dev.nodePubkey, channelId: dev.hubChannelId },
  };
}
