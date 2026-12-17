/** Runtime settings, all from the environment so the same build runs locally, in tests and on the host. */

export const SERVER_NAME = "ownd";
/** Keep in step with package.json (a test checks). */
export const SERVER_VERSION = "0.1.0";

/** Ownd's hosted API and site for each network, used when OWND_API_URL or OWND_SITE_URL is unset. */
export const DEFAULT_URLS = {
  testnet: { api: "https://api.tryownd.site", site: "https://tryownd.site" },
  mainnet: { api: "https://api.mainnet.tryownd.site", site: "https://mainnet.tryownd.site" },
} as const;
/** ops/src/lib/ports.ts `mcp`. */
export const DEFAULT_HTTP_PORT = 43003;
export const DEFAULT_HTTP_HOST = "127.0.0.1";
export const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];

export interface Config {
  network: "testnet" | "mainnet";
  /** Mainnet only: the CKB price in dollars and its date, for the display rate. */
  usdPerCkb: number | null;
  usdRateDate: string | null;
  apiUrl: string;
  siteUrl: string;
  /** Per-request timeout for the Ownd API. */
  apiTimeoutMs: number;
  /** Whole-verification deadline for `verify_licence`. */
  chainDeadlineMs: number;
  http: { host: string; port: number; allowedHosts: string[] };
}

const trimSlash = (u: string) => u.replace(/\/+$/, "");

function positiveInt(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer, got "${raw}"`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const extraHosts = (env.OWND_MCP_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const network = env.OWND_NETWORK || "testnet";
  if (network !== "testnet" && network !== "mainnet") throw new Error(`OWND_NETWORK must be testnet or mainnet, got "${network}"`);
  const usd = env.OWND_USD_PER_CKB ? Number(env.OWND_USD_PER_CKB) : null;
  if (usd !== null && !(usd > 0)) throw new Error(`OWND_USD_PER_CKB must be a positive number, got "${env.OWND_USD_PER_CKB}"`);
  return {
    network,
    usdPerCkb: usd,
    usdRateDate: env.OWND_USD_RATE_DATE || null,
    apiUrl: trimSlash(env.OWND_API_URL || DEFAULT_URLS[network].api),
    siteUrl: trimSlash(env.OWND_SITE_URL || DEFAULT_URLS[network].site),
    apiTimeoutMs: positiveInt("OWND_API_TIMEOUT_MS", env.OWND_API_TIMEOUT_MS, 10_000),
    chainDeadlineMs: positiveInt("OWND_CHAIN_DEADLINE_MS", env.OWND_CHAIN_DEADLINE_MS, 30_000),
    http: {
      host: env.OWND_MCP_HOST || DEFAULT_HTTP_HOST,
      port: positiveInt("OWND_MCP_PORT", env.OWND_MCP_PORT, DEFAULT_HTTP_PORT),
      allowedHosts: [...new Set([...LOCAL_HOSTNAMES, ...extraHosts])],
    },
  };
}
