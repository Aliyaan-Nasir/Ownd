/**
 * Watchtower relay for in-page wallets (POST /api/watchtower/:identity/:signature).
 *
 * The fiber-js node in the page has no watchtower of its own (Fiber issue 1314): if its channel is force-closed
 * while the page is gone, the player's share waits in a commitment cell that only a watchtower holding the
 * channel's settlement key will claim. With `standalone_watchtower_rpc_url` set, the node reports every channel
 * update to a standalone watchtower over JSON-RPC; this relay forwards those calls to Ownd's watchtower node
 * (localhost only), which claims the player's share after the commitment delay. Fiber's watchtower pays what it claims
 * to its own key; services/settlements.ts forwards each claim in full to the player's registered address.
 *
 * The node cannot send headers, so the URL carries the credential: the wallet's CCC signature of
 * WATCHTOWER_MESSAGE with its own CKB key (deterministic, so the URL is stable). The relay accepts only registered
 * players, binds each channel's watch to the first player who registers it, and lets only that player update or
 * remove it.
 */
import { and, eq } from "drizzle-orm";
import { WATCHTOWER_MESSAGE } from "@ownd/core";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { normPubkey } from "../gateways/fiber";

export { WATCHTOWER_MESSAGE };

const CHANNEL_METHODS = new Set(["create_watch_channel", "update_revocation", "update_pending_remote_settlement", "update_local_settlement", "remove_watch_channel"]);
const PREIMAGE_METHODS = new Set(["create_preimage", "remove_preimage"]);
const HEX32 = /^0x[0-9a-f]{64}$/;

interface RpcRequest {
  jsonrpc?: string;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

type RpcReply = { jsonrpc: "2.0"; id: unknown; result?: unknown; error?: { code: number; message: string } };

const rpcError = (id: unknown, code: number, message: string): RpcReply => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/** Open relay WebSockets per player (one API process): a watched wallet pays new minutes only while one is open. */
const liveRelays = new Map<string, number>();

export function relayOpened(playerId: string): void {
  liveRelays.set(playerId, (liveRelays.get(playerId) ?? 0) + 1);
}

export function relayClosed(playerId: string): void {
  const n = (liveRelays.get(playerId) ?? 1) - 1;
  if (n > 0) liveRelays.set(playerId, n);
  else liveRelays.delete(playerId);
}

export function relayLive(playerId: string): boolean {
  return (liveRelays.get(playerId) ?? 0) > 0;
}

/** Verified credentials, so each update is not a signature check (bounded). */
const verified = new Map<string, { playerId: string; nodePubkey: string }>();

/** The player behind a relay URL, or null when the signature or registration does not check out. */
export async function watchtowerPlayer(ctx: Ctx, identity: string, signature: string): Promise<{ playerId: string; nodePubkey: string } | null> {
  if (!/^0x0[23][0-9a-f]{64}$/.test(identity) || !/^0x[0-9a-f]{130}$/.test(signature)) return null;
  const key = `${identity}:${signature}`;
  const hit = verified.get(key);
  if (hit) return hit;
  const sig = { signature, identity, signType: "CkbSecp256k1" };
  if (!(await ctx.chain.verifyMessage(WATCHTOWER_MESSAGE, sig))) return null;
  const { lockHash } = await ctx.chain.signerLock(sig);
  const [player] = await ctx.db.select({ id: s.players.id, nodePubkey: s.players.nodePubkey }).from(s.players).where(eq(s.players.ckbLockHash, lockHash));
  if (!player) return null;
  const value = { playerId: player.id, nodePubkey: normPubkey(player.nodePubkey) };
  if (verified.size > 10_000) verified.clear();
  verified.set(key, value);
  return value;
}

function firstParam(params: unknown): Record<string, unknown> | null {
  const p = Array.isArray(params) ? params[0] : params;
  return p && typeof p === "object" ? (p as Record<string, unknown>) : null;
}

/** Whether the hub has (or is opening) this channel with this player's node. */
async function hubHasChannel(ctx: Ctx, channelId: string, nodePubkey: string): Promise<boolean> {
  const channels = await ctx.fiber.hubChannels();
  return channels.some((c) => c.channelId === channelId && c.peerPubkey === nodePubkey);
}

async function authorize(ctx: Ctx, who: { playerId: string; nodePubkey: string }, method: string, channelId: string): Promise<string | null> {
  const [binding] = await ctx.db.select().from(s.watchBindings).where(eq(s.watchBindings.channelId, channelId));
  if (binding && binding.playerId !== who.playerId) return "this channel is watched for another wallet";
  const now = new Date(ctx.clock.now());
  if (method === "create_watch_channel") {
    if (!binding) await ctx.db.insert(s.watchBindings).values({ channelId, playerId: who.playerId, createdAt: now }).onConflictDoNothing();
    else if (binding.removedAt) await ctx.db.update(s.watchBindings).set({ removedAt: null }).where(eq(s.watchBindings.channelId, channelId));
    // A race lost to another player's insert is caught by re-reading.
    const [after] = await ctx.db.select().from(s.watchBindings).where(eq(s.watchBindings.channelId, channelId));
    return after?.playerId === who.playerId ? null : "this channel is watched for another wallet";
  }
  if (!binding) {
    // A binding lost with the database: the hub's own channel list proves ownership.
    if (!(await hubHasChannel(ctx, channelId, who.nodePubkey))) return "unknown channel";
    await ctx.db.insert(s.watchBindings).values({ channelId, playerId: who.playerId, createdAt: now }).onConflictDoNothing();
  }
  if (method === "remove_watch_channel") {
    await ctx.db
      .update(s.watchBindings)
      .set({ removedAt: now })
      .where(and(eq(s.watchBindings.channelId, channelId), eq(s.watchBindings.playerId, who.playerId)));
  }
  return null;
}

async function forward(ctx: Ctx, req: RpcRequest): Promise<RpcReply> {
  const url = ctx.config.watchtowerRpcUrl!;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: req.id ?? 1, method: req.method, params: req.params ?? [] }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return rpcError(req.id, -32603, `watchtower unavailable (${res.status})`);
  const body = (await res.json()) as RpcReply;
  return { ...body, id: req.id ?? null };
}

