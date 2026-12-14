/**
 * Exit questions (anonymous) and problem reports. A report pauses billing on the page and makes the
 * player's next minute free (at most one report credit per player per game per UTC day). Reports from
 * three different players who paid for the game, within 24 hours, send it to review.
 */
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { notFound } from "../lib/errors";
import { grantCredit, grantsToday } from "./credits";
import { maybeSendToReview } from "./games";
import type { PlayerRow } from "./plan";

export const REPORT_CREDITS_PER_DAY = 1;

async function gameId(ctx: Ctx, slug: string): Promise<string> {
  const [g] = await ctx.db.select({ id: s.games.id }).from(s.games).where(eq(s.games.slug, slug));
  if (!g) throw notFound("game");
  return g.id;
}

export async function recordExit(
  ctx: Ctx,
  req: { slug: string; arm: string; sessionId: string | null; stress: number | null; fairCentsPerMinute: number | null; comment: string | null },
): Promise<{ ok: true }> {
  await ctx.db.insert(s.exitAnswers).values({
    gameId: await gameId(ctx, req.slug),
    arm: req.arm,
    sessionId: req.sessionId,
    stress: req.stress,
    fairCentsPerMinute: req.fairCentsPerMinute === null ? null : String(req.fairCentsPerMinute),
    comment: req.comment,
    createdAt: new Date(ctx.clock.now()),
  });
  return { ok: true };
}

export async function recordReport(
  ctx: Ctx,
  player: PlayerRow,
  req: { slug: string; sessionId: string | null; reason: string },
): Promise<{ ok: true; creditGranted: boolean; review: boolean }> {
  const gid = await gameId(ctx, req.slug);
  return ctx.locks.run(`credit:${player.id}:${gid}`, async () => {
    const now = ctx.clock.now();
    const [progress] = await ctx.db
      .select({ ownedAt: s.progress.ownedAt, paidMinutes: s.progress.paidMinutes })
      .from(s.progress)
      .where(and(eq(s.progress.playerId, player.id), eq(s.progress.gameId, gid)));
    const creditGranted = (await grantsToday(ctx.db, player.id, gid, "report", now)) < REPORT_CREDITS_PER_DAY && !!progress && !progress.ownedAt;
    // Only players who paid for this game can push it to review; anyone else's report still pauses their own billing.
    const counts = (progress?.paidMinutes ?? 0) > 0;
    await ctx.db.transaction(async (tx) => {
      await tx.insert(s.reports).values({ playerId: player.id, gameId: gid, sessionId: req.sessionId, reason: req.reason, creditGranted, counts, createdAt: new Date(now) });
      if (creditGranted) await grantCredit(ctx, tx, { playerId: player.id, gameId: gid, kind: "report", minute: null, sessionId: req.sessionId });
    });
    const review = counts && (await maybeSendToReview(ctx, gid));
    return { ok: true as const, creditGranted, review };
  });
}
