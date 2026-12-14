// @vitest-environment node
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import type { NextConfig } from "next";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { config, proxy } from "../proxy";

const PAGES = ["/", "/g/elevator-saga", "/about", "/dev", "/dev/new", "/dev/games/g_1", "/dev/pilot/elevator-saga", "/wallet", "/play/elevator-saga", "/no-such-page"];
const NOT_PAGES = ["/api/games", "/_next/static/chunks/main.js", "/_next/image", "/covers/elevator-saga.png", "/favicon.ico", "/mock-game/elevator-saga"];

function csp(path: string): string {
  return proxy(new NextRequest(`http://localhost:43000${path}`)).headers.get("content-security-policy") ?? "";
}

describe("the nonce CSP covers every page", () => {
  it("runs on every page and never on the API, build assets, public files or the stand-in games", () => {
    for (const url of PAGES) expect(unstable_doesMiddlewareMatch({ config, url }), url).toBe(true);
    for (const url of NOT_PAGES) expect(unstable_doesMiddlewareMatch({ config, url }), url).toBe(false);
  });

  it("skips router prefetches", () => {
    expect(unstable_doesMiddlewareMatch({ config, url: "/dev", headers: { "next-router-prefetch": "1" } })).toBe(false);
  });

  it("gives each response a fresh nonce; only the play page may frame games", () => {
    for (const path of ["/", "/dev", "/wallet", "/play/elevator-saga"]) expect(csp(path)).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
    expect(csp("/dev")).not.toBe(csp("/dev"));
    expect(csp("/play/elevator-saga")).toMatch(/frame-src https?:\/\/\*\.games\./);
    for (const path of ["/", "/g/elevator-saga", "/dev", "/wallet"]) expect(csp(path)).toContain("frame-src 'none'");
  });

  it("isolates only /play and /wallet: /dev keeps window.opener for wallet popups", async () => {
    const nextConfig = ((await import(/* @vite-ignore */ new URL("../next.config.mjs", import.meta.url).href)) as { default: NextConfig }).default;
    const rules = await nextConfig.headers!();
    const keys = (path: string) => rules.filter((r) => new RegExp(`^${r.source.replace(":path*", ".*")}$`).test(path)).flatMap((r) => r.headers.map((h) => h.key));
    for (const path of ["/play/elevator-saga", "/wallet"]) expect(keys(path)).toEqual(expect.arrayContaining(["Cross-Origin-Opener-Policy", "Cross-Origin-Embedder-Policy"]));
    for (const path of ["/", "/dev", "/dev/games/g_1", "/g/elevator-saga", "/about"]) expect(keys(path)).not.toContain("Cross-Origin-Opener-Policy");
  });
});
