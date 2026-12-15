/**
 * Play tokens: short-lived Ed25519-signed statements that one player's session of one game may play right
 * now, so the game's own server (multiplayer, streaming) can serve only paying, free-minute or owning players.
 *
 * A token is derived only from the API's own records: the session must be open, heard from recently and
 * the player's current one, and the game must be owned or have covered play time left
 * (covered = free + paid + credit minutes, as in the minute engine).
 *
 * Active play time normally comes from the page's heartbeats, which a modified page could under-report to
 * stay in its free minutes forever. A game server cannot tell, so the time a token is valid for counts as
 * play time here (the server clock): at every issue, the time since the previous token of this player and
 * game (up to its expiry) is added to the server's count. A page that pauses therefore forfeits the rest of
 * its last token (PLAY_TOKEN_TTL_MS minus up to one refresh interval, 13 to 20 s), and the page raises its own
 * meter to `activeMs` so both agree. A pause cannot be "released" early: the game server would still accept
 * the token until it expires, so releasing would let a modified page play unbilled.
 * The ledger lives in memory: the API is one process (like its locks and SSE); a restart forgets at most one
 * token lifetime per player.
 */
import { createHmac } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { PLAY_TOKEN_GRACE_MS, PLAY_TOKEN_TTL_MS, type PlayTokenResponse } from "@ownd/core";
import { base64urlEncode, signPlayToken, verifyPlayToken, type PlayTokenClaims, type PlayTokenKey } from "@ownd/play-token";
import type { Config } from "../config";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { ApiError, notFound } from "../lib/errors";
import { loadProgress, sessionEndedError } from "./minutes";
import { coveredMinutes } from "./plan";

/** Ledger entries this long past their token's expiry are dropped (their last few seconds go uncounted). */
export const LEDGER_RETENTION_MS = 60 * 60_000;

interface Issued {
  /** When the last token was issued, and the server's active time then. */
  issuedAt: number;
  baseActive: number;
  /** Latest expiry of any token still outstanding for this player and game. */
  exp: number;
}

export class PlayTokens {
  private readonly ledger = new Map<string, Issued>();
  private prunedAt = 0;

  constructor(
    readonly key: PlayTokenKey | null,
    readonly network: string,
  ) {}

  /** Server-clock play time under the tokens issued so far, from `baseActive` at the last issue. */
  credited(playerId: string, gameId: string, now: number): number | null {
    const prev = this.ledger.get(`${playerId}:${gameId}`);
    if (!prev) return null;
    return prev.baseActive + Math.max(0, Math.min(now, prev.exp) - prev.issuedAt);
  }

  record(playerId: string, gameId: string, now: number, active: number, exp: number | null): void {
    const k = `${playerId}:${gameId}`;
    const outstanding = Math.max(exp ?? 0, this.ledger.get(k)?.exp ?? 0);
    if (outstanding > now) this.ledger.set(k, { issuedAt: now, baseActive: active, exp: outstanding });
    else this.ledger.delete(k);
    if (now - this.prunedAt > 60_000) {
      this.prunedAt = now;
      for (const [key, e] of this.ledger) if (now - e.exp > LEDGER_RETENTION_MS) this.ledger.delete(key);
    }
  }

  forget(playerId: string, gameId: string): void {
    this.ledger.delete(`${playerId}:${gameId}`);
  }

  get size(): number {
    return this.ledger.size;
  }
}

/**
 * The payment network named in tokens. Reads `config.network` once the NETWORK setting exists and is
 * "testnet" until then (the only network Ownd runs on today).
 */
/** The network a token is valid on: the deployment's chain ("testnet" or "mainnet"). */
export function tokenNetwork(config: Pick<Config, "network">): string {
  return config.network.id;
}

/** Per-game pseudonymous player id: game servers cannot link one player across games. */
export function playTokenSub(key: PlayTokenKey, playerId: string, gameId: string): string {
  const mac = createHmac("sha256", key.subKey).update(`${playerId}\n${gameId}`).digest();
  return base64urlEncode(new Uint8Array(mac.subarray(0, 16)));
}

export function unavailable(): ApiError {
  return new ApiError("internal", "Play tokens are not configured on this server.", 503);
}

