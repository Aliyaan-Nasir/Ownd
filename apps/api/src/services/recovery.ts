/**
 * Lost channels: getting a player's money back from a channel their browser no longer has.
 *
 * A Fiber channel's live state (who holds how much, the signatures for the latest commitment) lives only in the node
 * that opened it. A player who clears their browser and restores the wallet with their passkey gets their keys, address
 * and on-chain CKB back, but not that state, so the restored node cannot use or close the channel, and the hub keeps it
 * open indefinitely. Each channel's own keys come from a random per-channel seed (Fiber's `generate_channel_seed`), so
 * they cannot be re-derived from the wallet's keys either.
 *
 * What still holds the player's side: Ownd's watchtower. The page gave it each channel's settlement key and every
 * update of the latest balances (services/watchtower.ts). So recovery is: the hub force-closes the channel (publishing
 * the latest commitment), the watchtower claims the player's share once the commitment delay has passed, and
 * services/settlements.ts forwards that claim in full to the player's own address.
 *
 * Closing is only ever asked for by the wallet itself (a signature over the exact channel ids, with a fresh nonce), and
 * only for a channel that: the hub holds with this wallet's node; the wallet's own node does not know; the watchtower
 * watches for this wallet (an unwatched channel would leave the share locked: closing it would only make things worse);
 * has no payment in flight; while no session of this player is live on another device or tab.
 */
import { and, eq, gt, isNull } from "drizzle-orm";
import { CHANNEL_RESERVE, recoverMessage, type HubChannelDto, type MyChannelsResponse, type RecoverChannelsRequest, type RecoveryStatus } from "@ownd/core";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { normPubkey } from "../gateways/fiber";
import { ApiError, invalid, unauthorized } from "../lib/errors";
import { consumeNonce } from "./auth";
import type { PlayerRow } from "./plan";

/**
 * When the share is expected back after the close: the commitment delay plus the watchtower's claim and the forward.
 * Measured on testnet: force close 01:01, claim 05:05, forward minutes later (docs/evidence.md); one epoch is about
 * four hours on both networks. Shown to the player as an estimate.
 */
export const RECOVERY_DELAY_MS = 4.5 * 3600_000;

/** A session heard from this recently counts as live (heartbeats arrive every 15 s). */
const LIVE_SESSION_MS = 60_000;

const lower = (h: string) => h.toLowerCase();

/**
 * The player's whole share of a channel they opened: the balance the hub reports for them plus the opener's reserve,
 * which Fiber keeps out of the balance but pays back on close. The commitment's fee falls on whichever side settles
 * last; when that is the player's, the forwarder makes it up (services/settlements.ts), so the player gets exactly this.
 */
export const playerShare = (balance: bigint) => balance + CHANNEL_RESERVE;

async function watchedChannels(ctx: Ctx, playerId: string): Promise<Set<string>> {
  const rows = await ctx.db
    .select({ channelId: s.watchBindings.channelId })
    .from(s.watchBindings)
    .where(and(eq(s.watchBindings.playerId, playerId), isNull(s.watchBindings.removedAt)));
  return new Set(rows.map((r) => lower(r.channelId)));
}

function statusOf(closed: boolean, forwards: Array<{ status: string }>): RecoveryStatus {
  if (!closed) return "closing";
  if (forwards.length && forwards.every((f) => f.status === "confirmed")) return "returned";
  if (forwards.length) return "claimed";
  return "waiting";
}

/** Every channel the hub holds with this wallet's node, and every channel being recovered for it. */
export async function myChannels(ctx: Ctx, player: PlayerRow): Promise<MyChannelsResponse> {
  const node = normPubkey(player.nodePubkey);
  const [open, closed, watched, recoveries] = await Promise.all([
    ctx.fiber.hubChannels(),
    ctx.fiber.hubForceClosed(),
    watchedChannels(ctx, player.id),
    ctx.db.select().from(s.channelRecoveries).where(eq(s.channelRecoveries.playerId, player.id)),
  ]);
  const closedIds = new Set(closed.filter((c) => c.peerPubkey === node).map((c) => lower(c.channelId)));
  const out: HubChannelDto[] = [];
  const seen = new Set<string>();
  const now = ctx.clock.now();
  for (const c of open.filter((ch) => ch.peerPubkey === node)) {
    const id = lower(c.channelId);
    seen.add(id);
    const rec = recoveries.find((r) => lower(r.channelId) === id);
    out.push({
      channelId: id,
      state: c.state,
      playerBalance: playerShare(c.remoteBalance).toString(),
      watched: watched.has(id),
      busy: c.pendingTlcs > 0,
      recovery: rec ? { status: "closing", requestedAt: rec.requestedAt.getTime(), expectedBy: null, returnedAmount: null, returnedTxHash: null } : null,
    });
  }
  for (const rec of recoveries) {
    const id = lower(rec.channelId);
    if (seen.has(id)) continue;
    const isClosed = closedIds.has(id);
    let closedAt = rec.closedAt?.getTime() ?? null;
    if (isClosed && closedAt === null) {
      closedAt = now;
      await ctx.db.update(s.channelRecoveries).set({ closedAt: new Date(now) }).where(eq(s.channelRecoveries.channelId, rec.channelId));
    }
    const forwards = await ctx.db.select().from(s.settlementForwards).where(eq(s.settlementForwards.channelId, rec.channelId));
    const status = statusOf(isClosed || closedAt !== null, forwards);
    const done = forwards.filter((f) => f.status === "confirmed");
    out.push({
      channelId: id,
      state: isClosed ? "Closed" : "ShuttingDown",
      playerBalance: playerShare(rec.amount).toString(),
      watched: watched.has(id),
      busy: false,
      recovery: {
        status,
        requestedAt: rec.requestedAt.getTime(),
        expectedBy: closedAt === null ? null : closedAt + RECOVERY_DELAY_MS,
        returnedAmount: done.length ? done.reduce((a, f) => a + f.amount, 0n).toString() : null,
        returnedTxHash: (done[0]?.forwardTxHash as `0x${string}` | null | undefined) ?? null,
      },
    });
  }
  return { channels: out, recoveryEnabled: ctx.config.channelRecovery };
}

