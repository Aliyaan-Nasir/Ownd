"use client";

import { authMessage } from "@ownd/core";
import { getApi } from "../api";
import { saveDevSession, type DevProfile } from "./session";

/** The part of a CCC signer the sign-in needs. */
export interface DevSigner {
  getRecommendedAddress(): Promise<string>;
  signMessage(message: string): Promise<{ signature: string; identity: string; signType: unknown }>;
}

/** Signs a fresh server nonce with the developer's CKB wallet and stores the developer token. */
export async function signInDeveloper(signer: DevSigner): Promise<DevProfile> {
  const api = getApi();
  const { nonce } = await api.nonce("developer");
  const address = await signer.getRecommendedAddress();
  const sig = await signer.signMessage(authMessage(nonce, "developer"));
  // The API derives the developer's address from secp256k1 and JoyID signatures.
  if (!["CkbSecp256k1", "JoyId"].includes(String(sig.signType))) throw new Error("Sign in with JoyID or a CKB wallet that uses a secp256k1 key.");
  const r = await api.devAuth({ nonce, address, signature: { signature: sig.signature, identity: sig.identity, signType: String(sig.signType) } });
  const profile: DevProfile = { developerId: r.developerId, name: r.name, address };
  saveDevSession(r.token, profile);
  return profile;
}

/** Mock mode only: a stand-in signer for the demo developer, so tests never need a wallet popup. */
export function demoSigner(address: string): DevSigner {
  return {
    getRecommendedAddress: async () => address,
    signMessage: async () => ({ signature: "0x" + "d3".repeat(65), identity: "0x02" + "5a".repeat(32), signType: "CkbSecp256k1" }),
  };
}
