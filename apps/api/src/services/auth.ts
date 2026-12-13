/**
 * Sign-in: a single-use server nonce (5 minute expiry) signed with CCC `signMessage`.
 * Only CkbSecp256k1 signatures are accepted, and the signer's default secp256k1 lock must be exactly
 * the lock of the claimed address. Bearer tokens are random and stored as SHA-256 hashes.
 */
import { and, eq, gt, isNull } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { authMessage, centsToShannons, DEFAULT_DAILY_BUDGET_CENTS, type CccSignature } from "@ownd/core";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { JoyIdSubKeyError, WrongNetworkError } from "../gateways/chain";
import { ApiError, unauthorized } from "../lib/errors";
import { newId, newSecret, sha256Hex } from "../lib/util";
import type { DeveloperRow, PlayerRow } from "./plan";

export const NONCE_TTL_MS = 5 * 60_000;
export const PLAYER_TOKEN_TTL_MS = 90 * 24 * 3600_000;
export const DEVELOPER_TOKEN_TTL_MS = 30 * 24 * 3600_000;

export async function issueNonce(ctx: Ctx, purpose: "player" | "developer"): Promise<{ nonce: string; expiresAt: number }> {
  const now = ctx.clock.now();
  const nonce = newSecret();
  const expiresAt = now + NONCE_TTL_MS;
  await ctx.db.insert(s.authNonces).values({ nonce, purpose, expiresAt: new Date(expiresAt), createdAt: new Date(now) });
  return { nonce, expiresAt };
}

/** Marks the nonce used; fails if it is unknown, expired, for another purpose or already used. */
export async function consumeNonce(ctx: Ctx, nonce: string, purpose: "player" | "developer"): Promise<void> {
  const now = new Date(ctx.clock.now());
  const used = await ctx.db
    .update(s.authNonces)
    .set({ usedAt: now })
    .where(and(eq(s.authNonces.nonce, nonce), eq(s.authNonces.purpose, purpose), isNull(s.authNonces.usedAt), gt(s.authNonces.expiresAt, now)))
    .returning({ nonce: s.authNonces.nonce });
  if (used.length === 0) throw unauthorized("sign-in nonce is unknown, expired or already used");
}

/** Verifies `signature` over the sign-in message and that its key owns `address`. Returns the lock hash. */
async function verifySignIn(ctx: Ctx, nonce: string, purpose: "player" | "developer", address: string, signature: CccSignature): Promise<{ lockHash: string; address: string }> {
  let claimed: { lockHash: string; address: string };
  try {
    claimed = await ctx.chain.parseAddress(address);
  } catch (err) {
    if (err instanceof WrongNetworkError) throw new ApiError("wrong_network", err.message);
    throw new ApiError("invalid_request", "not a valid CKB address");
  }
  await consumeNonce(ctx, nonce, purpose);
  // Players sign with their in-page wallet's secp256k1 key; developers may also use JoyID (a passkey).
  const accepted = purpose === "developer" ? ["CkbSecp256k1", "JoyId"] : ["CkbSecp256k1"];
  if (!accepted.includes(signature.signType)) throw unauthorized(`accepted signatures: ${accepted.join(", ")}`);
  const ok = await ctx.chain.verifyMessage(authMessage(nonce, purpose), signature);
  if (!ok) throw unauthorized("signature does not verify");
  let signer: { lockHash: string };
  try {
    signer = await ctx.chain.signerLock(signature);
  } catch (err) {
    if (err instanceof JoyIdSubKeyError) throw unauthorized("sign in with the passkey of the device that created this JoyID account");
    throw unauthorized("the signature's identity is not a key Ownd can check");
  }
  if (signer.lockHash !== claimed.lockHash) throw unauthorized("the signing key does not own that address");
  return claimed;
}

async function issueToken(ctx: Ctx, table: "player" | "developer", ownerId: string): Promise<string> {
  const token = newSecret();
  const now = ctx.clock.now();
  if (table === "player")
    await ctx.db.insert(s.playerTokens).values({ tokenHash: sha256Hex(token), playerId: ownerId, createdAt: new Date(now), expiresAt: new Date(now + PLAYER_TOKEN_TTL_MS) });
  else
    await ctx.db
      .insert(s.developerTokens)
      .values({ tokenHash: sha256Hex(token), developerId: ownerId, createdAt: new Date(now), expiresAt: new Date(now + DEVELOPER_TOKEN_TTL_MS) });
  return `${table === "player" ? "op" : "od"}_${token}`;
}