async function handleOne(ctx: Ctx, who: { playerId: string; nodePubkey: string }, req: RpcRequest): Promise<RpcReply> {
  const method = typeof req.method === "string" ? req.method : "";
  if (!CHANNEL_METHODS.has(method) && !PREIMAGE_METHODS.has(method)) return rpcError(req.id, -32601, "method not allowed");
  const p = firstParam(req.params);
  if (!p) return rpcError(req.id, -32602, "missing params");
  if (CHANNEL_METHODS.has(method)) {
    const channelId = typeof p.channel_id === "string" ? p.channel_id.toLowerCase() : "";
    if (!HEX32.test(channelId)) return rpcError(req.id, -32602, "invalid channel_id");
    const refused = await authorize(ctx, who, method, channelId);
    if (refused) {
      ctx.log.warn({ method, channelId, playerId: who.playerId, refused }, "watchtower call refused");
      return rpcError(req.id, -32000, refused);
    }
  }
  try {
    const reply = await forward(ctx, req);
    if (reply.error) ctx.log.warn({ method, playerId: who.playerId, error: reply.error.message }, "watchtower refused a call");
    else ctx.log.info({ method, playerId: who.playerId }, "watchtower call relayed");
    return reply;
  } catch (err) {
    ctx.log.error({ err: (err as Error).message, method }, "watchtower forward failed");
    return rpcError(req.id, -32603, "watchtower unavailable");
  }
}

/** Handles a JSON-RPC body (one request or a batch) for an authenticated player. */
export async function relayWatchtower(ctx: Ctx, who: { playerId: string; nodePubkey: string }, body: unknown): Promise<RpcReply | RpcReply[]> {
  if (Array.isArray(body)) {
    if (body.length === 0 || body.length > 20) return rpcError(null, -32600, "invalid batch");
    const out: RpcReply[] = [];
    for (const r of body) out.push(await handleOne(ctx, who, (r ?? {}) as RpcRequest));
    return out;
  }
  if (!body || typeof body !== "object") return rpcError(null, -32700, "parse error");
  return handleOne(ctx, who, body as RpcRequest);
}
