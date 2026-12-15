/**
 * Play tokens for game servers: a fresh token for the player's session, the public key, and online
 * verification. Contract in packages/core/src/play-token.ts; the format in @ownd/play-token.
 */
import type { FastifyInstance } from "fastify";
import { PLAY_TOKEN_TTL_MS, verifyPlayTokenRequest } from "@ownd/core";
import type { Ctx } from "../context";
import { parse } from "../lib/errors";
import { requirePlayer } from "../services/auth";
import { issuePlayToken, unavailable, verifyOnline } from "../services/play-tokens";

/** Online verification is public, so it is limited per client IP. Servers should verify offline with the key. */
export const PLAY_TOKEN_VERIFY_LIMIT = { rateLimit: { max: 120, timeWindow: "1 minute" } };

export async function registerPlayTokenRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.post<{ Params: { id: string } }>("/api/sessions/:id/play-token", async (req) => {
    const player = await requirePlayer(ctx, req);
    return issuePlayToken(ctx, player.id, req.params.id);
  });

  app.get("/api/play-token/key", async (_req, reply) => {
    const key = ctx.playTokens.key;
    if (!key) throw unavailable();
    reply.header("cache-control", "public, max-age=300");
    return { alg: "Ed25519" as const, kid: key.kid, publicKey: key.publicKeyHex, jwk: key.jwk, issuer: "ownd" as const, net: ctx.playTokens.network, ttlMs: PLAY_TOKEN_TTL_MS };
  });

  app.post("/api/play-token/verify", { config: PLAY_TOKEN_VERIFY_LIMIT }, async (req) => {
    const body = parse(verifyPlayTokenRequest, req.body);
    return verifyOnline(ctx, body.token, body.game);
  });
}
