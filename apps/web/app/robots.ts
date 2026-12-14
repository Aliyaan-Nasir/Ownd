import type { MetadataRoute } from "next";
import { SITE_URL } from "../lib/site";

export default function robots(): MetadataRoute.Robots {
  return {
    // Play pages boot a wallet and the API is for the app: neither is useful to a crawler.
    rules: [{ userAgent: "*", allow: "/", disallow: ["/play/", "/api/", "/wallet"] }],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
