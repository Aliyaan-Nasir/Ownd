/**
 * postMessage protocol between the play page (one of the PLAY_ORIGIN origins) and a game frame (<slug>.GAMES_DOMAIN).
 * Both sides check `event.origin` and `proto` before acting; anything else is ignored.
 */
import { z } from "zod";

export const SHIM_PROTOCOL = "ownd/1" as const;

/** Liveness: the shim posts `frame` this often while the game's main loop runs. */
export const FRAME_INTERVAL_MS = 2_000;
/** The shim posts `input` at most this often while the player is active. */
export const INPUT_THROTTLE_MS = 5_000;
/** No `frame` for this long means the game is not responding. */
export const UNRESPONSIVE_AFTER_MS = 10_000;
/** No `ready` within this long means the game failed to load; no billing before ready. */
export const READY_TIMEOUT_MS = 30_000;

/** Longest play token accepted anywhere (the API, this protocol and the verifier). */
export const PLAY_TOKEN_MAX_CHARS = 2048;
/** Two unpadded base64url segments: payload and signature (see @ownd/play-token). */
export const PLAY_TOKEN_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export const parentToGameSchema = z.discriminatedUnion("type", [
  z.object({ proto: z.literal(SHIM_PROTOCOL), type: z.literal("hello"), parentOrigin: z.string() }),
  z.object({ proto: z.literal(SHIM_PROTOCOL), type: z.literal("pause"), reason: z.string().max(64) }),
  z.object({ proto: z.literal(SHIM_PROTOCOL), type: z.literal("resume") }),
  /** The current play token for the game's own server, or null when the session may not play right now. */
  z.object({ proto: z.literal(SHIM_PROTOCOL), type: z.literal("play-token"), token: z.string().max(PLAY_TOKEN_MAX_CHARS).regex(PLAY_TOKEN_RE).nullable() }),
]);
export type ParentToGame = z.infer<typeof parentToGameSchema>;

export const gameToParentSchema = z.discriminatedUnion("type", [
  z.object({ proto: z.literal(SHIM_PROTOCOL), type: z.literal("ready"), shim: z.string().max(32) }),
  z.object({ proto: z.literal(SHIM_PROTOCOL), type: z.literal("input") }),
  z.object({ proto: z.literal(SHIM_PROTOCOL), type: z.literal("frame") }),
  z.object({ proto: z.literal(SHIM_PROTOCOL), type: z.literal("error"), message: z.string().max(500) }),
  z.object({ proto: z.literal(SHIM_PROTOCOL), type: z.literal("level"), n: z.number().int().min(0).max(100_000) }),
  z.object({ proto: z.literal(SHIM_PROTOCOL), type: z.literal("finished") }),
  /** The game asked for play tokens (`ownd.playToken()` or `ownd.onPlayToken()`); only then does the page fetch them. */
  z.object({ proto: z.literal(SHIM_PROTOCOL), type: z.literal("play-token-request") }),
]);
export type GameToParent = z.infer<typeof gameToParentSchema>;

export function parseGameMessage(data: unknown): GameToParent | null {
  const r = gameToParentSchema.safeParse(data);
  return r.success ? r.data : null;
}

export function parseParentMessage(data: unknown): ParentToGame | null {
  const r = parentToGameSchema.safeParse(data);
  return r.success ? r.data : null;
}

/** The game origin for a slug: `<scheme>//<slug>.<gamesDomain>`. Slugs are lowercase DNS labels. */
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export function gameOrigin(slug: string, gamesBaseUrl: string): string {
  if (!SLUG_RE.test(slug)) throw new Error(`invalid slug ${slug}`);
  const u = new URL(gamesBaseUrl);
  return `${u.protocol}//${slug}.${u.host}`;
}
