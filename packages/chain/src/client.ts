/**
 * CKB clients (testnet and mainnet) that never hold a socket open.
 * CCC's default `ClientPublicTestnet` dials a WebSocket in Node, which keeps a CLI or a server process alive
 * after the work is done. These clients speak JSON-RPC over HTTP only, with a per-request timeout, so there is
 * nothing to close.
 */
import { ccc } from "@ckb-ccc/core";

export const TESTNET_RPC_URLS = ["https://testnet.ckb.dev/", "https://testnet.ckbapp.dev/"] as const;
export const DEFAULT_RPC_TIMEOUT_MS = 10_000;

export interface TestnetClientOptions {
  /** JSON-RPC endpoints, tried in order. Defaults to `CKB_RPC_URL` (if set) and then the public testnet nodes. */
  urls?: readonly string[];
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number;
  /** Replaces the HTTP transport (tests replay recorded responses through this). */
  transport?: ccc.JsonRpcTransport;
}

export function testnetClient(opts: TestnetClientOptions = {}): ccc.ClientPublicTestnet {
  const timeout = opts.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  const envUrl = process.env.CKB_RPC_URL;
  const urls = opts.urls ?? (envUrl ? [envUrl, ...TESTNET_RPC_URLS.filter((u) => u !== envUrl)] : TESTNET_RPC_URLS);
  const transport = opts.transport ?? new ccc.JsonRpcTransportFallback(urls.map((u) => new ccc.JsonRpcTransportHttp(u, timeout)));
  return ccc.ClientPublicTestnet.new({ transport });
}

export const MAINNET_RPC_URLS = ["https://mainnet.ckb.dev/", "https://mainnet.ckbapp.dev/"] as const;

/** Mainnet over HTTP only (CKB_MAINNET_RPC_URL first when set), like testnetClient. */
export function mainnetClient(opts: TestnetClientOptions = {}): ccc.ClientPublicMainnet {
  const timeout = opts.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  const envUrl = process.env.CKB_MAINNET_RPC_URL;
  const urls = opts.urls ?? (envUrl ? [envUrl, ...MAINNET_RPC_URLS.filter((u) => u !== envUrl)] : MAINNET_RPC_URLS);
  const transport = opts.transport ?? new ccc.JsonRpcTransportFallback(urls.map((u) => new ccc.JsonRpcTransportHttp(u, timeout)));
  return ccc.ClientPublicMainnet.new({ transport });
}

export function networkClient(network: "testnet" | "mainnet", opts: TestnetClientOptions = {}): ccc.Client {
  return network === "mainnet" ? mainnetClient(opts) : testnetClient(opts);
}
