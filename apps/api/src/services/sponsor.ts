/**
 * Testnet sponsor: one treasury grant per player, a per-IP daily limit (IP hashed with
 * the day, so grants are linkable within one UTC day only) and a daily ceiling across all players.
 * The transaction hash is recorded before broadcast; a grant with a hash is never deleted or resent,
 * only settled by the sponsor confirmer from the chain.
 */
import { and, count, eq, ne, sql } from "drizzle-orm";
import { ckb, toDecimal } from "@ownd/core";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { ApiError } from "../lib/errors";
import { sha256Hex, utcDay } from "../lib/util";
import type { PlayerRow } from "./plan";

/** A grant whose transaction is still unknown to the chain this long after it was made has failed. */
export const SPONSOR_GIVE_UP_MS = 30 * 60_000;

export async function sponsor(ctx: Ctx, player: PlayerRow, ip: string): Promise<{ status: "sent" | "already" | "confirmed"; txHash: string; amount: string }> {
  // Mainnet rules (and their testnet rehearsal) never send Ownd's CKB to a player.
  if (!ctx.config.rules.sponsor) throw new ApiError("sponsor_unavailable", "Ownd does not send CKB on this network: add your own CKB to your wallet's address.");
  return ctx.locks.run("sponsor", async () => {
    const [existing] = await ctx.db.select().from(s.sponsorGrants).where(eq(s.sponsorGrants.playerId, player.id));
    if (existing?.txHash && existing.status !== "failed")
      return { status: existing.status === "confirmed" ? "confirmed" : "already", txHash: existing.txHash, amount: toDecimal(existing.amount) };

    const now = ctx.clock.now();
    const day = utcDay(now);
    const ipHash = sha256Hex(`${day}:${ip}`);
    const amount = ckb(ctx.config.sponsorAmountCkb);
    const counted = and(eq(s.sponsorGrants.day, day), ne(s.sponsorGrants.status, "failed"));
    const [perIp] = await ctx.db
      .select({ n: count() })
      .from(s.sponsorGrants)
      .where(and(counted, eq(s.sponsorGrants.ipHash, ipHash)));
    if (Number(perIp?.n ?? 0) >= ctx.config.sponsorPerIpDaily) throw new ApiError("rate_limited", "Testnet funding is limited per network each day. Try again tomorrow.");
    const [today] = await ctx.db
      .select({ total: sql<string>`coalesce(sum(${s.sponsorGrants.amount}), 0)` })
      .from(s.sponsorGrants)
      .where(counted);
    if (BigInt(today?.total ?? "0") + amount > ckb(ctx.config.sponsorDailyCeilingCkb))
      throw new ApiError("sponsor_unavailable", "Today's testnet funding has run out. Try again tomorrow.");

    // One row per player: a failed (rejected or vanished) or never-broadcast grant is reused for the retry.
    if (existing?.txHash) ctx.log.warn({ txHash: existing.txHash }, "retrying a sponsor grant whose transaction failed");
    const fresh = { ipHash, day, amount, status: "sending", txHash: null, createdAt: new Date(now) };
    const [row] = existing
      ? await ctx.db.update(s.sponsorGrants).set(fresh).where(eq(s.sponsorGrants.id, existing.id)).returning()
      : await ctx.db
          .insert(s.sponsorGrants)
          .values({ playerId: player.id, ...fresh })
          .returning();
    let txHash: string;
    try {
      txHash = await ctx.chain.sendCkb(player.ckbAddress, amount, async (hash) => {
        await ctx.db.update(s.sponsorGrants).set({ txHash: hash }).where(eq(s.sponsorGrants.id, row!.id));
      });
    } catch (err) {
      const [cur] = await ctx.db.select().from(s.sponsorGrants).where(eq(s.sponsorGrants.id, row!.id));
      ctx.log.error({ err: (err as Error).message, txHash: cur?.txHash ?? null }, "sponsor transfer failed");
      if (cur?.txHash) {
        // It may have been broadcast: never send again; the confirmer settles it from the chain.
        await ctx.db.update(s.sponsorGrants).set({ status: "unknown" }).where(eq(s.sponsorGrants.id, row!.id));
        throw new ApiError("sponsor_unavailable", "Your testnet funding is on its way but not confirmed yet. Check again in a minute.");
      }
      await ctx.db.delete(s.sponsorGrants).where(and(eq(s.sponsorGrants.id, row!.id), sql`${s.sponsorGrants.txHash} is null`));
      throw new ApiError("sponsor_unavailable", "Testnet funding is unavailable right now. Try again in a minute.");
    }
    await ctx.db.update(s.sponsorGrants).set({ status: "sent", txHash }).where(eq(s.sponsorGrants.id, row!.id));
    ctx.log.info({ txHash, amount: amount.toString() }, "sponsor sent");
    return { status: "sent", txHash, amount: toDecimal(amount) };
  });
}

export async function confirmSponsorGrants(ctx: Ctx): Promise<number> {
  const rows = await ctx.db
    .select()
    .from(s.sponsorGrants)
    .where(sql`${s.sponsorGrants.status} in ('sent', 'unknown')`)
    .limit(100);
  const now = ctx.clock.now();
  for (const g of rows) {
    if (!g.txHash) continue;
    const st = await ctx.chain.txStatus(g.txHash).catch(() => null);
    let next: string | null = null;
    if (st === "committed") next = "confirmed";
    else if (st === "pending" || st === "proposed") next = "sent";
    else if (st === "rejected") next = "failed";
    else if (st === "unknown" && now - g.createdAt.getTime() > SPONSOR_GIVE_UP_MS) next = "failed";
    if (next && next !== g.status) {
      await ctx.db.update(s.sponsorGrants).set({ status: next }).where(eq(s.sponsorGrants.id, g.id));
      if (next === "failed") ctx.log.warn({ txHash: g.txHash }, "sponsor transaction failed; the player may ask again");
    }
  }
  return rows.length;
}
