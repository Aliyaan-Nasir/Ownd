/**
 * Accepts player channels on the hub (HUB_MANUAL_ACCEPT; required on mainnet).
 *
 * Each channel the hub accepts locks 100 CKB of the hub's own as its reserve, so with auto-accept anyone could open
 * channels to drain the hub. With the hub's auto-accept off, requests wait in fnn until this job accepts them, and it
 * accepts only:
 * - a registered player's wallet node;
 * - of the pilot's channel size (the rules' channel funding after the opener's reserve, never more);
 * - while the deployment is admitting new wallets (hub above its floor, under the player-channel cap).
 * Anything else stays pending and is never funded by the hub.
 */
import { inArray } from "drizzle-orm";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { admission } from "./network";

/** The hub's side of a player channel: exactly its reserve (Fiber v0.10.1 channel V2), so it can never be spent. */
export const HUB_RESERVE = 100n * 100_000_000n;
/** Every opener's own reserve, which fnn leaves out of the amount it reports for a request. */
const OPENER_RESERVE = 100n * 100_000_000n;

const accepted = new WeakMap<Ctx, Set<string>>();

export async function acceptPlayerChannels(ctx: Ctx): Promise<number> {
  if (!ctx.config.hubManualAccept) return 0;
  const pending = await ctx.fiber.hubPendingInbound();
  if (!pending.length) return 0;
  const done = accepted.get(ctx) ?? new Set<string>();
  accepted.set(ctx, done);
  const peers = [...new Set(pending.map((p) => p.peerPubkey))];
  const players = await ctx.db.select({ k: s.players.nodePubkey }).from(s.players).where(inArray(s.players.nodePubkey, peers));
  const registered = new Set(players.map((p) => p.k.replace(/^0x/, "").toLowerCase()));
  // fnn reports the opener's amount after the opener's own 100 CKB reserve: a pilot channel is exactly the rules' size.
  const want = ctx.config.rules.channelFunding - OPENER_RESERVE;
  let n = 0;
  for (const p of pending) {
    if (done.has(p.temporaryChannelId)) continue;
    if (!registered.has(p.peerPubkey)) continue;
    if (p.amount !== want) {
      ctx.log.warn({ peer: p.peerPubkey, amount: p.amount.toString(), want: want.toString() }, "channel request of the wrong size; not accepted");
      done.add(p.temporaryChannelId);
      continue;
    }
    if (!(await admission(ctx)).admitting) {
      ctx.log.warn({ peer: p.peerPubkey }, "not admitting new wallets; channel request left waiting");
      return n;
    }
    try {
      const channelId = await ctx.fiber.hubAccept(p.temporaryChannelId, HUB_RESERVE);
      done.add(p.temporaryChannelId);
      // While it opens, fnn lists the accepted channel under its final id with nothing funded yet: never accept it again.
      done.add(channelId);
      n++;
      ctx.log.info({ peer: p.peerPubkey, channelId }, "accepted a player channel");
    } catch (err) {
      ctx.log.error({ peer: p.peerPubkey, err: (err as Error).message }, "accept_channel failed");
    }
  }
  return n;
}
