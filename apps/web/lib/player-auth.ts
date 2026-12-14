import { authMessage, type Wallet, type WalletStatus } from "@ownd/core";
import type { OwndApi } from "./api/types";
import { KEYS, type KeyValue } from "./storage";

/**
 * Resolves with the wallet's identity once its keys are loaded. Waits through "locked" (the player
 * unlocks with a passkey); rejects at once if the wallet failed or runs in another tab.
 */
export function waitForIdentity(wallet: Wallet): Promise<{ nodePubkey: string; ckbAddress: string }> {
  const check = (s: WalletStatus): { nodePubkey: string; ckbAddress: string } | Error | null => {
    if (s.nodePubkey && s.ckbAddress) return { nodePubkey: s.nodePubkey, ckbAddress: s.ckbAddress };
    if (s.phase === "error") return new Error(s.error ?? "The wallet could not start.");
    if (s.phase === "other-tab") return new Error("Your wallet is open in another tab.");
    return null;
  };
  return new Promise((resolve, reject) => {
    const settle = (r: ReturnType<typeof check>, unsub?: () => void): boolean => {
      if (!r) return false;
      unsub?.();
      if (r instanceof Error) reject(r);
      else resolve(r);
      return true;
    };
    if (settle(check(wallet.status()))) return;
    const unsub = wallet.subscribe((s) => {
      settle(check(s), unsub);
    });
  });
}

/** Registers this browser's wallet as a player (a server nonce signed by its CKB key) unless a token exists. */
export async function signInPlayer(api: OwndApi, wallet: Wallet, kv: KeyValue): Promise<void> {
  if (kv.get(KEYS.playerToken)) return;
  const id = await waitForIdentity(wallet);
  const { nonce } = await api.nonce("player");
  const signature = await wallet.signMessage(authMessage(nonce, "player"));
  const r = await api.registerPlayer({ nonce, ckbAddress: id.ckbAddress, nodePubkey: id.nodePubkey.replace(/^0x/i, "").toLowerCase(), signature, adultConfirmed: true });
  kv.set(KEYS.playerToken, r.token);
}
