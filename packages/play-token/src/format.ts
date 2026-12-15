/**
 * The Ownd play token: a short-lived statement, signed by the Ownd API with Ed25519, that one player's
 * session of one game is allowed to play right now (free minutes, paid minutes or owned).
 *
 *   token = base64url(payload JSON) "." base64url(64-byte Ed25519 signature over the first segment's ASCII)
 *
 * It is deliberately not a JWT: there is no header and no `alg` to negotiate (so no algorithm confusion),
 * and times are Unix milliseconds like every other time in Ownd.
 * This file has no dependencies and no crypto, so the Node and WebCrypto verifiers share it.
 */

export const PLAY_TOKEN_VERSION = 1;
export const PLAY_TOKEN_ISSUER = "ownd";
/** Longest token any verifier accepts; real tokens are about 400 characters. */
export const PLAY_TOKEN_MAX_LENGTH = 2048;
export const PLAY_TOKEN_STATES = ["free", "paid", "owned"] as const;
export type PlayTokenState = (typeof PLAY_TOKEN_STATES)[number];
/** Default allowance for clock differences between the Ownd API and a game server. */
export const DEFAULT_CLOCK_TOLERANCE_MS = 2_000;

export interface PlayTokenClaims {
  /** Format version, 1. */
  v: 1;
  /** Always "ownd". */
  iss: string;
  /** Id of the signing key (the first 8 bytes of its public key, hex), for key rotation. */
  kid: string;
  /** Network the payments run on, for example "testnet". */
  net: string;
  /** Slug of the game this token is for. A game server must refuse tokens for any other game. */
  game: string;
  /** Pseudonymous player id, stable for one player in one game and different in every other game. */
  sub: string;
  /** Ownd play session id; a new one starts when the player reloads or switches device. */
  sid: string;
  /** Why the player may play: free minutes, paid minutes, or the player owns the game. */
  state: PlayTokenState;
  /** Unix ms by which the covered play time runs out if the player plays without pause; null when owned. */
  paidUntil: number | null;
  /** Issued at, Unix ms. */
  iat: number;
  /** Expires at, Unix ms. Never later than paidUntil plus a few seconds of grace. */
  exp: number;
}

export type PlayTokenFailure =
  | "malformed"
  | "unsupported_version"
  | "wrong_issuer"
  | "unknown_key"
  | "bad_signature"
  | "wrong_game"
  | "wrong_network"
  | "not_yet_valid"
  | "expired";

export type PlayTokenResult = { ok: true; claims: PlayTokenClaims } | { ok: false; reason: PlayTokenFailure };

/** An Ed25519 public key as 32 raw bytes, 64 hex characters (optionally 0x-prefixed) or an OKP JWK. */
export type PlayTokenPublicKey = string | Uint8Array | { kty: string; crv: string; x: string; kid?: string };

export interface VerifyPlayTokenOptions {
  /** Ownd's public key from `GET /api/play-token/key`; pass several during a key rotation. */
  publicKey: PlayTokenPublicKey | readonly PlayTokenPublicKey[];
  /** This server's game slug. */
  game: string;
  /** Current time in Unix ms (defaults to Date.now()). */
  now?: number;
  /** When set, the token's `net` must equal it (for example "testnet"). */
  network?: string;
  /** Allowed clock difference in ms for `iat` and `exp` (default 2000). */
  clockToleranceMs?: number;
}

// ---------------------------------------------------------------- base64url

const B64URL = /^[A-Za-z0-9_-]*$/;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const LOOKUP = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < ALPHABET.length; i++) t[ALPHABET.charCodeAt(i)] = i;
  return t;
})();

/** Unpadded base64url. */
export function base64urlEncode(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]! + ALPHABET[(n >> 6) & 63]! + ALPHABET[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]!;
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]! + ALPHABET[(n >> 6) & 63]!;
  }
  return out;
}

/**
 * Strict unpadded base64url: no padding, no other alphabet, and no stray bits in the last character,
 * so every byte string has exactly one encoding. Returns null for anything else.
 */
export function base64urlDecode(text: string): Uint8Array | null {
  if (!B64URL.test(text) || text.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < text.length; i++) {
    acc = (acc << 6) | LOOKUP[text.charCodeAt(i)]!;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
    }
  }
  if (bits > 0 && (acc & ((1 << bits) - 1)) !== 0) return null;
  return out;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export function utf8(text: string): Uint8Array {
  return encoder.encode(text);
}

// ---------------------------------------------------------------- keys

