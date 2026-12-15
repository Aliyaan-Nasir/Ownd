/**
 * Node verifier and signer, on the built-in `node:crypto` (no dependencies).
 * Game servers call `verifyPlayToken`; the Ownd API and tests sign with `signPlayToken`.
 */
import { createHmac, createPrivateKey, createPublicKey, randomBytes, sign as edSign, verify as edVerify, type KeyObject } from "node:crypto";
import {
  base64urlDecode,
  base64urlEncode,
  bytesToHex,
  checkClaims,
  encodeClaims,
  hexToBytes,
  keyList,
  playTokenKeyId,
  rawPublicKey,
  splitPlayToken,
  utf8,
  type PlayTokenClaims,
  type PlayTokenPublicKey,
  type PlayTokenResult,
  type VerifyPlayTokenOptions,
} from "./format";

/** PKCS#8 DER prefix of an Ed25519 private key; the 32-byte seed follows it. */
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

const keyCache = new Map<string, KeyObject>();

function publicKeyObject(raw: Uint8Array): KeyObject {
  const id = bytesToHex(raw);
  let key = keyCache.get(id);
  if (!key) {
    key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: base64urlEncode(raw) }, format: "jwk" });
    if (keyCache.size >= 32) keyCache.clear();
    keyCache.set(id, key);
  }
  return key;
}

/**
 * Verifies a play token for this game: format, signature, issuer, game, optional network and time.
 * Returns `{ ok: true, claims }` or `{ ok: false, reason }`; it never throws on bad input.
 */
export function verifyPlayToken(token: unknown, opts: VerifyPlayTokenOptions): PlayTokenResult {
  const split = splitPlayToken(token);
  if (typeof split === "string") return { ok: false, reason: split };
  const candidates = keyList(opts.publicKey)
    .map(rawPublicKey)
    .filter((k): k is Uint8Array => k !== null && playTokenKeyId(k) === split.claims.kid);
  if (candidates.length === 0) return { ok: false, reason: "unknown_key" };
  const good = candidates.some((raw) => {
    try {
      return edVerify(null, split.signed, publicKeyObject(raw), split.signature);
    } catch {
      return false;
    }
  });
  if (!good) return { ok: false, reason: "bad_signature" };
  return checkClaims(split.claims, opts);
}

/** A loaded Ed25519 signing key. The seed never leaves this object. */
export interface PlayTokenKey {
  readonly kid: string;
  /** Raw public key, 64 hex characters. */
  readonly publicKeyHex: string;
  readonly jwk: { kty: "OKP"; crv: "Ed25519"; x: string; kid: string; alg: "EdDSA"; use: "sig" };
  /** HMAC key for pseudonymous player ids, derived from the seed (rotating the key changes every `sub`). */
  readonly subKey: Uint8Array;
  sign(data: Uint8Array): Uint8Array;
}

/** Loads a key from its 32-byte seed (raw bytes or hex, optionally 0x-prefixed). */
export function playTokenKeyFromSeed(seed: Uint8Array | string): PlayTokenKey {
  const bytes = typeof seed === "string" ? hexToBytes(seed.trim()) : seed;
  if (!bytes || bytes.length !== 32) throw new Error("a play token key seed is 32 bytes (64 hex characters)");
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(bytes)]), format: "der", type: "pkcs8" });
  const x = createPublicKey(privateKey).export({ format: "jwk" }).x as string;
  const raw = base64urlDecode(x);
  if (!raw || raw.length !== 32) throw new Error("could not derive the Ed25519 public key");
  const kid = playTokenKeyId(raw);
  // Domain-separated, so the sub key is unrelated to anything else made from the seed.
  const subKey = new Uint8Array(createHmac("sha256", bytes).update("ownd/play-token/sub-key/v1").digest());
  return {
    kid,
    publicKeyHex: bytesToHex(raw),
    jwk: { kty: "OKP", crv: "Ed25519", x, kid, alg: "EdDSA", use: "sig" },
    subKey,
    sign: (data) => new Uint8Array(edSign(null, data, privateKey)),
  };
}

/** A fresh random seed, 0x-prefixed hex (the format of keys/play-token.key). */
export function generatePlayTokenSeed(): string {
  return "0x" + randomBytes(32).toString("hex");
}

/** Signs claims into a token. `claims.kid` must be the signing key's id. */
export function signPlayToken(claims: PlayTokenClaims, key: PlayTokenKey): string {
  if (claims.kid !== key.kid) throw new Error("claims.kid does not match the signing key");
  const payload = encodeClaims(claims);
  return `${payload}.${base64urlEncode(key.sign(utf8(payload)))}`;
}

export type { PlayTokenPublicKey };
