/** Public facts about the deployment, for metadata, the sitemap and the files written for AI agents. */
import { formatUsd, gamesResponse, shannonsToCents, type GamePublic } from "@ownd/core";
import "./env";

export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://ownd-rose.vercel.app").replace(/\/$/, "");
export const API_URL = (process.env.OWND_API_ORIGIN ?? "https://api.35-224-0-63.sslip.io").replace(/\/$/, "");
export const MCP_URL = process.env.OWND_MCP_URL ?? "https://mcp.35-224-0-63.sslip.io/mcp";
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
