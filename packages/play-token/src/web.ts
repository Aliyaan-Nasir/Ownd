/**
 * WebCrypto verifier for runtimes without `node:crypto`: Deno, Bun, Cloudflare Workers and other edge
 * runtimes, and Node itself (Ed25519 in `crypto.subtle`). Same checks and results as the Node verifier.
 */
import { checkClaims, keyList, playTokenKeyId, rawPublicKey, splitPlayToken, type PlayTokenResult, type VerifyPlayTokenOptions } from "./format";

export * from "./format";

const ED25519 = { name: "Ed25519" } as const;

/** Copies bytes into a fresh ArrayBuffer, which WebCrypto's typings require. */
function buffer(bytes: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(bytes.length);
  new Uint8Array(out).set(bytes);
  return out;
}

export async function verifyPlayToken(token: unknown, opts: VerifyPlayTokenOptions): Promise<PlayTokenResult> {
  const split = splitPlayToken(token);
  if (typeof split === "string") return { ok: false, reason: split };
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto (crypto.subtle) is not available in this runtime");
  const candidates = keyList(opts.publicKey)
    .map(rawPublicKey)
    .filter((k): k is Uint8Array => k !== null && playTokenKeyId(k) === split.claims.kid);
  if (candidates.length === 0) return { ok: false, reason: "unknown_key" };
  let good = false;
  for (const raw of candidates) {
    try {
      const key = await subtle.importKey("raw", buffer(raw), ED25519, false, ["verify"]);
      if (await subtle.verify(ED25519, key, buffer(split.signature), buffer(split.signed))) {
        good = true;
        break;
      }
    } catch {
      // an unusable key verifies nothing
    }
  }
  if (!good) return { ok: false, reason: "bad_signature" };
  return checkClaims(split.claims, opts);
}
