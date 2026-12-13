/**
 * The one place a minute becomes paid. Both the page's `Success` report (with a preimage that hashes
 * to the payment hash) and the confirmer's `Paid` from the node call `settle`. A conditional update
 * on the invoice row makes it exactly once: progress, budget, payouts and funnel move only when the
 * row actually changed, all in one transaction. The node path also sets `arrived_at`.
 */
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { formatUsd } from "@ownd/core";
import type { Ctx } from "../context";
import type { Db } from "../db/client";
import * as s from "../db/schema";
import { utcDay } from "../lib/util";
import { addNotice, addSpend, checkBudgetNotices } from "./budget";
import { grantCredit } from "./credits";
import { PAID_MINUTES_STAGE_AT, recordFunnel } from "./funnel";
import { retireQuietly } from "./minutes";
import type { InvoiceRow } from "./plan";

export interface SettleResult {
  /** This call marked the invoice paid. */
  changed: boolean;
  /** This call recorded the node's confirmation (arrived at the developer or hub node). */
  arrived: boolean;
  owned: boolean;
  invoice: InvoiceRow | null;
  /** The invoice paid a minute that another invoice had already paid (refunded in kind). */
  duplicate?: boolean;
}

/** Marks a player as owning a game, once. Call inside a transaction; then `announceOwned`. */
export async function markOwned(ctx: Ctx, db: Db, playerId: string, gameId: string, via: "paid" | "price_drop"): Promise<boolean> {
  const now = new Date(ctx.clock.now());
  const rows = await db
    .update(s.progress)
    .set({ ownedAt: now, ownedVia: via, priceDropNotice: via === "price_drop", updatedAt: now })
    .where(and(eq(s.progress.playerId, playerId), eq(s.progress.gameId, gameId), isNull(s.progress.ownedAt)))
    .returning();
  const p = rows[0];
  if (!p) return false;
  const [game] = await db.select().from(s.games).where(eq(s.games.id, gameId));
  // Ownership is announced per game (the `owned` stream event carries the slug, and the session start
  // reports progress). A player-wide "owned" notice would reach whichever game the player opens next and
  // has no game attached, so only the price-drop explanation is queued as a notice.
  if (via === "price_drop") await addNotice(ctx, db, playerId, "price_drop", `Price dropped - you own ${game?.title ?? "it"}`);
  if (p.visitorId && p.arm) await recordFunnel(db, { visitorId: p.visitorId, gameId, arm: p.arm, stage: "reached_cap", at: ctx.clock.now() });
  return true;
}

/** Pushes the `owned` event to the player's open streams. */
export async function announceOwned(ctx: Ctx, playerId: string, gameId: string): Promise<void> {
  const [game] = await ctx.db.select({ slug: s.games.slug }).from(s.games).where(eq(s.games.id, gameId));
  if (game) ctx.sse.publishToPlayer(playerId, { type: "owned", slug: game.slug }, gameId);
}