export async function registerPlayer(
  ctx: Ctx,
  req: { nonce: string; ckbAddress: string; nodePubkey: string; signature: CccSignature },
): Promise<{ playerId: string; token: string; ckbLockHash: string }> {
  const { lockHash, address } = await verifySignIn(ctx, req.nonce, "player", req.ckbAddress, req.signature);
  const now = new Date(ctx.clock.now());
  const [row] = await ctx.db
    .insert(s.players)
    .values({
      id: newId("pl"),
      ckbAddress: address,
      ckbLockHash: lockHash,
      nodePubkey: req.nodePubkey,
      dailyBudget: centsToShannons(DEFAULT_DAILY_BUDGET_CENTS),
      adultConfirmedAt: now,
      createdAt: now,
    })
    .onConflictDoUpdate({ target: s.players.ckbLockHash, set: { nodePubkey: req.nodePubkey } })
    .returning();
  const token = await issueToken(ctx, "player", row!.id);
  return { playerId: row!.id, token, ckbLockHash: lockHash };
}

export async function signInDeveloper(
  ctx: Ctx,
  req: { nonce: string; address: string; signature: CccSignature },
): Promise<{ developerId: string; token: string; name: string | null }> {
  const { lockHash, address } = await verifySignIn(ctx, req.nonce, "developer", req.address, req.signature);
  const [row] = await ctx.db
    .insert(s.developers)
    .values({ id: newId("dv"), ckbLockHash: lockHash, ckbAddress: address, createdAt: new Date(ctx.clock.now()) })
    .onConflictDoUpdate({ target: s.developers.ckbLockHash, set: { ckbAddress: address } })
    .returning();
  const token = await issueToken(ctx, "developer", row!.id);
  return { developerId: row!.id, token, name: row!.name };
}

export function bearer(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  if (!h || !h.startsWith("Bearer ")) return null;
  return h.slice(7).trim() || null;
}

export async function playerFromToken(ctx: Ctx, token: string | null | undefined): Promise<PlayerRow> {
  if (!token || !token.startsWith("op_")) throw unauthorized();
  const rows = await ctx.db
    .select({ player: s.players })
    .from(s.playerTokens)
    .innerJoin(s.players, eq(s.players.id, s.playerTokens.playerId))
    .where(and(eq(s.playerTokens.tokenHash, sha256Hex(token.slice(3))), gt(s.playerTokens.expiresAt, new Date(ctx.clock.now()))))
    .limit(1);
  if (!rows[0]) throw unauthorized("token is invalid or expired");
  limitAccount(ctx, `p:${rows[0].player.id}`);
  return rows[0].player;
}

/** Per-account limit after authentication (the IP limit runs before it). */
function limitAccount(ctx: Ctx, key: string): void {
  if (ctx.config.rateLimit && !ctx.limiter.hit(key, ctx.config.playerRateLimitMax))
    throw new ApiError("rate_limited", "Too many requests from this account. Slow down and try again shortly.");
}

export function requirePlayer(ctx: Ctx, req: FastifyRequest): Promise<PlayerRow> {
  return playerFromToken(ctx, bearer(req));
}

export async function requireDeveloper(ctx: Ctx, req: FastifyRequest): Promise<DeveloperRow> {
  const token = bearer(req);
  if (!token || !token.startsWith("od_")) throw unauthorized();
  const rows = await ctx.db
    .select({ dev: s.developers })
    .from(s.developerTokens)
    .innerJoin(s.developers, eq(s.developers.id, s.developerTokens.developerId))
    .where(and(eq(s.developerTokens.tokenHash, sha256Hex(token.slice(3))), gt(s.developerTokens.expiresAt, new Date(ctx.clock.now()))))
    .limit(1);
  if (!rows[0]) throw unauthorized("token is invalid or expired");
  limitAccount(ctx, `d:${rows[0].dev.id}`);
  return rows[0].dev;
}
