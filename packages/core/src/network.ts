/**
 * The two networks Ownd runs on. Each deployment (web build, API process, node set) serves exactly one network;
 * the site's network switch is a link to the other deployment, so wallets, storage and passkeys never mix.
 *
 * Constants come from primary sources:
 * - chain hashes: each network's genesis block hash (`get_block_hash 0x0`), which fnn reports as `chain_hash`;
 * - Fiber scripts: fiber-js 0.10.1's bundled configs, identical to fnn v0.10.1 `config/{testnet,mainnet}/config.yml`;
 * - invoice currencies: fnn v0.10.1 (`Fibb` mainnet, `Fibt` testnet).
 *
 * Rules and limits are separate from the chain, so the mainnet rules can run end to end on testnet
 * (`rules: "mainnet"` with `id: "testnet"`) before any real CKB is involved.
 */
import { SHANNONS_PER_CKB, type Shannons } from "./units";

export type NetworkId = "testnet" | "mainnet";

export interface ChainProfile {
  id: NetworkId;
  /** CKB genesis hash; fnn's node_info `chain_hash`. */
  chainHash: string;
  /** CKB address human-readable prefix. */
  addressPrefix: "ckt" | "ckb";
  /** Fiber invoice currency. */
  invoiceCurrency: "Fibt" | "Fibb";
  /** Public CKB JSON-RPC endpoints, in order of preference (both send CORS headers). */
  ckbRpcUrls: readonly string[];
  /** Explorer page for a transaction hash (append the hash). */
  explorerTxUrl: string;
  /** Explorer page for an address (append the address). */
  explorerAddressUrl: string;
  label: string;
  /** Ownd's licence issuer on this network: every licence's signature recovers to this key. */
  licencePubkey: string;
}

export const CHAINS: Record<NetworkId, ChainProfile> = {
  testnet: {
    id: "testnet",
    chainHash: "0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606",
    addressPrefix: "ckt",
    invoiceCurrency: "Fibt",
    ckbRpcUrls: ["https://testnet.ckbapp.dev/", "https://testnet.ckb.dev/"],
    explorerTxUrl: "https://testnet.explorer.nervos.org/transaction/",
    explorerAddressUrl: "https://testnet.explorer.nervos.org/address/",
    label: "CKB testnet",
    licencePubkey: "0x021942b4c745af91ced0d8f5ba84cfdbea595424e228036585c4526c68140719e7",
  },
  mainnet: {
    id: "mainnet",
    chainHash: "0x92b197aa1fba0f63633922c61c92375c9c074a93e85963554f5499fe1450d0e5",
    addressPrefix: "ckb",
    invoiceCurrency: "Fibb",
    ckbRpcUrls: ["https://mainnet.ckbapp.dev/", "https://mainnet.ckb.dev/"],
    explorerTxUrl: "https://explorer.nervos.org/transaction/",
    explorerAddressUrl: "https://explorer.nervos.org/address/",
    label: "CKB mainnet",
    // A separate key from testnet's: a testnet signature never makes a mainnet licence.
    licencePubkey: "0x03649788af4178bd525873e8496c16902f6b694a095c42788aada687e02a099407",
  },
};

/**
 * What a deployment allows. Testnet rules hand out free test CKB; mainnet rules never move Ownd's money to a
 * player, ask the player to deposit their own CKB behind a passkey, and cap every amount.
 */
