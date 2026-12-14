"use client";

/**
 * Developer sign-in without a wallet extension: a CKB key for this deployment's network, created and kept in this browser.
 * It signs the same nonce a wallet would (a real secp256k1 signature), so the API treats it like any
 * other developer identity. Clearing the site's data loses the key and with it this developer account.
 */
import { ccc } from "@ckb-ccc/core";
import { randomSecretKey } from "@ownd/wallet/browser";
import { CKB_RPC_URL, NETWORK } from "../env";
import type { DevSigner } from "./auth";

const KEY = "ownd:dev-browser-key";

export function browserKeySigner(rpcUrl = CKB_RPC_URL): DevSigner {
  let secret = localStorage.getItem(KEY);
  if (!secret || !/^0x[0-9a-f]{64}$/.test(secret)) {
    secret = ccc.hexFrom(randomSecretKey());
    localStorage.setItem(KEY, secret);
  }
  const client = NETWORK === "mainnet" ? new ccc.ClientPublicMainnet({ url: rpcUrl }) : new ccc.ClientPublicTestnet({ url: rpcUrl });
  const signer = new ccc.SignerCkbPrivateKey(client, secret);
  return {
    getRecommendedAddress: () => signer.getRecommendedAddress(),
    signMessage: async (message) => {
      const s = await signer.signMessage(message);
      return { signature: s.signature, identity: s.identity, signType: s.signType };
    },
  };
}
