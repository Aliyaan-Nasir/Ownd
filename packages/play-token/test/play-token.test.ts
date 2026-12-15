import { describe, expect, it } from "vitest";
import {
  base64urlDecode,
  base64urlEncode,
  decodePlayTokenUnverified,
  encodeClaims,
  generatePlayTokenSeed,
  hexToBytes,
  playTokenKeyFromSeed,
  signPlayToken,
  utf8,
  verifyPlayToken as verifyNode,
  PLAY_TOKEN_MAX_LENGTH,
  type PlayTokenClaims,
  type PlayTokenResult,
  type VerifyPlayTokenOptions,
} from "../src/index";
import { verifyPlayToken as verifyWeb } from "../src/web";

const key = playTokenKeyFromSeed(generatePlayTokenSeed());
const other = playTokenKeyFromSeed(generatePlayTokenSeed());
const NOW = 1_800_000_000_000;

function claims(over: Partial<PlayTokenClaims> = {}): PlayTokenClaims {
  return {
    v: 1,
    iss: "ownd",
    kid: key.kid,
    net: "testnet",
    game: "dot-board",
    sub: "q2l4Zk1hS0p2bXJ0cGxh",
    sid: "se_abcDEF123-_x",
    state: "paid",
    paidUntil: NOW + 50_000,
    iat: NOW,
    exp: NOW + 30_000,
    ...over,
  };
}

/** Re-signs arbitrary JSON (for malformed-claim cases that still carry a good signature). */
function signRaw(payload: unknown, k = key): string {
  const part = base64urlEncode(utf8(JSON.stringify(payload)));
  return `${part}.${base64urlEncode(k.sign(utf8(part)))}`;
}

const verifiers: Array<[string, (t: unknown, o: VerifyPlayTokenOptions) => PlayTokenResult | Promise<PlayTokenResult>]> = [
  ["node:crypto", verifyNode],
  ["WebCrypto", verifyWeb],
];

