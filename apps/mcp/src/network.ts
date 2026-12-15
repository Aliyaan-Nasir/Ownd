/**
 * The network this MCP server reports on. One server per deployment (OWND_NETWORK, default testnet): its API, its
 * chain for licence checks, its licence issuer and its dollar display rate.
 */
import { CHAINS, configureDisplayRate, DEMO_RATE, type ChainProfile, type DisplayRate, type NetworkId } from "@ownd/core";

let chain: ChainProfile = CHAINS.testnet;
let rate: DisplayRate = DEMO_RATE;

export function setMcpNetwork(network: NetworkId, displayRate: DisplayRate = DEMO_RATE): void {
  if (network === "mainnet" && displayRate.kind !== "market") throw new Error("a mainnet MCP server needs OWND_USD_PER_CKB and OWND_USD_RATE_DATE");
  chain = CHAINS[network];
  rate = displayRate;
  configureDisplayRate(rate.shannonsPerCent);
}

export function mcpChain(): ChainProfile {
  return chain;
}

/** One sentence on what the money is, appended to summaries. */
export function moneyNote(): string {
  return chain.id === "mainnet"
    ? `Everything runs on CKB mainnet with real CKB; dollars are shown at 1 CKB = $${rate.usdPerCkb} (${rate.asOf}), and amounts are capped for the pilot.`
    : "Everything runs on CKB testnet with test money only; dollars are shown at a fixed demo rate of 1 CKB = 1 US cent.";
}
