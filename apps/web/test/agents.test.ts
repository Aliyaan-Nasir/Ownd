// @vitest-environment node
import { readFileSync } from "node:fs";
import type { GamePublic } from "@ownd/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as mcpCardRoute } from "../app/.well-known/mcp.json/route";
import { GET as openApiRoute } from "../app/openapi.json/route";
import robots, { AI_CRAWLERS } from "../app/robots";
import sitemap from "../app/sitemap";
import { MCP_SERVER_VERSION, MCP_TOOLS } from "../lib/mcp-card";
import { HOSTED, MCP_URL, SITE_URL } from "../lib/site";
import { gameJsonLd, jsonLdText, siteJsonLd } from "../lib/structured-data";

const GAME = {
  id: "g_1",
  slug: "elevator-saga",
  title: "Elevator Saga",
  developerName: "Ownd pilot (Magnus Wolffelt's game)",
  authorCredit: "Magnus Wolffelt",
  licenceSpdx: "MIT",
  sourceUrl: "https://github.com/magwo/elevatorsaga",
  coverUrl: "/covers/elevator-saga.png",
  blurb: "The elevator programming game.",
  priceShannons: "30000000000",
  rateShannons: "300000000",
  freeMinutes: 10,
  minutesToOwn: 110,
} as GamePublic;

const MCP_SRC = new URL("../../mcp/", import.meta.url);

afterEach(() => vi.unstubAllGlobals());

describe("defaults", () => {
  it("point at Ownd's hosted testnet deployment", () => {
    expect(SITE_URL).toBe(HOSTED.testnet.site);
    expect(MCP_URL).toBe(HOSTED.testnet.mcp);
    expect(HOSTED.mainnet).toEqual({ site: "https://mainnet.tryownd.site", api: "https://api.mainnet.tryownd.site", mcp: "https://mcp.mainnet.tryownd.site/mcp" });
  });
});

describe("/.well-known/mcp.json", () => {
  it("names the endpoint, transport, network and tools", async () => {
    const card = (await mcpCardRoute().json()) as { remotes: unknown; network: string; tools: Array<{ name: string }> };
    expect(card.remotes).toEqual([{ type: "streamable-http", url: MCP_URL }]);
    expect(card.network).toBe("testnet");
    expect(card.tools.map((t) => t.name)).toEqual(MCP_TOOLS.map((t) => t.name));
  });

  it("lists exactly the tools the MCP server registers, at its version", () => {
    const server = readFileSync(new URL("src/server.ts", MCP_SRC), "utf8");
    const registered = [...server.matchAll(/registerTool\(\s*"(\w+)"/g)].map((m) => m[1]);
    expect(MCP_TOOLS.map((t) => t.name)).toEqual(registered);
    const pkg = JSON.parse(readFileSync(new URL("package.json", MCP_SRC), "utf8")) as { version: string };
    expect(MCP_SERVER_VERSION).toBe(pkg.version);
  });
});

describe("/openapi.json", () => {
  it("is OpenAPI 3.1 served from this site and the API", async () => {
    const doc = (await openApiRoute().json()) as { openapi: string; servers: Array<{ url: string }>; paths: Record<string, unknown> };
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.servers.map((s) => s.url)).toEqual([SITE_URL, HOSTED.testnet.api]);
    expect(Object.keys(doc.paths)).toContain("/api/games");
  });
});

describe("robots.txt", () => {
  it("names AI crawlers and gives them the same rules as everyone", () => {
    const r = robots();
    const rules = Array.isArray(r.rules) ? r.rules : [r.rules];
    expect(rules).toHaveLength(2);
    const [all, ai] = rules;
    expect(all?.userAgent).toBe("*");
    expect(ai?.userAgent).toEqual(AI_CRAWLERS);
    expect(ai?.allow).toEqual(all?.allow);
    expect(ai?.disallow).toEqual(all?.disallow);
    expect(AI_CRAWLERS).toEqual(expect.arrayContaining(["GPTBot", "ClaudeBot", "PerplexityBot", "Google-Extended"]));
    expect(all?.allow).toContain("/play/diagnostics");
    expect(all?.disallow).not.toContain("/wallet");
  });
});

describe("sitemap.xml", () => {
  it("lists every public page, each live game and each public dashboard", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/api/games")) return Response.json({ games: [{ ...GAME, id: "g_1", status: "live", medianMinutes: 100, paidMinutes: 100, idleTimeoutS: 60, priceVersion: 1, gameUrl: "https://x/", gameOrigin: "https://x", permission: "granted", viewport: null }] });
        if (url.endsWith("/api/games/elevator-saga/dashboard")) return Response.json({});
        return new Response("", { status: 404 });
      }),
    );
    const paths = (await sitemap()).map((e) => e.url.slice(SITE_URL.length));
    for (const p of ["/", "/about", "/library", "/licences", "/settings", "/wallet", "/dev", "/dev/new", "/play/diagnostics", "/llms.txt", "/llms-full.txt", "/openapi.json", "/.well-known/mcp.json"]) expect(paths).toContain(p);
    expect(paths).toContain("/g/elevator-saga");
    expect(paths).toContain("/dev/pilot/elevator-saga");
  });
});

describe("JSON-LD", () => {
  it("describes the site as a web application that is free to start", () => {
    const graph = (siteJsonLd()["@graph"] as Array<Record<string, unknown>>)[0]!;
    expect(graph["@type"]).toBe("WebApplication");
    expect(graph.offers).toMatchObject({ price: "0", priceCurrency: "CKB" });
    expect(String((graph.offers as { description: string }).description)).toContain("test CKB");
  });

  it("describes a game with its author, code licence and price in CKB", () => {
    const g = gameJsonLd(GAME);
    expect(g).toMatchObject({
      "@type": "VideoGame",
      name: "Elevator Saga",
      author: { "@type": "Person", name: "Magnus Wolffelt" },
      license: "https://spdx.org/licenses/MIT.html",
      image: `${SITE_URL}/covers/elevator-saga.png`,
      offers: { price: "300", priceCurrency: "CKB", url: `${SITE_URL}/play/elevator-saga` },
    });
    expect((g.offers as { description: string }).description).toContain("$3.00 (300 CKB) to own. The first 10 minutes are free");
  });

  it("cannot close its script tag", () => {
    const text = jsonLdText(gameJsonLd({ ...GAME, title: "</script><script>alert(1)</script>" }));
    expect(text).not.toContain("<");
    expect(JSON.parse(text).name).toBe("</script><script>alert(1)</script>");
  });
});