describe.each(verifiers)("verifyPlayToken (%s)", (_name, verify) => {
  const opts = (over: Partial<VerifyPlayTokenOptions> = {}): VerifyPlayTokenOptions => ({ publicKey: key.publicKeyHex, game: "dot-board", now: NOW + 1_000, ...over });

  it("accepts a fresh token for this game and returns its claims", async () => {
    const token = signPlayToken(claims(), key);
    expect(await verify(token, opts())).toEqual({ ok: true, claims: claims() });
  });

  it("accepts the key as hex, 0x hex, raw bytes and a JWK", async () => {
    const token = signPlayToken(claims(), key);
    for (const publicKey of [key.publicKeyHex, `0x${key.publicKeyHex}`, hexToBytes(key.publicKeyHex)!, key.jwk]) {
      expect((await verify(token, opts({ publicKey }))).ok).toBe(true);
    }
  });

  it("refuses an expired token, with the clock tolerance", async () => {
    const token = signPlayToken(claims(), key);
    expect((await verify(token, opts({ now: NOW + 31_999 }))).ok).toBe(true);
    expect(await verify(token, opts({ now: NOW + 32_000 }))).toEqual({ ok: false, reason: "expired" });
    expect(await verify(token, opts({ now: NOW + 30_000, clockToleranceMs: 0 }))).toEqual({ ok: false, reason: "expired" });
  });

  it("refuses a token issued in the future", async () => {
    const token = signPlayToken(claims({ iat: NOW + 10_000, exp: NOW + 40_000 }), key);
    expect(await verify(token, opts({ now: NOW }))).toEqual({ ok: false, reason: "not_yet_valid" });
  });

  it("refuses a token for another game", async () => {
    const token = signPlayToken(claims({ game: "other-game" }), key);
    expect(await verify(token, opts())).toEqual({ ok: false, reason: "wrong_game" });
  });

  it("checks the network only when asked to", async () => {
    const token = signPlayToken(claims({ net: "mainnet" }), key);
    expect((await verify(token, opts())).ok).toBe(true);
    expect(await verify(token, opts({ network: "testnet" }))).toEqual({ ok: false, reason: "wrong_network" });
  });

  it("refuses a tampered payload", async () => {
    const token = signPlayToken(claims({ state: "free" }), key);
    const sig = token.split(".")[1];
    const forged = `${encodeClaims(claims({ state: "owned", paidUntil: null, exp: NOW + 3_600_000 }))}.${sig}`;
    expect(await verify(forged, opts())).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("refuses a tampered signature", async () => {
    const token = signPlayToken(claims(), key);
    const [payload, sig] = token.split(".") as [string, string];
    const bytes = base64urlDecode(sig)!;
    bytes[10]! ^= 1;
    expect(await verify(`${payload}.${base64urlEncode(bytes)}`, opts())).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("refuses a token signed by another key", async () => {
    const token = signPlayToken(claims({ kid: other.kid }), other);
    expect(await verify(token, opts())).toEqual({ ok: false, reason: "unknown_key" });
    // Another key that claims our key id still fails on the signature.
    const lying = signRaw(claims(), other);
    expect(await verify(lying, opts())).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("accepts either key during a rotation", async () => {
    const both = { publicKey: [other.publicKeyHex, key.jwk] };
    expect((await verify(signPlayToken(claims(), key), opts(both))).ok).toBe(true);
    expect((await verify(signPlayToken(claims({ kid: other.kid }), other), opts(both))).ok).toBe(true);
  });

  it("refuses other issuers and versions even when signed", async () => {
    expect(await verify(signRaw(claims({ iss: "someone" })), opts())).toEqual({ ok: false, reason: "wrong_issuer" });
    expect(await verify(signRaw({ ...claims(), v: 2 }), opts())).toEqual({ ok: false, reason: "unsupported_version" });
  });

  it("refuses malformed input without throwing", async () => {
    const good = signPlayToken(claims(), key);
    const [payload, sig] = good.split(".") as [string, string];
    const bad: unknown[] = [
      undefined,
      null,
      42,
      {},
      "",
      ".",
      payload,
      `${payload}.`,
      `.${sig}`,
      `${payload}.${sig}.x`,
      `${payload}=.${sig}`,
      `${payload}.${sig}=`,
      `${payload.replace(/./, "+")}.${sig}`,
      `${payload}.${sig.slice(0, -2)}`,
      "a".repeat(PLAY_TOKEN_MAX_LENGTH + 1),
      signRaw("just a string"),
      signRaw([claims()]),
      signRaw({ ...claims(), state: "trial" }),
      signRaw({ ...claims(), game: "Bad Slug" }),
      signRaw({ ...claims(), exp: NOW - 1 }),
      signRaw({ ...claims(), paidUntil: -5 }),
      signRaw({ ...claims(), iat: 1.5 }),
      signRaw({ ...claims(), sub: undefined }),
      `${base64urlEncode(new Uint8Array([0xff, 0xfe]))}.${sig}`,
    ];
    for (const input of bad) expect(await verify(input, opts())).toEqual({ ok: false, reason: "malformed" });
  });

  it("accepts an owned token with no paidUntil and ignores unknown extra fields", async () => {
    expect((await verify(signPlayToken(claims({ state: "owned", paidUntil: null }), key), opts())).ok).toBe(true);
    const extra = signRaw({ ...claims(), future: { anything: true } });
    expect(await verify(extra, opts())).toEqual({ ok: true, claims: claims() });
  });
});

describe("encoding and keys", () => {
  it("round-trips base64url and rejects non-canonical text", () => {
    for (let n = 0; n < 40; n++) {
      const bytes = new Uint8Array(n).map((_, i) => (i * 37 + n) & 0xff);
      const text = base64urlEncode(bytes);
      expect(text).toBe(Buffer.from(bytes).toString("base64url"));
      expect(base64urlDecode(text)).toEqual(bytes);
    }
    expect(base64urlDecode("AB")).toBeNull(); // stray bits in the last character
    expect(base64urlDecode("A")).toBeNull();
    expect(base64urlDecode("AA==")).toBeNull();
    expect(base64urlDecode("A/")).toBeNull();
  });

  it("derives the same key, id and sub key from the same seed", () => {
    const seed = generatePlayTokenSeed();
    const a = playTokenKeyFromSeed(seed);
    const b = playTokenKeyFromSeed(hexToBytes(seed)!);
    expect(a.publicKeyHex).toBe(b.publicKeyHex);
    expect(a.kid).toBe(a.publicKeyHex.slice(0, 16));
    expect(a.subKey).toEqual(b.subKey);
    expect(a.subKey).not.toEqual(key.subKey);
    expect(() => playTokenKeyFromSeed("0x1234")).toThrow(/32 bytes/);
  });

  it("will not sign claims for another key id", () => {
    expect(() => signPlayToken(claims({ kid: other.kid }), key)).toThrow(/kid/);
  });

  it("decodes claims without verifying, for display only", () => {
    expect(decodePlayTokenUnverified(signPlayToken(claims(), key))).toEqual(claims());
    expect(decodePlayTokenUnverified("nope")).toBeNull();
  });
});
