/**
 * Content Security Policy for every page: scripts run only with the per-request nonce.
 * - frame-src: on the play page only the games domain wildcard, so it can embed nothing but Ownd games;
 *   every other page frames nothing.
 * - worker-src blob: fiber-js 0.10.1 builds its two workers from Blob URLs.
 * - script-src 'wasm-unsafe-eval': fiber-js instantiates its WASM in the page.
 * - connect-src: this origin (API via rewrite), the hub WSS and the CKB RPC the node and CCC call.
 */

export const DEFAULT_CKB_RPC_ORIGINS = ["https://testnet.ckbapp.dev", "https://testnet.ckb.dev", "wss://testnet.ckb.dev"];
export const DEFAULT_MAINNET_CKB_RPC_ORIGINS = ["https://mainnet.ckbapp.dev", "https://mainnet.ckb.dev", "wss://mainnet.ckb.dev"];
/** Local stack defaults (ops/src/lib/ports.ts): game host on 43002, hub P2P (TCP and WebSocket) on 43010. */
export const DEFAULT_GAMES_BASE_URL = "http://games.localhost:43002";
export const DEFAULT_HUB_WS_ORIGIN = "ws://127.0.0.1:43010";

export interface CspInput {
  nonce: string;
  /** The play page embeds the game frame; no other page frames anything. */
  frameGames: boolean;
  dev: boolean;
  mock: boolean;
  gamesBaseUrl: string | null;
  hubWssOrigin: string | null;
  /** Space or comma separated origins; defaults to the network's public RPCs. */
  ckbRpcOrigins: string | null;
  /** The API's watchtower relay (a ws: or wss: URL); its origin is allowed for the in-page node. */
  watchtowerUrl?: string | null;
  network?: "testnet" | "mainnet";
}

/** `https://games.example.com` becomes `https://*.games.example.com` (port kept). */
export function gamesFrameSource(gamesBaseUrl: string): string {
  const u = new URL(gamesBaseUrl);
  return `${u.protocol}//*.${u.host}`;
}

export function buildCsp(i: CspInput): string {
  const frames: string[] = [];
  if (i.frameGames && i.gamesBaseUrl) frames.push(gamesFrameSource(i.gamesBaseUrl));
  // Mock games are served by the dev server itself from <slug>.games.localhost on any port.
  if (i.frameGames && i.mock) frames.push("http://*.games.localhost:*");

  const connect = ["'self'"];
  if (i.hubWssOrigin) connect.push(i.hubWssOrigin);
  const rpc = i.ckbRpcOrigins ? i.ckbRpcOrigins.split(/[\s,]+/).filter(Boolean) : i.network === "mainnet" ? DEFAULT_MAINNET_CKB_RPC_ORIGINS : DEFAULT_CKB_RPC_ORIGINS;
  connect.push(...rpc);
  if (i.watchtowerUrl) connect.push(new URL(i.watchtowerUrl).origin.replace(/^http/, "ws"));

  const script = ["'self'", `'nonce-${i.nonce}'`, "'strict-dynamic'", "'wasm-unsafe-eval'"];
  if (i.dev) script.push("'unsafe-eval'"); // React dev tooling only; never in production

  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": script,
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'"],
    "connect-src": connect,
    "worker-src": ["'self'", "blob:"],
    "frame-src": frames.length ? frames : ["'none'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'self'"],
  };
  return Object.entries(directives)
    .map(([k, v]) => `${k} ${v.join(" ")}`)
    .join("; ");
}
