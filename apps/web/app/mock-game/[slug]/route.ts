import { SLUG_RE } from "@ownd/core";
import { IS_MOCK } from "../../../lib/env";
import { mockGameHtml } from "../../../lib/mock/game-html";

/** Stand-in game for mock mode only, served from <slug>.games.localhost (another origin). */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!IS_MOCK || !SLUG_RE.test(slug)) return new Response("Not found", { status: 404 });
  return new Response(mockGameHtml(slug), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      // Same isolation headers the real game host sends, so the COEP play page may embed it.
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-ancestors http://localhost:* http://127.0.0.1:*",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
