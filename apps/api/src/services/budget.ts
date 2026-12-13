/**
 * Daily budget across games: notices at 50% and 90%, a pause at 100%, each once per UTC day.
 * Spending counts minute charges (the price credited; the player pays a few shannons less because the
 * hub fee rounds up), so "$1 buys 33 minutes" holds exactly. A new invoice also reserves the player's
 * other live invoices, so several open invoices cannot overshoot the limit together.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { formatUsd, toDecimal, type Budget, type StreamEvent } from "@ownd/core";
import type { Ctx } from "../context";
import type { Db } from "../db/client";
import * as s from "../db/schema";
import { utcDay } from "../lib/util";
import type { PlayerRow } from "./plan";

export type NoticeKind = "budget50" | "budget90" | "budget100" | "price_drop" | "owned";

export async function budgetFor(ctx: Ctx, player: Pick<PlayerRow, "id" | "dailyBudget">, db: Db = ctx.db): Promise<Budget> {
  const day = utcDay(ctx.clock.now());
  const [row] = await db
    .select()
    .from(s.budgets)
    .where(and(eq(s.budgets.playerId, player.id), eq(s.budgets.day, day)));
  return {
    dailyLimit: toDecimal(player.dailyBudget),
    spentToday: toDecimal(row?.spent ?? 0n),
    alerted50: row?.alerted50 ?? false,
    alerted90: row?.alerted90 ?? false,
    day,
  };
}

/** Spent today plus the totals of the player's live invoices for other minutes created today. */
export async function committedToday(ctx: Ctx, playerId: string, exclude: { gameId: string; minuteIndex: number } | null): Promise<bigint> {
  const now = ctx.clock.now();
  const day = utcDay(now);
  const [b] = await ctx.db
    .select({ spent: s.budgets.spent })
    .from(s.budgets)
    .where(and(eq(s.budgets.playerId, playerId), eq(s.budgets.day, day)));
  const dayStart = new Date(`${day}T00:00:00.000Z`);
  const live = await ctx.db
    .select({ gameId: s.invoices.gameId, minuteIndex: s.invoices.minuteIndex, charge: s.invoices.charge })
    .from(s.invoices)
    .where(and(eq(s.invoices.playerId, playerId), inArray(s.invoices.status, [...s.LIVE_INVOICE_STATUSES]), sql`${s.invoices.createdAt} >= ${dayStart}`));
  let reserved = 0n;
  for (const r of live) if (!exclude || r.gameId !== exclude.gameId || r.minuteIndex !== exclude.minuteIndex) reserved += r.charge;
  return (b?.spent ?? 0n) + reserved;
}

export async function addSpend(db: Db, playerId: string, day: string, amount: bigint): Promise<void> {
  await db
    .insert(s.budgets)
    .values({ playerId, day, spent: amount })
    .onConflictDoUpdate({ target: [s.budgets.playerId, s.budgets.day], set: { spent: sql`${s.budgets.spent} + ${amount.toString()}` } });
}

export async function addNotice(ctx: Ctx, db: Db, playerId: string, kind: NoticeKind, message: string): Promise<void> {
  await db.insert(s.notices).values({ playerId, kind, message, createdAt: new Date(ctx.clock.now()) });
}

/** Undelivered notices for the heartbeat response; marks them delivered. */
export async function drainNotices(ctx: Ctx, playerId: string): Promise<Array<{ kind: NoticeKind; message: string }>> {
  const rows = await ctx.db
    .update(s.notices)
    .set({ deliveredAt: new Date(ctx.clock.now()) })
    .where(and(eq(s.notices.playerId, playerId), isNull(s.notices.deliveredAt)))
    .returning({ id: s.notices.id, kind: s.notices.kind, message: s.notices.message });
  return rows.sort((a, b) => a.id - b.id).map((r) => ({ kind: r.kind as NoticeKind, message: r.message }));
}

const THRESHOLDS = [
  { kind: "budget50", pct: 50n, column: "alerted50" },
  { kind: "budget90", pct: 90n, column: "alerted90" },
  { kind: "budget100", pct: 100n, column: "alerted100" },
] as const;

/** Raises each threshold notice at most once per player per UTC day; pushes it over SSE. */
export async function checkBudgetNotices(ctx: Ctx, playerId: string): Promise<NoticeKind[]> {
  const [player] = await ctx.db.select().from(s.players).where(eq(s.players.id, playerId));
  if (!player) return [];
  const day = utcDay(ctx.clock.now());
  const raised: NoticeKind[] = [];
  for (const t of THRESHOLDS) {
    const col = s.budgets[t.column];
    const hit = await ctx.db
      .update(s.budgets)
      .set({ [t.column]: true })
      .where(and(eq(s.budgets.playerId, playerId), eq(s.budgets.day, day), eq(col, false), sql`${s.budgets.spent} * 100 >= ${(player.dailyBudget * t.pct).toString()}`))
      .returning({ spent: s.budgets.spent });
    if (hit.length === 0) continue;
    const limit = formatUsd(player.dailyBudget);
    const message =
      t.kind === "budget100" ? `Today's ${limit} budget is used.` : `You've used ${t.pct}% of today's ${limit} budget.`;
    await addNotice(ctx, ctx.db, playerId, t.kind, message);
    const budget = await budgetFor(ctx, player);
    ctx.sse.publishToPlayer(playerId, { type: "budget", budget });
    ctx.sse.publishToPlayer(playerId, { type: "notice", notice: { kind: t.kind, message } } satisfies StreamEvent);
    raised.push(t.kind);
  }
  return raised;
}
