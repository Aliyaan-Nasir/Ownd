/**
 * The page's one wallet. The UI and the play controller depend only on core's `Wallet` interface.
 *
 * The real wallet is `@ownd/wallet`'s FiberWallet: a fiber-js 0.10.1 node (loaded lazily, only when
 * the wallet starts) plus the player's CKB key, both behind a passkey after minute 10.
 *
 * - `walletHub` is filled from `startSessionResponse.hub` (setWalletHub) before the controller calls
 *   `ensureChannel()`; the wallet reads it then. `start()` (keys + node) runs earlier, because the
 *   player signs in with the wallet's key before the session exists.
 * - Funding follows the deployment's rules (lib/env.ts): testnet rules call POST /api/sponsor; mainnet rules (and
 *   their testnet rehearsal) wait, with no deadline, for the player's own deposit to the wallet's address.
 * - With the watchtower on, the node reports channel updates to Ownd's watchtower through the API relay.
 * - After `registerPasskey()` the controller sends `passkeyRecord()` to POST /api/me/passkey.
 * Keep fiber-js out of this module's top-level imports; `@ownd/wallet/browser` already loads it lazily.
 * FakeWallet is used only in mock development builds.
 */
import { EMPTY_WALLET_STATUS, type Wallet, type WalletStatus } from "@ownd/core";
import { createBrowserWallet } from "@ownd/wallet/browser";
import { getApi, readMockConfig } from "../api";
import { CHAIN, CKB_RPC_URL, IS_MOCK, NETWORK, NETWORK_RULES, WATCHTOWER_URL } from "../env";
import { browserStore, KEYS, readJson, writeJson } from "../storage";
import { FakeWallet } from "./fake";

/**
 * The hub to dial: set from the session before ensureChannel() and read by the wallet at call time.
 * The last one is remembered so /wallet (which has no session) can reconnect too.
 */
export const walletHub: { pubkey: string; address: string } = readJson(browserStore(), KEYS.hub, { pubkey: "", address: "" });

export function setWalletHub(hub: { pubkey: string; peerAddress: string }): void {
  walletHub.pubkey = hub.pubkey;
  walletHub.address = hub.peerAddress;
  writeJson(browserStore(), KEYS.hub, walletHub);
}

/** Testnet sponsor: the backend sends CKB to the wallet's own address (testnet rules only). */
export async function requestFunding(_address: string): Promise<void> {
  await getApi().sponsor();
}

/** Stand-in during server rendering, where no wallet can run: it reports a clear error state. */
class UnavailableWallet implements Wallet {
  private readonly st: WalletStatus = { ...EMPTY_WALLET_STATUS, phase: "error", error: "The in-page Fiber wallet is not connected in this build." };
  status() {
    return this.st;
  }
  subscribe() {
    return () => undefined;
  }
  private no(): Promise<never> {
    return Promise.reject(new Error(this.st.error ?? "Wallet unavailable"));
  }
  start() {
    return this.no();
  }
  ensureChannel() {
    return this.no();
  }
  registerPasskey() {
    return this.no();
  }
  unlock() {
    return this.no();
  }
  passkeyRecord() {
    return null;
  }
  restoreWithPasskey() {
    return this.no();
  }
  signMessage() {
    return this.no();
  }
  mintLicence() {
    return this.no();
  }
  cashOut() {
    return this.no();
  }
  withdraw() {
    return this.no();
  }
  async refresh() {}
  knownChannelIds() {
    return this.no();
  }
  async reconnectWatchtower() {}
  async stop() {}
  pay() {
    return this.no();
  }
  async getPayment() {
    return null;
  }
}

export function createWallet(): Wallet {
  if (IS_MOCK) {
    const cfg = readMockConfig();
    return new FakeWallet({
      kv: browserStore(),
      persist: true,
      timings: cfg.walletTimings,
      passkeySupported: cfg.passkeySupported,
      passkeyLocks: cfg.passkeyLocks ?? true,
      network: NETWORK,
      ...(NETWORK_RULES.deposit ? { funding: "deposit" as const, fundingNeed: NETWORK_RULES.channelNeed, channelCkb: Number(NETWORK_RULES.channelFunding / 100_000_000n) } : { requestFunding }),
    });
  }
  if (typeof window === "undefined") return new UnavailableWallet(); // never during server rendering
  return createBrowserWallet({
    hub: walletHub,
    network: NETWORK,
    ...(NETWORK_RULES.deposit ? { funding: "deposit" as const } : { funding: "sponsor" as const, requestFunding }),
    channelFunding: NETWORK_RULES.channelFunding,
    // Each network's wallet keeps its own keys and node storage (the profile names both).
    profileId: CHAIN.id,
    ckbRpcUrl: CKB_RPC_URL,
    ...(WATCHTOWER_URL ? { watchtowerBase: WATCHTOWER_URL } : {}),
  });
}

let shared: Wallet | null = null;

/** One wallet per page: the node must never be started twice in one document. */
export function getWallet(): Wallet {
  if (!shared) {
    shared = createWallet();
    if (IS_MOCK && typeof window !== "undefined") (window as unknown as { __owndWallet?: Wallet }).__owndWallet = shared;
  }
  return shared;
}
