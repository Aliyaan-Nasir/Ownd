/**
 * Fallback payouts: when the hub received a minute itself, it owes the developer share.
 * The reconciler keysends queued amounts from the hub to the developer's node over the hub's channel.
 * A keysend whose outcome is unknown (transport failure) is parked as `unknown` and never resent
 * automatically; a definite `Failed` goes back to the queue.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { NodeUnavailableError } from "../gateways/fiber";

export async function reconcilePayouts(ctx: Ctx): Promise<{ sent: number; settled: number }> {
  let sent = 0;
  let settled = 0;
  const at = () => new Date(ctx.clock.now());

  const inFlight = await ctx.db.select().from(s.payouts).where(eq(s.payouts.status, "sent"));
  for (const p of inFlight) {
    if (!p.keysendHash) continue;
    const r = await ctx.fiber.hubPayment(p.keysendHash).catch(() => undefined);
    if (!r) continue;
    if (r.status === "Success") {
      await ctx.db.update(s.payouts).set({ status: "paid", updatedAt: at() }).where(and(eq(s.payouts.id, p.id), eq(s.payouts.status, "sent")));
      settled++;
    } else if (r.status === "Failed") {
      await ctx.db
        .update(s.payouts)
        .set({ status: "queued", keysendHash: null, lastError: r.error, updatedAt: at() })
        .where(and(eq(s.payouts.id, p.id), eq(s.payouts.status, "sent")));
    }
  }

  const queued = await ctx.db
    .select({ payout: s.payouts, dev: s.developers })
    .from(s.payouts)
    .innerJoin(s.developers, eq(s.developers.id, s.payouts.developerId))
    .where(eq(s.payouts.status, "queued"))
    .orderBy(s.payouts.id)
    .limit(200);
  for (const { payout, dev } of queued) {
    // Pilot accounts without a node keep the amount owed; it shows on the dashboard.
    if (!dev.nodePubkey) continue;
    const hint = await ctx.fiber.hopHintFor(dev.nodePubkey).catch(() => null);
    if (!hint || hint.localBalance < payout.amount) continue;
    const claimed = await ctx.db
      .update(s.payouts)
      .set({ status: "sending", attempts: sql`${s.payouts.attempts} + 1`, updatedAt: at() })
      .where(and(eq(s.payouts.id, payout.id), eq(s.payouts.status, "queued")))
      .returning({ id: s.payouts.id });
    if (claimed.length === 0) continue;
    try {
      const r = await ctx.fiber.keysend({ targetPubkey: dev.nodePubkey, amount: payout.amount });
      const status = r.status === "Success" ? "paid" : r.status === "Failed" ? "queued" : "sent";
      await ctx.db
        .update(s.payouts)
        .set({ status, keysendHash: status === "queued" ? null : r.paymentHash, lastError: r.error, updatedAt: at() })
        .where(eq(s.payouts.id, payout.id));
      if (status === "paid") settled++;
      else if (status === "sent") sent++;
    } catch (err) {
      // A refused request (JSON-RPC error) did nothing; a transport failure might have sent money.
      const status = err instanceof NodeUnavailableError && err.status !== 429 ? "unknown" : "queued";
      await ctx.db
        .update(s.payouts)
        .set({ status, lastError: (err as Error).message.slice(0, 300), updatedAt: at() })
        .where(eq(s.payouts.id, payout.id));
      ctx.log.warn({ payoutId: payout.id, status, err: (err as Error).message }, "fallback payout keysend failed");
    }
  }

  // A crashed `sending` claim is unknown too: never resend it automatically.
  await ctx.db
    .update(s.payouts)
    .set({ status: "unknown", updatedAt: at() })
    .where(and(eq(s.payouts.status, "sending"), sql`${s.payouts.updatedAt} < ${new Date(ctx.clock.now() - 10 * 60_000).toISOString()}::timestamptz`));
  return { sent, settled };
}

/** Developer share still owed by the hub for a game (fallback mode). */
export async function owedFor(ctx: Ctx, gameId: string): Promise<bigint> {
  const [row] = await ctx.db
    .select({ owed: sql<string>`coalesce(sum(${s.payouts.amount}), 0)` })
    .from(s.payouts)
    .where(and(eq(s.payouts.gameId, gameId), inArray(s.payouts.status, ["queued", "sending", "sent", "unknown"])));
  return BigInt(row?.owed ?? "0");
}
