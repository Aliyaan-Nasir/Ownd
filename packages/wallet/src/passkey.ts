/**
 * WebAuthn passkey with the PRF extension, used only to derive a wrapping key for the wallet keys.
 * Nothing about the passkey can move money by itself: without the encrypted blob it unlocks nothing,
 * and without the passkey the blob is useless.
 */
import { b64u, unb64u } from "./keystore";

export interface PasskeyRegistration {
  credentialId: string;
  prfSalt: Uint8Array;
  prfOutput: ArrayBuffer;
}

type PrfResults = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };

/** Chrome reports PRF as `extension:prf` in getClientCapabilities. */
export async function prfSupport(): Promise<"supported" | "unsupported" | "unknown"> {
  if (typeof PublicKeyCredential === "undefined" || !navigator.credentials) return "unsupported";
  const pkc = PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> };
  if (!pkc.getClientCapabilities) return "unknown";
  try {
    const caps = await pkc.getClientCapabilities();
    if (caps["extension:prf"] === true || caps.prf === true) return "supported";
    if (caps["extension:prf"] === false) return "unsupported";
  } catch {
    // fall through
  }
  return "unknown";
}

function rpId(): string {
  return location.hostname;
}

async function evaluatePrf(credentialId: string, prfSalt: Uint8Array): Promise<ArrayBuffer> {
  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rpId: rpId(),
      allowCredentials: [{ type: "public-key", id: unb64u(credentialId) as BufferSource }],
      userVerification: "required",
      timeout: 120_000,
      extensions: { prf: { eval: { first: prfSalt as BufferSource } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!assertion) throw new Error("Passkey request was cancelled");
  const out = (assertion.getClientExtensionResults() as PrfResults).prf?.results?.first;
  if (!out) throw new Error("This passkey does not support the PRF extension");
  return out;
}

/** Creates a passkey and returns its PRF output for a fresh random salt. */
export async function registerPasskey(): Promise<PasskeyRegistration> {
  const prfSalt = crypto.getRandomValues(new Uint8Array(32));
  const cred = (await navigator.credentials.create({
    publicKey: {
      rp: { name: "Ownd", id: rpId() },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "Ownd wallet", displayName: "Ownd wallet" },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      timeout: 120_000,
      extensions: { prf: { eval: { first: prfSalt as BufferSource } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("Passkey creation was cancelled");
  const credentialId = b64u(new Uint8Array(cred.rawId));
  const ext = cred.getClientExtensionResults() as PrfResults;
  if (ext.prf?.enabled === false) throw new Error("This passkey does not support the PRF extension");
  // Some authenticators return the PRF output at creation; others only on an assertion.
  const prfOutput = ext.prf?.results?.first ?? (await evaluatePrf(credentialId, prfSalt));
  return { credentialId, prfSalt, prfOutput };
}

export async function passkeyPrf(credentialId: string, prfSaltB64u: string): Promise<ArrayBuffer> {
  return evaluatePrf(credentialId, unb64u(prfSaltB64u));
}

/** Asks the browser for any Ownd passkey on this device or synced account; returns its credential id. */
export async function discoverCredential(): Promise<string> {
  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rpId: rpId(),
      userVerification: "required",
      timeout: 120_000,
    },
  })) as PublicKeyCredential | null;
  if (!assertion) throw new Error("Passkey request was cancelled");
  return b64u(new Uint8Array(assertion.rawId));
}
