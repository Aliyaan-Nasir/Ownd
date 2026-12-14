import type { MetadataRoute } from "next";
import { liveGames, SITE_URL } from "../lib/site";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages: MetadataRoute.Sitemap = [
    { url: `${SITE_URL}/`, changeFrequency: "daily", priority: 1 },
    { url: `${SITE_URL}/library`, changeFrequency: "daily", priority: 0.9 },
    { url: `${SITE_URL}/about`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${SITE_URL}/dev`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${SITE_URL}/llms.txt`, changeFrequency: "weekly", priority: 0.3 },
  ];
  const games = (await liveGames()).map((g) => ({ url: `${SITE_URL}/g/${g.slug}`, changeFrequency: "weekly" as const, priority: 0.8 }));
  return [...pages, ...games];
}
