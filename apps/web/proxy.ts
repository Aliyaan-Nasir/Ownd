/**
 * Strict Content Security Policy for every page. Next.js inlines its RSC payload as <script> tags,
 * so a static `script-src 'self'` would break hydration; a fresh nonce per request keeps the policy
 * strict without 'unsafe-inline'. The root layout reads the request (connection()), so every page
 * renders per request and its scripts receive the nonce.
 * Only the play page may frame games. COOP/COEP stay on /play/* and /wallet only (next.config.mjs).
 * Not covered: the API rewrite, build assets, public files and the mock-mode stand-in games (which
 * are framed by the play page, so `frame-ancestors 'self'` must never reach them).
 */
import { NextResponse, type NextRequest } from "next/server";
import { buildCsp, DEFAULT_GAMES_BASE_URL, DEFAULT_HUB_WS_ORIGIN } from "./lib/csp";

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = buildCsp({
    nonce,
    frameGames: request.nextUrl.pathname.startsWith("/play/"),
    dev: process.env.NODE_ENV === "development",
    gamesBaseUrl: process.env.OWND_GAMES_BASE_URL ?? DEFAULT_GAMES_BASE_URL,
    mock: process.env.NEXT_PUBLIC_OWND_MOCK === "1" && process.env.NODE_ENV !== "production",
    hubWssOrigin: process.env.OWND_HUB_WSS_ORIGIN ?? DEFAULT_HUB_WS_ORIGIN,
    ckbRpcOrigins: process.env.OWND_CKB_RPC_ORIGINS ?? null,
    watchtowerUrl: process.env.NEXT_PUBLIC_OWND_WATCHTOWER_URL ?? null,
    network: process.env.NEXT_PUBLIC_OWND_NETWORK === "mainnet" ? "mainnet" : "testnet",
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [
    {
      // Every page: not /api, /_next (assets, image optimizer), /mock-game, nor any file with an extension.
      source: "/((?!api/|_next/|mock-game/|.*\\.[A-Za-z0-9]+$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
