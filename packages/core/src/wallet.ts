/**
 * The player's in-page wallet: a fiber-js node plus a CKB key, both created on Play and kept in
 * IndexedDB, later wrapped by a passkey. The UI depends only on this interface;
 * apps/web provides the fiber-js implementation and a FakeWallet for tests and UI work.
 */
import type { CccSignature } from "./api";
import type { NetworkId } from "./network";
import type { PaymentRail } from "./rail";

export type WalletPhase =
  | "idle" // nothing created yet
  | "starting" // keys created or loaded, node starting
  | "funding" // waiting for CKB to land: the testnet sponsor's, or on mainnet the player's own deposit
  | "connecting" // dialling the hub over WSS
  | "opening" // channel negotiation and funding confirmation
  | "ready" // channel ready and a dry run passed
  | "locked" // passkey-protected keys present but not unlocked in this tab
  | "other-tab" // another tab holds this wallet ("Node already in use")
  | "closing"
  | "closed"
  | "error";

export interface ChannelView {
  channelId: string;
  state: string;
  /** Spendable after the channel reserve. */
  spendable: bigint;
  /** The channel's balance as Fiber reports it: without the opener's reserve, which also comes back when it closes. */
  localBalance: bigint;
  offeredTlcBalance: bigint;
  capacity: bigint;
}

export interface WalletStatus {
  phase: WalletPhase;
  nodePubkey: string | null;
  ckbAddress: string | null;
  onchainBalance: bigint | null;
  channel: ChannelView | null;
  /** WSS link to the hub; payments wait for 5 s of stable link. */
  linkUp: boolean;
  passkey: "none" | "registered" | "unsupported";
  network: NetworkId;
  /** While funding: the on-chain CKB the wallet needs before it can open its channel. */
  fundingNeed: bigint | null;
  error: string | null;
}

export interface LicenceMint {
  txHash: string;
  sporeId: string;
}

export interface Wallet extends PaymentRail {
  status(): WalletStatus;
  subscribe(listener: (s: WalletStatus) => void): () => void;
  /** Creates or loads keys and starts the node; resolves when the node is running. */
  start(): Promise<void>;
  /** Connects to the hub and opens the one-way channel if none exists. Idempotent. */
  ensureChannel(): Promise<void>;
  /** Wraps the stored keys with a passkey (WebAuthn PRF) without restarting the node. */
  registerPasskey(): Promise<void>;
  /** Unlocks passkey-wrapped keys in a fresh tab. */
  unlock(): Promise<void>;
  /** What the server stores for restore after registerPasskey(): none of it is usable without the passkey. */
  passkeyRecord(): PasskeyRecord | null;
  /** Rebuilds the wallet on a browser with no local keys from the server-held backup (two passkey prompts). */
  restoreWithPasskey(fetchBackup: (credentialId: string) => Promise<{ encryptedBackup: string } | null>): Promise<void>;
  signMessage(message: string): Promise<CccSignature>;
  /** Mints the licence Spore with the player's own key. */
  mintLicence(contentJson: string): Promise<LicenceMint>;
  /** Cooperative close back to the player's own address; resolves with the channel id once the close has started. */
  cashOut(): Promise<string>;
  /** Re-reads the channel and the on-chain balance (a page that shows them without opening a channel). */
  refresh(): Promise<void>;
  /**
   * Every channel this browser's node knows, in any state. A channel the hub holds with this wallet that is not in
   * this list was lost with the browser's data (see "lost channels" in the API contract).
   */
  knownChannelIds(): Promise<string[]>;
  /**
   * Restarts the node so its watchtower link reconnects (the node opens that WebSocket once and never redials).
   * Waits for any payment in flight first. A no-op for a wallet without a watchtower.
   */
  reconnectWatchtower(): Promise<void>;
  /**
   * Sends all of the wallet's plain on-chain CKB (not its licences) to an address on the same network, minus the
   * fee; resolves with the transaction hash. Refuses an address of the other network.
   */
  withdraw(address: string): Promise<string>;
  /** Stops the node (another tab takes over, or the page unloads). */
  stop(): Promise<void>;
}

export const EMPTY_WALLET_STATUS: WalletStatus = {
  phase: "idle",
  nodePubkey: null,
  ckbAddress: null,
  onchainBalance: null,
  channel: null,
  linkUp: false,
  passkey: "none",
  network: "testnet",
  fundingNeed: null,
  error: null,
};

/** Each side of a CKB channel reserves 100 CKB. */
export const CHANNEL_RESERVE = 100n * 100_000_000n;

export interface PasskeyRecord {
  credentialId: string;
  prfSalt: string;
  /** AES-GCM blob of the wallet keys (JSON), sent to POST /api/me/passkey. */
  encryptedBackup: string;
}
