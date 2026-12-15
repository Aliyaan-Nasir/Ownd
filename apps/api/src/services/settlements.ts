/**
 * Forwards to players what Ownd's watchtower settled for them (see gateways/settlements.ts).
 *
 * For every watched channel the hub reports force-closed, the job looks for the watchtower's settlements of its
 * commitment cells and sends each one's amount, in full (for a channel closed for recovery, with the commitment fee made
 * up if the player's side settled last), from the watchtower key to the player's registered address;
 * the watchtower pays the fees. Like the sponsor, a forward's hash is recorded before broadcast and a forward with a hash
 * is never sent again: an unknown outcome is settled from the chain by `confirmForwards`.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { playerShare } from "./recovery";

/**
 * The most the forwarder adds to a recovered channel's share. The commitment transaction's fee (457 shannons on
 * testnet) is paid by whichever side settles last, a race between the hub and the watchtower; Ownd asked for the close,
 * so when the player's side settles last Ownd makes up the difference. Anything larger is never topped up.
 */
export const MAX_CLOSE_FEE_TOPUP = 1_000_000n;

/** A forward still unknown to the chain this long after it was sent has failed and may be sent again. */
export const FORWARD_GIVE_UP_MS = 30 * 60_000;

export async function forwardSettlements(ctx: Ctx): Promise<number> {
  const gw = ctx.settlements;
  if (!gw) return 0;
  const closed = await ctx.fiber.hubForceClosed();
  if (!closed.length) return 0;
  const bindings = await ctx.db
    .select({ channelId: s.watchBindings.channelId, playerId: s.players.id, address: s.players.ckbAddress, nodePubkey: s.players.nodePubkey })
    .from(s.watchBindings)
    .innerJoin(s.players, eq(s.players.id, s.watchBindings.playerId));
  const byChannel = new Map(bindings.map((b) => [b.channelId.toLowerCase(), b]));
  let sent = 0;
  for (const ch of closed) {
    const owner = byChannel.get(ch.channelId.toLowerCase());
    if (!owner) continue; // not a watched in-page wallet (a developer channel, or never registered)
    // Only the wallet whose node the hub's channel was with: a binding alone is not proof of ownership.
    if (owner.nodePubkey.replace(/^0x/, "").toLowerCase() !== ch.peerPubkey) {
      ctx.log.warn({ channelId: ch.channelId, playerId: owner.playerId }, "watch binding does not match the channel's peer; not forwarding");
      continue;
    }
    const settled = await gw.settlementsOf(ch.commitmentTxHash);
    // A channel closed for recovery owes the player the share recorded when they asked (one settlement, no TLCs).
    const [rec] = await ctx.db.select().from(s.channelRecoveries).where(eq(s.channelRecoveries.channelId, ch.channelId.toLowerCase()));
    const owed = rec && settled.length === 1 ? playerShare(rec.amount) : null;
    for (const st of settled) {
      if (st.status !== "committed" || st.amount <= 0n) continue;
      const short = owed === null ? 0n : owed - st.amount;
      const amount = short > 0n && short <= MAX_CLOSE_FEE_TOPUP ? owed! : st.amount;
      sent += await ctx.locks.run(`forward:${st.txHash}`, async () => {
        const [existing] = await ctx.db.select().from(s.settlementForwards).where(eq(s.settlementForwards.settlementTxHash, st.txHash));
        if (existing && existing.status !== "failed") return 0;
        const now = new Date(ctx.clock.now());
        if (existing) {
          await ctx.db.update(s.settlementForwards).set({ status: "sending", forwardTxHash: null, updatedAt: now }).where(eq(s.settlementForwards.settlementTxHash, st.txHash));
        } else {
          await ctx.db.insert(s.settlementForwards).values({
            settlementTxHash: st.txHash,
            channelId: ch.channelId,
            playerId: owner.playerId,
            amount,
            toAddress: owner.address,
            status: "sending",
            createdAt: now,
            updatedAt: now,
          });
        }
        try {
          const hash = await gw.forward(owner.address, amount, async (prepared) => {
            await ctx.db.update(s.settlementForwards).set({ forwardTxHash: prepared }).where(eq(s.settlementForwards.settlementTxHash, st.txHash));
          });
          await ctx.db.update(s.settlementForwards).set({ status: "sent", forwardTxHash: hash, updatedAt: new Date(ctx.clock.now()) }).where(eq(s.settlementForwards.settlementTxHash, st.txHash));
          ctx.log.info({ settlement: st.txHash, forward: hash, amount: amount.toString(), settled: st.amount.toString(), playerId: owner.playerId }, "settlement forwarded to the player");
          return 1;
        } catch (err) {
          const [cur] = await ctx.db.select().from(s.settlementForwards).where(eq(s.settlementForwards.settlementTxHash, st.txHash));
          // Prepared means it may have been broadcast: never send again; the confirmer settles it from the chain.
          const status = cur?.forwardTxHash ? "unknown" : "failed";
          await ctx.db.update(s.settlementForwards).set({ status, updatedAt: new Date(ctx.clock.now()) }).where(eq(s.settlementForwards.settlementTxHash, st.txHash));
          ctx.log.error({ settlement: st.txHash, err: (err as Error).message, status }, "settlement forward failed");
          return 0;
        }
      });
    }
  }
  return sent;
}

/** Settles sent and unknown forwards from the chain: committed, or (long unknown to the chain) failed and retried. */
export async function confirmForwards(ctx: Ctx): Promise<void> {
  const rows = await ctx.db
    .select()
    .from(s.settlementForwards)
    .where(sql`${s.settlementForwards.status} in ('sent', 'unknown')`)
    .limit(100);
  for (const r of rows) {
    if (!r.forwardTxHash) continue;
    const st = await ctx.chain.txStatus(r.forwardTxHash).catch(() => "unknown" as const);
    const at = new Date(ctx.clock.now());
    if (st === "committed") {
      await ctx.db.update(s.settlementForwards).set({ status: "confirmed", updatedAt: at }).where(eq(s.settlementForwards.settlementTxHash, r.settlementTxHash));
    } else if (st === "rejected" || (st === "unknown" && ctx.clock.now() - r.updatedAt.getTime() > FORWARD_GIVE_UP_MS)) {
      await ctx.db
        .update(s.settlementForwards)
        .set({ status: "failed", updatedAt: at })
        .where(and(eq(s.settlementForwards.settlementTxHash, r.settlementTxHash), eq(s.settlementForwards.forwardTxHash, r.forwardTxHash)));
    }
  }
}
