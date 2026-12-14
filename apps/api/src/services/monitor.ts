/**
 * Channel monitor: developer node reachability and the hub's private channel to each developer.
 * Offline nodes send new minutes to the hub fallback; low outbound liquidity is flagged for refill.
 */
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { ckb } from "@ownd/core";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import type { HubChannelView } from "../gateways/fiber";
import { recordFunnel } from "./funnel";

/** The funnel's channel_ready stage, from the hub's own view: a ready channel from the player's node. */
async function recordChannelReady(ctx: Ctx, channels: HubChannelView[]): Promise<void> {
  const peers = [...new Set(channels.filter((c) => c.ready).map((c) => c.peerPubkey))];
  if (peers.length === 0) return;
  const rows = await ctx.db
    .select({ visitorId: s.progress.visitorId, arm: s.progress.arm, gameId: s.progress.gameId })
    .from(s.progress)
    .innerJoin(s.players, eq(s.players.id, s.progress.playerId))
    .where(
      and(
        inArray(s.players.nodePubkey, peers),
        isNotNull(s.progress.visitorId),
        isNotNull(s.progress.arm),
        sql`not exists (select 1 from ${s.funnelEvents} f where f.visitor_id = ${s.progress.visitorId} and f.game_id = ${s.progress.gameId} and f.stage = 'channel_ready')`,
      ),
    );
  for (const r of rows) await recordFunnel(ctx.db, { visitorId: r.visitorId!, gameId: r.gameId, arm: r.arm!, stage: "channel_ready", at: ctx.clock.now() });
}

/** Below this the hub's channel to a developer should be refilled (about 60 demo minutes). */
export const LOW_LIQUIDITY = ckb(200);

export async function monitorChannels(ctx: Ctx): Promise<{ developers: number; hubReachable: boolean }> {
  let channels: HubChannelView[] | null = null;
  try {
    channels = await ctx.fiber.hubChannels();
  } catch (err) {
    ctx.log.warn({ err: (err as Error).message }, "hub unreachable from the channel monitor");
  }
  if (channels) await recordChannelReady(ctx, channels);
  const devs = await ctx.db
    .select()
    .from(s.developers)
    .where(or(isNotNull(s.developers.nodeRpcUrl), isNotNull(s.developers.nodePubkey)));
  for (const dev of devs) {
    let online = dev.nodeOnline;
    let pubkey = dev.nodePubkey;
    if (dev.nodeRpcUrl) {
      const h = await ctx.fiber.health({ kind: "dev", url: dev.nodeRpcUrl, token: dev.nodeToken });
      online = h.ok;
      pubkey = pubkey ?? h.pubkey;
    }
    let channelId = dev.hubChannelId;
    let low = dev.liquidityLow;
    if (channels && pubkey) {
      const ready = channels.filter((c) => c.peerPubkey === pubkey && c.ready).sort((a, b) => (b.localBalance > a.localBalance ? 1 : -1))[0];
      channelId = ready?.channelId ?? null;
      low = !ready || ready.localBalance < LOW_LIQUIDITY;
      if (low) ctx.log.warn({ developerId: dev.id, channelId, local: ready?.localBalance.toString() ?? null }, "low hub liquidity to developer");
    }
    if (online !== dev.nodeOnline) ctx.log.warn({ developerId: dev.id, online }, "developer node reachability changed");
    await ctx.db
      .update(s.developers)
      .set({ nodeOnline: online, nodeCheckedAt: new Date(ctx.clock.now()), nodePubkey: pubkey, hubChannelId: channelId, liquidityLow: low })
      .where(eq(s.developers.id, dev.id));
  }
  return { developers: devs.length, hubReachable: channels !== null };
}
