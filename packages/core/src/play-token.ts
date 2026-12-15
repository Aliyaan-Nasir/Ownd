/**
 * HTTP contract and timing of play tokens: short-lived Ed25519-signed statements that a player's session
 * of a game may play right now, so a game's own server (multiplayer, streaming) can enforce Ownd's meter.
 * The token format and the dependency-free verifier live in @ownd/play-token; these zod schemas describe
 * the same claims for the API and the web app (`test/play-token.test.ts` keeps the two in step).
 *
 *   POST /api/sessions/:id/play-token   player   a fresh token for this session, or null with a reason
 *   GET  /api/play-token/key            none     the public key (raw hex and JWK)
 *   POST /api/play-token/verify         none     online verification for servers that prefer it (rate limited)
 */
import { z } from "zod";
import { PLAY_TOKEN_MAX_CHARS, PLAY_TOKEN_RE, SLUG_RE } from "./protocol";

/**
 * A token lives this long at most. Time under a valid token counts as play time, so a pause costs the rest
 * of the last token (TTL minus up to one refresh interval: 13 to 20 s) and the lifetime stays short.
 */
export const PLAY_TOKEN_TTL_MS = 20_000;
/** A token may outlive the covered play time by this much, so a minute being confirmed does not cut the player off. */
export const PLAY_TOKEN_GRACE_MS = 5_000;
/** The play page fetches a fresh token this often while the game runs and wants tokens (two misses still fit in a TTL). */
export const PLAY_TOKEN_REFRESH_MS = 7_000;

export const playTokenString = z.string().max(PLAY_TOKEN_MAX_CHARS).regex(PLAY_TOKEN_RE);

const time = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const playTokenStateSchema = z.enum(["free", "paid", "owned"]);
export type PlayTokenStateDto = z.infer<typeof playTokenStateSchema>;

export const playTokenClaimsSchema = z
  .object({
    v: z.literal(1),
    iss: z.string().max(32),
    kid: z.string().regex(/^[0-9a-f]{16}$/),
    net: z.string().regex(/^[a-z0-9-]{1,32}$/),
    game: z.string().regex(SLUG_RE),
    sub: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    sid: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    state: playTokenStateSchema,
    paidUntil: time.nullable(),
    iat: time,
    exp: time,
  })
  .refine((c) => c.exp >= c.iat, { message: "exp is before iat", path: ["exp"] });
export type PlayTokenClaimsDto = z.infer<typeof playTokenClaimsSchema>;

/** Why no token was issued for a session that is still open. */
export const PLAY_TOKEN_REFUSALS = ["not_covered", "silent", "unavailable"] as const;
export const playTokenRefusalSchema = z.enum(PLAY_TOKEN_REFUSALS);
export type PlayTokenRefusal = z.infer<typeof playTokenRefusalSchema>;

export const playTokenResponse = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    token: playTokenString,
    claims: playTokenClaimsSchema,
    /** The server's count of active play in this game; the page raises its meter to it. */
    activeMs: time,
  }),
  z.object({ ok: z.literal(false), reason: playTokenRefusalSchema, activeMs: time }),
]);
export type PlayTokenResponse = z.infer<typeof playTokenResponse>;

export const playTokenKeyResponse = z.object({
  alg: z.literal("Ed25519"),
  kid: z.string().regex(/^[0-9a-f]{16}$/),
  /** Raw 32-byte public key, hex. */
  publicKey: z.string().regex(/^[0-9a-f]{64}$/),
  jwk: z.object({ kty: z.literal("OKP"), crv: z.literal("Ed25519"), x: z.string(), kid: z.string(), alg: z.literal("EdDSA"), use: z.literal("sig") }),
  issuer: z.literal("ownd"),
  net: z.string(),
  ttlMs: z.number().int().positive(),
});
export type PlayTokenKeyResponse = z.infer<typeof playTokenKeyResponse>;

export const verifyPlayTokenRequest = z.object({
  token: z.string().max(PLAY_TOKEN_MAX_CHARS),
  game: z.string().regex(SLUG_RE),
});

export const PLAY_TOKEN_VERIFY_FAILURES = [
  "malformed",
  "unsupported_version",
  "wrong_issuer",
  "unknown_key",
  "bad_signature",
  "wrong_game",
  "wrong_network",
  "not_yet_valid",
  "expired",
  "session_ended",
] as const;

export const verifyPlayTokenResponse = z.discriminatedUnion("valid", [
  z.object({ valid: z.literal(true), claims: playTokenClaimsSchema }),
  z.object({ valid: z.literal(false), reason: z.enum(PLAY_TOKEN_VERIFY_FAILURES) }),
]);
export type VerifyPlayTokenResponse = z.infer<typeof verifyPlayTokenResponse>;
