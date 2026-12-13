/**
 * Play sessions: one metered session per player (the device lease), heartbeats with
 * monotonic progress, clean ends (also via sendBeacon) and the crash make-good.
 */
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import type { Arm, StartSessionResponse } from "@ownd/core";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { ApiError, notFound } from "../lib/errors";
import { newId, newSecret, sha256Hex } from "../lib/util";
import { drainNotices, type NoticeKind } from "./budget";
import { availableCredits, grantCredit, grantsToday } from "./credits";
import { recordFunnel } from "./funnel";
import { loadProgress, sessionEndedError } from "./minutes";
import { coveredMinutes, percentOwned, playerPlan, progressDto, type GameRow, type PlayerRow, type ProgressRow, type SessionRow } from "./plan";

export const CRASH_CREDITS_PER_DAY = 3;
/** Pages heartbeat every 15 s; an open same-device session older than this on a new start did not survive. */
export const RELOAD_STALE_MS = 20_000;

async function licenceOf(ctx: Ctx, playerId: string, gameId: string) {
  const [l] = await ctx.db
    .select()
    .from(s.licences)
    .where(and(eq(s.licences.playerId, playerId), eq(s.licences.gameId, gameId)));
  return l ?? null;
}

/** Creates the player's progress for a game on first play, snapshotting the current plan. */
export async function ensureProgress(ctx: Ctx, player: PlayerRow, game: GameRow, visitorId: string | null, arm: Arm): Promise<ProgressRow> {
  const at = new Date(ctx.clock.now());
  await ctx.db
    .insert(s.progress)
    .values({
      playerId: player.id,
      gameId: game.id,
      visitorId,
      arm,
      planPriceShannons: game.priceShannons,
      planMedianMinutes: game.medianMinutes,
      planFreeMinutes: game.freeMinutes,
      planPaidMinutes: game.paidMinutes,
      capShannons: game.priceShannons,
      priceVersion: game.priceVersion,
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoNothing();
  if (visitorId)
    await ctx.db
      .update(s.progress)
      .set({ visitorId, arm })
      .where(and(eq(s.progress.playerId, player.id), eq(s.progress.gameId, game.id), isNull(s.progress.visitorId)));
  return (await loadProgress(ctx, player.id, game.id))!;
}

export async function startSession(
  ctx: Ctx,
  player: PlayerRow,
  req: { slug: string; deviceId: string; arm: Arm; takeover: boolean },
  visitorId: string | null,
): Promise<StartSessionResponse & { streamTicket: string }> {
  const [game] = await ctx.db.select().from(s.games).where(eq(s.games.slug, req.slug));
  if (!game) throw notFound("game");

  return ctx.locks.run(`lease:${player.id}`, async () => {
    // A game under review stays playable for players who already started it; delisted ones only for owners.
    const existing = await loadProgress(ctx, player.id, game.id);
    const allowed = game.status === "live" || (game.status === "review" && !!existing) || !!existing?.ownedAt;
    if (!allowed) throw new ApiError("game_unavailable", "This game is not available right now.");
    let p = await ensureProgress(ctx, player, game, visitorId, req.arm);
    const owned = !!p.ownedAt;
    const now = ctx.clock.now();
    const at = new Date(now);
    const sessionId = newId("se");

    if (!owned) {
      const open = await ctx.db
        .select()
        .from(s.sessions)
        .where(and(eq(s.sessions.playerId, player.id), isNull(s.sessions.endedAt), eq(s.sessions.metered, true)));
      if (open.some((o) => o.deviceId !== req.deviceId) && !req.takeover)
        throw new ApiError("device_conflict", "You're playing on another device. Continue on this device?");
      for (const o of open) {
        let reason = o.deviceId === req.deviceId ? "replaced" : "takeover";
        // A reload after a tab crash: the old page sent no end and stopped heartbeating mid-play.
        if (reason === "replaced" && now - o.lastHeartbeatAt.getTime() > RELOAD_STALE_MS && (await isSilentCrash(ctx, o))) reason = "crash";
        const ended = await ctx.db
          .update(s.sessions)
          .set({ endedAt: at, endReason: reason })
          .where(and(eq(s.sessions.id, o.id), isNull(s.sessions.endedAt)))
          .returning({ id: s.sessions.id });
        if (ended.length) {
          if (reason === "crash") await grantCrashCredit(ctx, o);
          ctx.sse.publish(o.id, { type: "takeover", by: reason === "takeover" ? "another-device" : "same-device" });
          ctx.sse.close(o.id);
        }
      }
      p = (await loadProgress(ctx, player.id, game.id)) ?? p;
    }

    const ticket = newSecret();
    await ctx.db.insert(s.sessions).values({
      id: sessionId,
      playerId: player.id,
      gameId: game.id,
      deviceId: req.deviceId,
      arm: req.arm,
      metered: !owned,
      streamTicketHash: sha256Hex(ticket),
      startedAt: at,
      startActiveMs: p.activeMs,
      activeMs: p.activeMs,
      lastHeartbeatAt: at,
    });
    const [after] = await ctx.db
      .update(s.progress)
      .set({ sessionsCount: sql`${s.progress.sessionsCount} + 1`, crashNoticeMinute: null, priceDropNotice: false, updatedAt: at })
      .where(and(eq(s.progress.playerId, player.id), eq(s.progress.gameId, game.id)))
      .returning();
    if (after?.visitorId && after.arm) {
      // A session means the visitor opened the page and pressed Play, even if the page's own funnel
      // posts were lost (blocked request, API-only client); recording them here keeps every later stage
      // a subset of "opened" (dedupe per visitor, game and stage).
      for (const stage of ["opened", "pressed_play"] as const) await recordFunnel(ctx.db, { visitorId: after.visitorId, gameId: game.id, arm: after.arm, stage, at: now });
      if (after.sessionsCount === 2) await recordFunnel(ctx.db, { visitorId: after.visitorId, gameId: game.id, arm: after.arm, stage: "second_session", at: now });
    }

    const crashNotice = p.crashNoticeMinute !== null ? { minute: p.crashNoticeMinute } : null;
    const priceDropNotice = p.priceDropNotice;
    p = after ?? p;
    const plan = playerPlan(p);
    const hub = await ctx.fiber.hubInfo().catch(() => {
      throw new ApiError("internal", "The payment hub is not reachable right now.", 503);
    });
    return {
      sessionId,
      meter: {
        minuteMs: ctx.config.minuteMs,
        freeMinutes: plan.freeMinutes,
        minutesToOwn: plan.minutesToOwn,
        paidMinutesToOwn: plan.paidMinutesToOwn,
        idleTimeoutMs: game.idleTimeoutS * 1000,
      },
      progress: progressDto(p, game, ctx.config.minuteMs, await licenceOf(ctx, player.id, game.id), await availableCredits(ctx.db, player.id, game.id, now)),
      crashNotice,
      priceDropNotice,
      hub: { pubkey: hub.pubkey, peerAddress: ctx.config.hubPeerAddress },
      streamTicket: ticket,
    };
  });
}

async function ownSession(ctx: Ctx, player: PlayerRow, sessionId: string): Promise<SessionRow> {
  const [session] = await ctx.db
    .select()
    .from(s.sessions)
    .where(and(eq(s.sessions.id, sessionId), eq(s.sessions.playerId, player.id)));
  if (!session) throw notFound("session");
  return session;
}

/** Active time may not run past what is covered (plus a second of slack) unless the game is owned. */
function cappedActive(p: ProgressRow, activeMs: number, minuteMs: number): number {
  if (p.ownedAt) return activeMs;
  return Math.min(activeMs, coveredMinutes(p) * minuteMs + 1000);
}

export async function heartbeat(
  ctx: Ctx,
  player: PlayerRow,
  sessionId: string,
  req: { activeMs: number; minute: number; lastInputAt: number; level: number | null; paused: string[] },
): Promise<{ ok: true; notices: Array<{ kind: NoticeKind; message: string }> }> {
  const session = await ownSession(ctx, player, sessionId);
  if (session.endedAt) throw sessionEndedError(session);
  const p = await loadProgress(ctx, player.id, session.gameId);
  if (!p) throw notFound("progress");
  const at = new Date(ctx.clock.now());
  const active = cappedActive(p, req.activeMs, ctx.config.minuteMs);
  await ctx.db
    .update(s.sessions)
    .set({
      lastHeartbeatAt: at,
      activeMs: sql`greatest(${s.sessions.activeMs}, ${active})`,
      lastMinute: req.minute,
      lastInputAt: new Date(Math.min(req.lastInputAt, at.getTime())),
      lastPaused: req.paused,
      level: req.level,
    })
    .where(eq(s.sessions.id, session.id));
  await ctx.db
    .update(s.progress)
    .set({
      activeMs: sql`greatest(${s.progress.activeMs}, ${active})`,
      maxLevel: req.level === null ? undefined : sql`greatest(coalesce(${s.progress.maxLevel}, 0), ${req.level})`,
      updatedAt: at,
    })
    .where(and(eq(s.progress.playerId, player.id), eq(s.progress.gameId, session.gameId)));
  return { ok: true, notices: await drainNotices(ctx, player.id) };
}

/**
 * Grants the crash make-good for a session the server classified as crashed in its latest paid minute:
 * one credit per crashed minute, at most CRASH_CREDITS_PER_DAY per player, game and UTC day.
 */
export async function grantCrashCredit(ctx: Ctx, session: SessionRow): Promise<boolean> {
  const minute = session.lastMinute;
  return ctx.locks.run(`credit:${session.playerId}:${session.gameId}`, async () => {
    const now = ctx.clock.now();
    if ((await grantsToday(ctx.db, session.playerId, session.gameId, "crash", now)) >= CRASH_CREDITS_PER_DAY) return false;
    const [already] = await ctx.db
      .select({ id: s.creditGrants.id })
      .from(s.creditGrants)
      .where(and(eq(s.creditGrants.playerId, session.playerId), eq(s.creditGrants.gameId, session.gameId), eq(s.creditGrants.kind, "crash"), eq(s.creditGrants.minute, minute)));
    if (already) return false;
    await ctx.db.transaction(async (tx) => {
      await grantCredit(ctx, tx, { playerId: session.playerId, gameId: session.gameId, kind: "crash", minute, sessionId: session.id });
      await tx
        .update(s.progress)
        .set({ crashNoticeMinute: minute, updatedAt: new Date(now) })
        .where(and(eq(s.progress.playerId, session.playerId), eq(s.progress.gameId, session.gameId)));
    });
    return true;
  });
}

/** Ends a session once; returns false if it had already ended. */
export async function closeSession(ctx: Ctx, session: SessionRow, reason: string, activeMs: number | null): Promise<boolean> {
  const at = new Date(ctx.clock.now());
  const p = await loadProgress(ctx, session.playerId, session.gameId);
  const active = p && activeMs !== null ? cappedActive(p, activeMs, ctx.config.minuteMs) : null;
  const rows = await ctx.db
    .update(s.sessions)
    .set({ endedAt: at, endReason: reason, ...(active !== null ? { activeMs: sql`greatest(${s.sessions.activeMs}, ${active})` } : {}) })
    .where(and(eq(s.sessions.id, session.id), isNull(s.sessions.endedAt)))
    .returning({ id: s.sessions.id });
  if (rows.length === 0) return false;
  if (active !== null)
    await ctx.db
      .update(s.progress)
      .set({ activeMs: sql`greatest(${s.progress.activeMs}, ${active})`, updatedAt: at })
      .where(and(eq(s.progress.playerId, session.playerId), eq(s.progress.gameId, session.gameId)));
  ctx.sse.close(session.id);
  return true;
}

/** Index of the player's most recent paid minute in a game, or null. */
export async function latestPaidMinute(ctx: Ctx, playerId: string, gameId: string): Promise<number | null> {
  const [row] = await ctx.db
    .select({ minute: s.minutes.minuteIndex })
    .from(s.minutes)
    .where(and(eq(s.minutes.playerId, playerId), eq(s.minutes.gameId, gameId), eq(s.minutes.kind, "paid"), eq(s.minutes.status, "paid")))
    .orderBy(desc(s.minutes.minuteIndex))
    .limit(1);
  return row?.minute ?? null;
}

/**
 * Only the server decides crashes: a silent metered session is a crash when its last heartbeat showed
 * active play (or a frozen game) in the player's latest paid minute, with its reported play time
 * inside that minute.
 */
export async function isSilentCrash(ctx: Ctx, session: SessionRow): Promise<boolean> {
  if (!session.metered) return false;
  const [game] = await ctx.db.select({ idleTimeoutS: s.games.idleTimeoutS }).from(s.games).where(eq(s.games.id, session.gameId));
  if (classifySilent(session, (game?.idleTimeoutS ?? 60) * 1000) !== "crash-candidate") return false;
  const latest = await latestPaidMinute(ctx, session.playerId, session.gameId);
  if (latest === null || session.lastMinute !== latest) return false;
  const m = ctx.config.minuteMs;
  return session.activeMs >= latest * m - 1000 && session.activeMs <= (latest + 1) * m + 1000;
}

/** Pause reasons that mean the game itself failed; any other pause makes a silence idle, never a crash. */
export const GAME_FAILURE_PAUSES: readonly string[] = ["unresponsive"];

/**
 * Classifies a session that went silent (no clean end). Browsers throttle hidden tabs and the shim
 * stops posting frames there, so silence is only a crash candidate when the last heartbeat showed
 * active play (nothing paused) or only a game failure; the caller then requires a paid minute.
 */
export function classifySilent(session: SessionRow, idleTimeoutMs: number): "idle" | "crash-candidate" {
  if (session.lastPaused.length > 0) return session.lastPaused.every((r) => GAME_FAILURE_PAUSES.includes(r)) ? "crash-candidate" : "idle";
  const lastInput = session.lastInputAt?.getTime() ?? session.startedAt.getTime();
  if (session.lastHeartbeatAt.getTime() - lastInput >= idleTimeoutMs) return "idle";
  return "crash-candidate";
}

export async function endSession(
  ctx: Ctx,
  player: PlayerRow,
  sessionId: string,
  req: { reason: string; activeMs: number },
): Promise<{
  receipt: { sessionId: string; slug: string; minutesPlayed: number; paidMinutes: number; paidShannons: string; feeShannons: string; percentOwned: number; priceShannons: string };
}> {
  const session = await ownSession(ctx, player, sessionId);
  // The page cannot declare a crash (that would mint free minutes); a page-reported crash is an error end.
  const reason = req.reason === "crash" ? "error" : req.reason;
  await closeSession(ctx, session, reason, req.activeMs);
  return { receipt: await sessionReceipt(ctx, session.id) };
}

export async function sessionReceipt(ctx: Ctx, sessionId: string) {
  const [session] = await ctx.db.select().from(s.sessions).where(eq(s.sessions.id, sessionId));
  if (!session) throw notFound("session");
  const [game] = await ctx.db.select().from(s.games).where(eq(s.games.id, session.gameId));
  const p = await loadProgress(ctx, session.playerId, session.gameId);
  if (!game || !p) throw notFound("game");
  const [agg] = await ctx.db
    .select({ n: count(), total: sql<string>`coalesce(sum(${s.invoices.total}), 0)`, fee: sql<string>`coalesce(sum(${s.invoices.owndFee}), 0)` })
    .from(s.invoices)
    .where(and(eq(s.invoices.sessionId, session.id), eq(s.invoices.status, "paid")));
  const played = Math.max(0, session.activeMs - session.startActiveMs) / ctx.config.minuteMs;
  return {
    sessionId: session.id,
    slug: game.slug,
    minutesPlayed: Math.round(played * 100) / 100,
    paidMinutes: Number(agg?.n ?? 0),
    paidShannons: String(agg?.total ?? "0"),
    feeShannons: String(agg?.fee ?? "0"),
    percentOwned: percentOwned(p, ctx.config.minuteMs),
    priceShannons: p.capShannons.toString(),
  };
}