/** Records the moment each recovering channel is first seen closed (the forwarder job calls this every minute). */
export async function trackRecoveries(ctx: Ctx): Promise<void> {
  const pending = await ctx.db.select().from(s.channelRecoveries).where(isNull(s.channelRecoveries.closedAt));
  if (!pending.length) return;
  const closed = new Set((await ctx.fiber.hubForceClosed()).map((c) => lower(c.channelId)));
  for (const rec of pending) {
    if (closed.has(lower(rec.channelId))) {
      await ctx.db.update(s.channelRecoveries).set({ closedAt: new Date(ctx.clock.now()) }).where(eq(s.channelRecoveries.channelId, rec.channelId));
      ctx.log.info({ channelId: rec.channelId, playerId: rec.playerId }, "recovering channel is closed on chain");
    }
  }
}

/** Has the hub force-close the lost channels the wallet signed for. Returns the wallet's channels afterwards. */
export async function recoverChannels(ctx: Ctx, player: PlayerRow, req: RecoverChannelsRequest): Promise<MyChannelsResponse> {
  if (req.signature.signType !== "CkbSecp256k1") throw unauthorized("sign with the wallet's own key");
  const ids = [...new Set(req.channelIds.map(lower))].sort();
  await consumeNonce(ctx, req.nonce, "player");
  if (!(await ctx.chain.verifyMessage(recoverMessage(req.nonce, ids), req.signature))) throw unauthorized("signature does not verify");
  const signer = await ctx.chain.signerLock(req.signature).catch(() => null);
  if (!signer || signer.lockHash !== player.ckbLockHash) throw unauthorized("only the wallet itself can close its channels");

  return ctx.locks.run(`recover:${player.id}`, async () => {
    const live = await ctx.db
      .select({ id: s.sessions.id })
      .from(s.sessions)
      .where(and(eq(s.sessions.playerId, player.id), isNull(s.sessions.endedAt), gt(s.sessions.lastHeartbeatAt, new Date(ctx.clock.now() - LIVE_SESSION_MS))));
    if (live.length)
      throw new ApiError("device_conflict", "Ownd is playing in another tab or on another device, or was a moment ago. Close it there or wait a minute, then try again.");

    const node = normPubkey(player.nodePubkey);
    const known = new Set(req.knownChannelIds.map(lower));
    const watched = await watchedChannels(ctx, player.id);
    const hub = new Map((await ctx.fiber.hubChannels()).filter((c) => c.peerPubkey === node).map((c) => [lower(c.channelId), c]));
    const existing = new Set((await ctx.db.select({ id: s.channelRecoveries.channelId }).from(s.channelRecoveries).where(eq(s.channelRecoveries.playerId, player.id))).map((r) => lower(r.id)));
    const toClose = [];
    for (const id of ids) {
      if (existing.has(id)) continue; // already being recovered: asking again is harmless
      const ch = hub.get(id);
      if (!ch) throw invalid(`the hub has no open channel ${id.slice(0, 10)}... with this wallet`);
      if (known.has(id)) throw invalid("this browser still has that channel: it can use it or cash it out itself");
      if (!ch.ready) throw invalid("that channel is not open; wait for it to settle");
      if (ch.pendingTlcs > 0) throw invalid("a payment is in flight on that channel; try again in a minute");
      if (!watched.has(id)) throw invalid("Ownd's watchtower does not watch that channel, so closing it would not bring the money back");
      toClose.push(ch);
    }
    for (const ch of toClose) {
      const now = new Date(ctx.clock.now());
      await ctx.db.insert(s.channelRecoveries).values({ channelId: lower(ch.channelId), playerId: player.id, amount: ch.remoteBalance, requestedAt: now }).onConflictDoNothing();
      try {
        await ctx.fiber.hubForceClose(ch.channelId);
        ctx.log.info({ channelId: ch.channelId, playerId: player.id, amount: ch.remoteBalance.toString() }, "lost channel force-closed for recovery");
      } catch (err) {
        // Not closed: forget the request so the player can try again.
        await ctx.db.delete(s.channelRecoveries).where(eq(s.channelRecoveries.channelId, lower(ch.channelId)));
        ctx.log.error({ channelId: ch.channelId, err: (err as Error).message }, "force close for recovery failed");
        throw new ApiError("internal", "The hub could not close that channel just now. Try again in a few minutes.");
      }
    }
    return myChannels(ctx, player);
  });
}