export function hexToBytes(hex: string): Uint8Array | null {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (!/^(?:[0-9a-fA-F]{2})*$/.test(h)) return null;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

/** The 32 raw bytes of an Ed25519 public key in any accepted form, or null. */
export function rawPublicKey(key: PlayTokenPublicKey): Uint8Array | null {
  let raw: Uint8Array | null;
  if (typeof key === "string") raw = hexToBytes(key.trim());
  else if (key instanceof Uint8Array) raw = key;
  else if (key && typeof key === "object" && key.kty === "OKP" && key.crv === "Ed25519" && typeof key.x === "string") raw = base64urlDecode(key.x);
  else raw = null;
  return raw && raw.length === 32 ? raw : null;
}

/** Key id: the first 8 bytes of the raw public key, hex. */
export function playTokenKeyId(rawPublic: Uint8Array): string {
  return bytesToHex(rawPublic.subarray(0, 8));
}

export function keyList(publicKey: VerifyPlayTokenOptions["publicKey"]): PlayTokenPublicKey[] {
  // A Uint8Array is one key, not a list of numbers.
  return Array.isArray(publicKey) ? [...(publicKey as readonly PlayTokenPublicKey[])] : [publicKey as PlayTokenPublicKey];
}

// ---------------------------------------------------------------- claims

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const SHORT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const KID = /^[0-9a-f]{16}$/;
const NET = /^[a-z0-9-]{1,32}$/;

const isTime = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/**
 * Checks the shape of a decoded payload without trusting anything in it. Extra fields are ignored
 * (newer API versions may add some); `test/claims.test.ts` in @ownd/core keeps this in step with the zod schema.
 */
export function parseClaims(value: unknown): PlayTokenClaims | "unsupported_version" | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const c = value as Record<string, unknown>;
  if (c.v !== PLAY_TOKEN_VERSION) return typeof c.v === "number" ? "unsupported_version" : null;
  if (typeof c.iss !== "string" || c.iss.length > 32) return null;
  if (typeof c.kid !== "string" || !KID.test(c.kid)) return null;
  if (typeof c.net !== "string" || !NET.test(c.net)) return null;
  if (typeof c.game !== "string" || !SLUG.test(c.game)) return null;
  if (typeof c.sub !== "string" || !SHORT_ID.test(c.sub)) return null;
  if (typeof c.sid !== "string" || !SHORT_ID.test(c.sid)) return null;
  if (typeof c.state !== "string" || !(PLAY_TOKEN_STATES as readonly string[]).includes(c.state)) return null;
  if (c.paidUntil !== null && !isTime(c.paidUntil)) return null;
  if (!isTime(c.iat) || !isTime(c.exp) || c.exp < c.iat) return null;
  return {
    v: PLAY_TOKEN_VERSION,
    iss: c.iss,
    kid: c.kid,
    net: c.net,
    game: c.game,
    sub: c.sub,
    sid: c.sid,
    state: c.state as PlayTokenState,
    paidUntil: c.paidUntil as number | null,
    iat: c.iat,
    exp: c.exp,
  };
}

export interface SplitToken {
  /** The exact bytes the signature covers: the ASCII of the first segment as received. */
  signed: Uint8Array;
  signature: Uint8Array;
  claims: PlayTokenClaims;
}

/** Splits and decodes a token. Nothing in the result is verified yet. */
export function splitPlayToken(token: unknown): SplitToken | PlayTokenFailure {
  if (typeof token !== "string" || token.length === 0 || token.length > PLAY_TOKEN_MAX_LENGTH) return "malformed";
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return "malformed";
  const payloadPart = token.slice(0, dot);
  const payload = base64urlDecode(payloadPart);
  const signature = base64urlDecode(token.slice(dot + 1));
  if (!payload || !signature || signature.length !== 64) return "malformed";
  let json: unknown;
  try {
    json = JSON.parse(decoder.decode(payload));
  } catch {
    return "malformed";
  }
  const claims = parseClaims(json);
  if (claims === null) return "malformed";
  if (claims === "unsupported_version") return "unsupported_version";
  if (claims.iss !== PLAY_TOKEN_ISSUER) return "wrong_issuer";
  return { signed: utf8(payloadPart), signature, claims };
}

/** Reads a token's claims WITHOUT checking its signature: for display and logs only, never for access. */
export function decodePlayTokenUnverified(token: string): PlayTokenClaims | null {
  const split = splitPlayToken(token);
  return typeof split === "string" ? null : split.claims;
}

/** The claim checks that follow a good signature. */
export function checkClaims(claims: PlayTokenClaims, opts: VerifyPlayTokenOptions): PlayTokenResult {
  if (claims.game !== opts.game) return { ok: false, reason: "wrong_game" };
  if (opts.network !== undefined && claims.net !== opts.network) return { ok: false, reason: "wrong_network" };
  const now = opts.now ?? Date.now();
  const tolerance = Math.max(0, opts.clockToleranceMs ?? DEFAULT_CLOCK_TOLERANCE_MS);
  if (claims.iat > now + tolerance) return { ok: false, reason: "not_yet_valid" };
  if (now >= claims.exp + tolerance) return { ok: false, reason: "expired" };
  return { ok: true, claims };
}

/** Encodes the signed part of a token. Field order is fixed so tokens are reproducible in tests. */
export function encodeClaims(claims: PlayTokenClaims): string {
  const ordered: PlayTokenClaims = {
    v: claims.v,
    iss: claims.iss,
    kid: claims.kid,
    net: claims.net,
    game: claims.game,
    sub: claims.sub,
    sid: claims.sid,
    state: claims.state,
    paidUntil: claims.paidUntil,
    iat: claims.iat,
    exp: claims.exp,
  };
  return base64urlEncode(utf8(JSON.stringify(ordered)));
}
