/** Public facts about the deployment, for metadata, the sitemap and the files written for AI agents. */
import { formatUsd, gamesResponse, shannonsToCents, type GamePublic } from "@ownd/core";
import { NETWORK } from "./env";

/** Ownd's hosted deployments, one per network; the environment overrides them for any other deployment. */
export const HOSTED = {
  testnet: { site: "https://tryownd.site", api: "https://api.tryownd.site", mcp: "https://mcp.tryownd.site/mcp" },
  mainnet: { site: "https://mainnet.tryownd.site", api: "https://api.mainnet.tryownd.site", mcp: "https://mcp.mainnet.tryownd.site/mcp" },
} as const;
export const REPO_URL = "https://github.com/Aliyaan-Nasir/Ownd";
export const VIDEO_URL = "https://youtu.be/VG-hu4xF3U0";
export const X_URL = "https://x.com/TryOwnd";

const hosted = HOSTED[NETWORK];
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || hosted.site).replace(/\/$/, "");
export const API_URL = (process.env.OWND_API_ORIGIN || hosted.api).replace(/\/$/, "");
export const MCP_URL = process.env.OWND_MCP_URL || hosted.mcp;
export const TAGLINE = "Play first. Own it as you play. You never pay more than the price.";

/** The live game list, straight from the API; empty if the API cannot be reached in time. */
export async function liveGames(): Promise<GamePublic[]> {
  try {
    const res = await fetch(`${API_URL}/api/games`, { signal: AbortSignal.timeout(4000), next: { revalidate: 300 } });
    if (!res.ok) return [];
    return gamesResponse.parse(await res.json()).games;
  } catch {
    return [];
  }
}

/** CKB shown in dollars at the deployment's display rate (the same rule as the app). */
export function dollars(shannons: string | bigint): string {
  return formatUsd(BigInt(shannons));
}

export function centsPerMinute(shannons: string | bigint): string {
  return `${shannonsToCents(BigInt(shannons)).toFixed(1)}c`;
}