/** A fresh token for the player's session, or the reason there is none. */
export async function issuePlayToken(ctx: Ctx, playerId: string, sessionId: string): Promise<PlayTokenResponse> {
  const [session] = await ctx.db
    .select()
    .from(s.sessions)
    .where(and(eq(s.sessions.id, sessionId), eq(s.sessions.playerId, playerId)));
  if (!session) throw notFound("session");
  // One player's issues run one at a time, so the ledger and the active time move together.
  return ctx.locks.run(`play-token:${playerId}:${session.gameId}`, async () => {
    const [fresh] = await ctx.db.select().from(s.sessions).where(eq(s.sessions.id, sessionId));
    if (!fresh) throw notFound("session");
    // Ended, replaced or taken over by another device: the same answers as a heartbeat.
    if (fresh.endedAt) throw sessionEndedError(fresh);
    const p = await loadProgress(ctx, playerId, fresh.gameId);
    const [game] = await ctx.db.select({ slug: s.games.slug }).from(s.games).where(eq(s.games.id, fresh.gameId));
    if (!p || !game) throw notFound("game");
    const tokens = ctx.playTokens;
    const now = ctx.clock.now();
    if (!tokens.key) return { ok: false, reason: "unavailable", activeMs: p.activeMs };
    // Silent sessions are closed by a job; until it runs they get nothing either.
    if (now - fresh.lastHeartbeatAt.getTime() > ctx.config.sessionSilenceMs) return { ok: false, reason: "silent", activeMs: p.activeMs };

    const minuteMs = ctx.config.minuteMs;
    let state: PlayTokenClaims["state"];
    let paidUntil: number | null;
    let exp: number;
    let active = p.activeMs;
    if (p.ownedAt) {
      state = "owned";
      paidUntil = null;
      exp = now + PLAY_TOKEN_TTL_MS;
      tokens.forget(playerId, fresh.gameId);
    } else {
      const coveredMs = coveredMinutes(p) * minuteMs;
      const credited = tokens.credited(playerId, fresh.gameId, now);
      // Token time is never billed past what is covered: the grace after it is free.
      if (credited !== null) active = Math.max(active, Math.min(credited, coveredMs));
      if (active > p.activeMs) await raiseActive(ctx, fresh.id, playerId, fresh.gameId, active);
      const remaining = coveredMs - active;
      if (remaining <= 0) {
        tokens.record(playerId, fresh.gameId, now, active, null);
        return { ok: false, reason: "not_covered", activeMs: active };
      }
      state = active < p.planFreeMinutes * minuteMs ? "free" : "paid";
      paidUntil = now + remaining;
      exp = Math.min(now + PLAY_TOKEN_TTL_MS, paidUntil + PLAY_TOKEN_GRACE_MS);
    }

    const claims: PlayTokenClaims = {
      v: 1,
      iss: "ownd",
      kid: tokens.key.kid,
      net: tokens.network,
      game: game.slug,
      sub: playTokenSub(tokens.key, playerId, fresh.gameId),
      sid: fresh.id,
      state,
      paidUntil,
      iat: now,
      exp,
    };
    const token = signPlayToken(claims, tokens.key);
    if (!p.ownedAt) tokens.record(playerId, fresh.gameId, now, active, exp);
    return { ok: true, token, claims, activeMs: active };
  });
}

async function raiseActive(ctx: Ctx, sessionId: string, playerId: string, gameId: string, active: number): Promise<void> {
  const at = new Date(ctx.clock.now());
  await ctx.db
    .update(s.sessions)
    .set({ activeMs: sql`greatest(${s.sessions.activeMs}, ${active})` })
    .where(eq(s.sessions.id, sessionId));
  await ctx.db
    .update(s.progress)
    .set({ activeMs: sql`greatest(${s.progress.activeMs}, ${active})`, updatedAt: at })
    .where(and(eq(s.progress.playerId, playerId), eq(s.progress.gameId, gameId)));
}

export type VerifyAnswer = { valid: true; claims: PlayTokenClaims } | { valid: false; reason: string };

/** Online verification: the offline checks, plus the session must still be open (so ending it revokes the token). */
export async function verifyOnline(ctx: Ctx, token: string, game: string): Promise<VerifyAnswer> {
  const key = ctx.playTokens.key;
  if (!key) throw unavailable();
  const r = verifyPlayToken(token, { publicKey: key.publicKeyHex, game, network: ctx.playTokens.network, now: ctx.clock.now() });
  if (!r.ok) return { valid: false, reason: r.reason };
  const [session] = await ctx.db.select({ endedAt: s.sessions.endedAt }).from(s.sessions).where(eq(s.sessions.id, r.claims.sid));
  if (!session || session.endedAt) return { valid: false, reason: "session_ended" };
  return { valid: true, claims: r.claims };
}
