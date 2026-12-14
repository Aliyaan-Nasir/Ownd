/**
 * Build-time switches. Mock mode (in-memory API, FakeWallet, stand-in games) is only possible in
 * development builds with NEXT_PUBLIC_OWND_MOCK=1; a production build can never turn it on, and the
 * mock code is dead-code eliminated from it.
 *
 * One build serves one network (NEXT_PUBLIC_OWND_NETWORK, default testnet). The site's network switch links to the
 * other network's deployment (NEXT_PUBLIC_OTHER_NETWORK_URL), so wallets, storage and passkeys never mix.
 * NEXT_PUBLIC_OWND_RULES=mainnet with a testnet network rehearses mainnet's rules with test CKB.
 */
import { CHAINS, configureDisplayRate, DEMO_RATE, isNetworkId, marketRate, RULES, type DisplayRate, type NetworkId } from "@ownd/core";

export const IS_MOCK = process.env.NODE_ENV !== "production" && process.env.NEXT_PUBLIC_OWND_MOCK === "1";

const networkEnv = process.env.NEXT_PUBLIC_OWND_NETWORK;
const rulesEnv = process.env.NEXT_PUBLIC_OWND_RULES;
// A value that is set but not a network fails the build: a mainnet site must never quietly build as testnet.
if (networkEnv !== undefined && networkEnv !== "" && !isNetworkId(networkEnv)) throw new Error(`NEXT_PUBLIC_OWND_NETWORK must be testnet or mainnet`);
if (rulesEnv !== undefined && rulesEnv !== "" && !isNetworkId(rulesEnv)) throw new Error(`NEXT_PUBLIC_OWND_RULES must be testnet or mainnet`);
export const NETWORK: NetworkId = isNetworkId(networkEnv) ? networkEnv : "testnet";
export const IS_MAINNET = NETWORK === "mainnet";
export const CHAIN = CHAINS[NETWORK];
export const NETWORK_RULES = RULES[isNetworkId(rulesEnv) ? rulesEnv : NETWORK];

const usd = process.env.NEXT_PUBLIC_USD_PER_CKB;
/** Dollars shown on this deployment: testnet's labelled 1 CKB = 1 cent, or the market CKB price set for mainnet. */
export const DISPLAY_RATE: DisplayRate = usd ? marketRate(Number(usd), process.env.NEXT_PUBLIC_USD_RATE_DATE ?? "") : DEMO_RATE;
if (IS_MAINNET && DISPLAY_RATE.kind !== "market") throw new Error("a mainnet build needs NEXT_PUBLIC_USD_PER_CKB and NEXT_PUBLIC_USD_RATE_DATE");
configureDisplayRate(DISPLAY_RATE.shannonsPerCent);

function trimSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

/** The other network's deployment, for the network switch; null hides the switch. */
export const OTHER_NETWORK_URL = trimSlash(process.env.NEXT_PUBLIC_OTHER_NETWORK_URL ?? "") || null;

/**
 * The API's watchtower relay, as a WebSocket URL (the in-page node's watchtower client speaks JSON-RPC over a
 * WebSocket, which the site's /api rewrite cannot carry), e.g. wss://api.example/api/watchtower. Null: no watchtower.
 */
export const WATCHTOWER_URL = trimSlash(process.env.NEXT_PUBLIC_OWND_WATCHTOWER_URL ?? "") || null;

/** CKB RPC the in-page node and CCC call. */
export const CKB_RPC_URL = process.env.NEXT_PUBLIC_CKB_RPC_URL || CHAIN.ckbRpcUrls[0]!;

/** CKB explorer, for licence, cash-out and withdrawal transactions. */
export const EXPLORER_TX_URL = CHAIN.explorerTxUrl;

export function explorerTxUrl(txHash: string): string {
  return `${EXPLORER_TX_URL}${txHash}`;
}

export function explorerAddressUrl(address: string): string {
  return `${CHAIN.explorerAddressUrl}${address}`;
}

/** "1 CKB shown as 1 cent" on testnet; "1 CKB = $0.00125 (2026-12-15)" on mainnet. */
export function rateNote(): string {
  if (DISPLAY_RATE.kind === "demo") return "1 CKB shown as 1 cent";
  return `1 CKB = $${DISPLAY_RATE.usdPerCkb} (${DISPLAY_RATE.asOf})`;
}
