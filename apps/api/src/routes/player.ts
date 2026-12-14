/**
 * Player auth and profile: nonce, sign-in, me, budget, passkey record, lost-channel recovery, testnet sponsor; health.
 */
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { deviceCheckRequest, passkeyRecordRequest, putBudgetRequest, recoverChannelsRequest, registerPlayerRequest } from "@ownd/core";
import type { Ctx } from "../context";
import { ApiError, parse } from "../lib/errors";
import { DEVICE_CHECK_LIMIT, PASSKEY_LIMIT, SPONSOR_LIMIT, STRICT_LIMIT } from "../lib/http";
import { recordDeviceCheck } from "../services/device-checks";
import { issueNonce, registerPlayer, requirePlayer } from "../services/auth";
import { me, passkeyBackup, recordPasskey, setBudget } from "../services/me";
import { networkInfo } from "../services/network";
import { myChannels, recoverChannels } from "../services/recovery";
import { sponsor } from "../services/sponsor";

/** WebAuthn credential ids travel as base64url. */
const credentialParam = z.object({ credentialId: z.string().regex(/^[A-Za-z0-9_-]{8,512}$/, "credential id must be base64url, 8-512 characters") });

export async function registerPlayerRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.post("/api/auth/nonce", { config: STRICT_LIMIT }, async () => issueNonce(ctx, "player"));

  app.post("/api/players", { config: STRICT_LIMIT }, async (req) => {
    const body = parse(registerPlayerRequest, req.body);
    return registerPlayer(ctx, body);
  });

  app.get("/api/me", async (req) => me(ctx, await requirePlayer(ctx, req)));

  app.put("/api/me/budget", async (req) => {
    const player = await requirePlayer(ctx, req);
    const body = parse(putBudgetRequest, req.body);
    return setBudget(ctx, player, BigInt(body.dailyLimit));
  });

  app.post("/api/me/passkey", async (req) => {
    const player = await requirePlayer(ctx, req);
    return recordPasskey(ctx, player, parse(passkeyRecordRequest, req.body));
  });

  // Lost channels (services/recovery.ts): what the hub holds with this wallet, and closing what the wallet lost.
  // Off (CHANNEL_RECOVERY=off): lost channels are still shown, so the player knows their money is there; closing is refused.
  app.get("/api/me/channels", async (req) => {
    const player = await requirePlayer(ctx, req);
    return myChannels(ctx, player);
  });
  app.post("/api/me/channels/recover", { config: STRICT_LIMIT }, async (req) => {
    const player = await requirePlayer(ctx, req);
    if (!ctx.config.channelRecovery) throw new ApiError("invalid_request", "Channel recovery is not available on this network yet.");
    return recoverChannels(ctx, player, parse(recoverChannelsRequest, req.body));
  });

  // Wallet restore on a cleared browser: no auth, because the player has no key yet. The salt
  // and blob are useless without the passkey; the strict per-IP limit slows credential-id guessing.
  app.get<{ Params: { credentialId: string } }>("/api/passkeys/:credentialId", { config: PASSKEY_LIMIT }, async (req) => {
    const { credentialId } = parse(credentialParam, req.params);
    return passkeyBackup(ctx, credentialId);
  });

  app.post("/api/sponsor", { config: SPONSOR_LIMIT }, async (req) => {
    const player = await requirePlayer(ctx, req);
    return sponsor(ctx, player, req.ip);
  });

  // Device check (phone tests): where to dial the hub, and a place for the browser to send its results.
  app.get("/api/hub", async () => {
    const hub = await ctx.fiber.hubInfo().catch(() => {
      throw new ApiError("internal", "The payment hub is not reachable right now.", 503);
    });
    return { pubkey: hub.pubkey, peerAddress: ctx.config.hubPeerAddress };
  });
  app.get("/api/network", async () => networkInfo(ctx));
  app.post("/api/device-checks", { config: DEVICE_CHECK_LIMIT }, async (req) =>
    recordDeviceCheck(ctx, parse(deviceCheckRequest, req.body), String(req.headers["user-agent"] ?? "")),
  );

  app.get("/api/health", async (_req, reply) => {
    let db = true;
    try {
      await ctx.db.execute(sql`select 1`);
    } catch {
      db = false;
    }
    const hub = await Promise.race([
      ctx.fiber.health({ kind: "hub" }),
      new Promise<{ ok: false; pubkey: null; error: string }>((r) => setTimeout(() => r({ ok: false, pubkey: null, error: "timeout" }), 2_000).unref()),
    ]);
    reply.status(db ? 200 : 503);
    return { ok: db && hub.ok, db, hub: { ok: hub.ok, pubkey: hub.pubkey }, builds: ctx.builds !== null, time: ctx.clock.now() };
  });
}
