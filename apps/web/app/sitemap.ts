import type { MetadataRoute } from "next";
import { API_URL, liveGames, SITE_URL } from "../lib/site";

/** Whether a game's dashboard is public (only pilot games' are); false when the API cannot say in time. */
async function hasPublicDashboard(slug: string): Promise<boolean> {
  try {
    const res = await fetch(`${API_URL}/api/games/${encodeURIComponent(slug)}/dashboard`, { signal: AbortSignal.timeout(4000), next: { revalidate: 3600 } });
    return res.ok;
  } catch {
    return false;
  }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const page = (path: string, changeFrequency: "daily" | "weekly" | "monthly", priority: number) => ({ url: `${SITE_URL}${path}`, changeFrequency, priority });
  const pages: MetadataRoute.Sitemap = [
    page("/", "daily", 1),
    page("/library", "daily", 0.9),
    page("/about", "monthly", 0.7),
    page("/dev", "monthly", 0.6),
    page("/dev/new", "monthly", 0.4),
    page("/licences", "monthly", 0.4),
    page("/wallet", "monthly", 0.4),
    page("/settings", "monthly", 0.3),
    page("/play/diagnostics", "monthly", 0.3),
    page("/llms.txt", "weekly", 0.3),
    page("/llms-full.txt", "weekly", 0.3),
    page("/openapi.json", "monthly", 0.2),
    page("/.well-known/mcp.json", "monthly", 0.2),
  ];
  const games = await liveGames();
  const dashboards = await Promise.all(games.map((g) => hasPublicDashboard(g.slug)));
  return [
    ...pages,
    ...games.map((g) => page(`/g/${g.slug}`, "weekly", 0.8)),
    ...games.filter((_, i) => dashboards[i]).map((g) => page(`/dev/pilot/${g.slug}`, "daily", 0.5)),
  ];
}
