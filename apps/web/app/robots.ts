import type { MetadataRoute } from "next";
import { SITE_URL } from "../lib/site";

/** AI crawlers and agents named explicitly, so the welcome is not left to their reading of the wildcard. */
export const AI_CRAWLERS = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-User",
  "Claude-SearchBot",
  "anthropic-ai",
  "PerplexityBot",
  "Perplexity-User",
  "Google-Extended",
  "Applebot-Extended",
  "CCBot",
  "Meta-ExternalAgent",
  "Amazonbot",
  "DuckAssistBot",
  "MistralAI-User",
];

export default function robots(): MetadataRoute.Robots {
  // A game's play page boots a wallet and the API is for the app: neither is useful to a crawler. The phone check is
  // allowed (it only reads what the browser supports); a crawler named in its own group ignores the wildcard group,
  // so every group repeats the same rules.
  const rule = { allow: ["/", "/play/diagnostics"], disallow: ["/play/", "/api/"] };
  return {
    rules: [
      { userAgent: "*", ...rule },
      { userAgent: AI_CRAWLERS, ...rule },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