export async function settle(ctx: Ctx, paymentHash: string, source: "page" | "node"): Promise<SettleResult> {
  const now = ctx.clock.now();
  const at = new Date(now);
  const result = await ctx.db.transaction(async (tx) => {
    const [inv] = await tx
      .update(s.invoices)
      .set({ status: "paid", paidAt: at, paidSource: source, updatedAt: at, ...(source === "node" ? { arrivedAt: at } : {}) })
      .where(and(eq(s.invoices.paymentHash, paymentHash), ne(s.invoices.status, "paid")))
      .returning();

    if (!inv) {
      if (source !== "node") return { changed: false, arrived: false, owned: false, invoice: null };
      const [arrived] = await tx
        .update(s.invoices)
        .set({ arrivedAt: at, updatedAt: at })
        .where(and(eq(s.invoices.paymentHash, paymentHash), eq(s.invoices.status, "paid"), isNull(s.invoices.arrivedAt)))
        .returning();
      if (arrived) await tx.update(s.minutes).set({ arrivedAt: at, updatedAt: at }).where(eq(s.minutes.paymentHash, paymentHash));
      return { changed: false, arrived: !!arrived, owned: false, invoice: arrived ?? null };
    }

    const [minute] = await tx
      .update(s.minutes)
      .set({
        kind: "paid",
        status: "paid",
        paymentHash,
        charge: inv.charge,
        amount: inv.developerShare,
        fee: inv.owndFee,
        paidAt: at,
        arrivedAt: inv.arrivedAt,
        updatedAt: at,
      })
      .where(and(eq(s.minutes.playerId, inv.playerId), eq(s.minutes.gameId, inv.gameId), eq(s.minutes.minuteIndex, inv.minuteIndex), ne(s.minutes.status, "paid")))
      .returning();

    // Money moved either way, so the budget and any fallback payout follow the invoice.
    await addSpend(tx, inv.playerId, utcDay(now), inv.charge);
    if (inv.route === "hub")
      await tx
        .update(s.payouts)
        .set({ status: "queued", updatedAt: at })
        .where(and(eq(s.payouts.paymentHash, paymentHash), eq(s.payouts.status, "pending")));

    if (!minute) {
      // Incident: the minute was already paid by another invoice (for example one that could not be read
      // while its node was down). Refund in kind with a free minute; owners need a manual on-chain refund.
      const [owner] = await tx
        .select({ ownedAt: s.progress.ownedAt })
        .from(s.progress)
        .where(and(eq(s.progress.playerId, inv.playerId), eq(s.progress.gameId, inv.gameId)));
      if (!owner?.ownedAt) await grantCredit(ctx, tx, { playerId: inv.playerId, gameId: inv.gameId, kind: "refund", minute: inv.minuteIndex, sessionId: inv.sessionId });
      ctx.log.error(
        { incident: "double_payment", paymentHash, playerId: inv.playerId, gameId: inv.gameId, minute: inv.minuteIndex, total: inv.total.toString(), refund: owner?.ownedAt ? "manual" : "credit" },
        "a second invoice was paid for an already paid minute",
      );
      return { changed: true, arrived: source === "node", owned: false, invoice: inv, duplicate: true };
    }

    const [p] = await tx
      .update(s.progress)
      .set({
        paidMinutes: sql`${s.progress.paidMinutes} + 1`,
        paidShannons: sql`${s.progress.paidShannons} + ${inv.charge.toString()}`,
        spentShannons: sql`${s.progress.spentShannons} + ${inv.total.toString()}`,
        feeShannons: sql`${s.progress.feeShannons} + ${inv.owndFee.toString()}`,
        lockedAt: sql`coalesce(${s.progress.lockedAt}, ${at.toISOString()}::timestamptz)`,
        updatedAt: at,
      })
      .where(and(eq(s.progress.playerId, inv.playerId), eq(s.progress.gameId, inv.gameId)))
      .returning();

    let owned = false;
    if (p) {
      if (p.visitorId && p.arm) {
        if (p.paidMinutes === 1) await recordFunnel(tx, { visitorId: p.visitorId, gameId: inv.gameId, arm: p.arm, stage: "first_paid_minute", at: now });
        if (p.paidMinutes === PAID_MINUTES_STAGE_AT) await recordFunnel(tx, { visitorId: p.visitorId, gameId: inv.gameId, arm: p.arm, stage: "paid_minutes", at: now });
      }
      if (!p.ownedAt && p.paidShannons >= p.capShannons) owned = await markOwned(ctx, tx, inv.playerId, inv.gameId, "paid");
      if (p.paidShannons > p.capShannons)
        ctx.log.error({ incident: "paid_past_cap", paymentHash, playerId: inv.playerId, over: (p.paidShannons - p.capShannons).toString() }, "a minute was paid past the player's cap");
    }
    return { changed: true, arrived: source === "node", owned, invoice: inv, duplicate: false };
  });

  const inv = result.invoice;
  if (inv && result.changed && !result.duplicate) {
    // The minute is paid: no other invoice for it may stay payable.
    const others = await ctx.db
      .select()
      .from(s.invoices)
      .where(
        and(
          eq(s.invoices.playerId, inv.playerId),
          eq(s.invoices.gameId, inv.gameId),
          eq(s.invoices.minuteIndex, inv.minuteIndex),
          ne(s.invoices.paymentHash, paymentHash),
          inArray(s.invoices.status, [...s.LIVE_INVOICE_STATUSES]),
        ),
      );
    for (const other of others) await retireQuietly(ctx, other);
  }
  if (inv) {
    if (result.arrived && inv.arrivedAt)
      ctx.sse.publishToPlayer(inv.playerId, { type: "minute-arrived", minute: inv.minuteIndex, paymentHash, at: inv.arrivedAt.getTime() }, inv.gameId);
    if (result.owned) await announceOwned(ctx, inv.playerId, inv.gameId);
    if (result.changed) await checkBudgetNotices(ctx, inv.playerId);
    if (result.changed) ctx.log.info({ paymentHash, minute: inv.minuteIndex, source, total: formatUsd(inv.total) }, "minute paid");
  }
  return result;
}