export interface NetworkRules {
  rules: NetworkId;
  /** The API's sponsor may send CKB to new wallets. */
  sponsor: boolean;
  /** Players fund their own wallet by sending CKB to its address. */
  deposit: boolean;
  /** The wallet's keys must be passkey-protected, with the server backup stored, before it shows a deposit address. */
  passkeyBeforeDeposit: boolean;
  /** Total of the player's one-way channel (reserve included). */
  channelFunding: Shannons;
  /** On-chain CKB a wallet needs before it opens its channel: the channel plus fees and change. */
  channelNeed: Shannons;
  /** Suggested deposit: the channel plus one licence (434 CKB for the live games, locked in the licence cell the player's key holds) plus fees. */
  suggestedDeposit: Shannons;
  /** Highest price a game may have on this deployment. */
  maxPrice: Shannons;
  /** Most player channels the hub accepts in total (each locks 100 CKB of the hub's own). */
  maxPlayerChannels: number;
  /** The hub keeps at least this much free on-chain CKB; below it the deployment stops admitting new channels. */
  hubFloor: Shannons;
}

const ckb = (n: number): Shannons => BigInt(n) * SHANNONS_PER_CKB;

export const RULES: Record<NetworkId, NetworkRules> = {
  testnet: {
    rules: "testnet",
    sponsor: true,
    deposit: false,
    passkeyBeforeDeposit: false,
    channelFunding: ckb(500),
    channelNeed: ckb(502),
    suggestedDeposit: ckb(1_000),
    maxPrice: ckb(100_000),
    maxPlayerChannels: 10_000,
    hubFloor: ckb(1_000),
  },
  mainnet: {
    rules: "mainnet",
    sponsor: false,
    deposit: true,
    passkeyBeforeDeposit: true,
    // At a market rate a $1 game is about 800 CKB: the channel holds a whole game (900 CKB spendable after the reserve).
    channelFunding: ckb(1_000),
    channelNeed: ckb(1_002),
    suggestedDeposit: ckb(1_500),
    maxPrice: ckb(880), // under the channel's 900 CKB spendable balance (about 1 CKB of it stays unusable), so any game fits one channel
    maxPlayerChannels: 20,
    hubFloor: ckb(300),
  },
};

/** How CKB amounts are shown in dollars on a deployment. */
export interface DisplayRate {
  /** Shannons per US cent. */
  shannonsPerCent: bigint;
  /** "demo": testnet's fixed 1 CKB = 1 cent; "market": a real CKB price set for the deployment. */
  kind: "demo" | "market";
  /** For a market rate: the dollar price of one CKB and the day it was taken (YYYY-MM-DD). */
  usdPerCkb: number;
  asOf: string | null;
}

/** Testnet: 1 CKB is shown as 1 US cent, a fixed and labelled demo rate. */
export const DEMO_RATE: DisplayRate = { shannonsPerCent: SHANNONS_PER_CKB, kind: "demo", usdPerCkb: 0.01, asOf: null };

/** A market rate from a dollar price per CKB (for example 0.00125). */
export function marketRate(usdPerCkb: number, asOf: string): DisplayRate {
  if (!Number.isFinite(usdPerCkb) || usdPerCkb <= 0 || usdPerCkb > 1000) throw new Error(`invalid CKB price ${usdPerCkb}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new Error(`invalid rate date ${asOf}`);
  // shannons per cent = 1e8 / (usdPerCkb * 100)
  const shannonsPerCent = BigInt(Math.round(1e6 / usdPerCkb));
  return { shannonsPerCent, kind: "market", usdPerCkb, asOf };
}

export interface NetworkProfile {
  chain: ChainProfile;
  rules: NetworkRules;
  rate: DisplayRate;
}

/** Parses an address prefix: "ckt1..." -> testnet, "ckb1..." -> mainnet, anything else -> null. */
export function addressNetwork(address: string): NetworkId | null {
  if (/^ckt1[02-9ac-hj-np-z]{20,}$/.test(address)) return "testnet";
  if (/^ckb1[02-9ac-hj-np-z]{20,}$/.test(address)) return "mainnet";
  return null;
}

export function isNetworkId(v: unknown): v is NetworkId {
  return v === "testnet" || v === "mainnet";
}

/** The message an in-page wallet signs with its own CKB key to use Ownd's watchtower relay. */
export const WATCHTOWER_MESSAGE = "Ownd watchtower v1";
