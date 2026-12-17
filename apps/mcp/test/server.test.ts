import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/client";
import { SAMPLE_LICENCE_TX, VerifyTimeoutError } from "@ownd/chain";
import { CHAINS, fromDecimal, minuteCharge, paidTotal, planPrice, type GamePublic } from "@ownd/core";
import { loadConfig, SERVER_VERSION } from "../src/config";
import { howItWorks } from "../src/server";
import { connectInMemory, fakeApi, fixture, SITE, testDeps } from "./helpers";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let closeClient: (() => Promise<void>) | null = null;
afterEach(async () => {
  await closeClient?.();
  closeClient = null;
});

async function open(deps = testDeps()): Promise<Client> {
  const c = await connectInMemory(deps);
  closeClient = c.close;
  return c.client;
}

async function call(client: Client, name: string, args: Json = {}): Promise<{ isError: boolean; data: Json; text: string }> {
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; structuredContent?: Json; content: Array<{ type: string; text?: string }> };
  return { isError: r.isError === true, data: r.structuredContent ?? {}, text: r.content.map((c) => c.text ?? "").join("\n") };
}

const games = fixture<{ games: GamePublic[] }>("games").games;
const cube = games.find((g) => g.slug === "cube-composer")!;

describe("tool and resource listing", () => {
  it("offers the six read-only tools with input and output schemas", async () => {
    const client = await open();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["game_dashboard", "get_game", "list_games", "network_status", "ownership_cost", "verify_licence"]);
    for (const t of tools) {
      expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(t.description!.length).toBeGreaterThan(80);
      expect(t.inputSchema.type).toBe("object");
      expect(t.outputSchema?.type).toBe("object");
    }
    const slugSchema = tools.find((t) => t.name === "get_game")!.inputSchema.properties!.slug as Json;
    expect(slugSchema.pattern).toBeTruthy();
  });

  it("describes itself to the client", async () => {
    const client = await open();
    expect(client.getServerVersion()).toMatchObject({ name: "ownd", version: SERVER_VERSION });
    expect(client.getInstructions()).toMatch(/read-only/);
  });

  it("lists the how-it-works resource and the per-game template", async () => {
    const client = await open();
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toEqual(expect.arrayContaining(["ownd://how-it-works", "ownd://games/elevator-saga", "ownd://games/cube-composer"]));
    const { resourceTemplates } = await client.listResourceTemplates();
    expect(resourceTemplates).toEqual([expect.objectContaining({ uriTemplate: "ownd://games/{slug}", mimeType: "application/json" })]);
  });
});

describe("list_games", () => {
  it("returns every live game with prices in dollars, CKB and shannons, and URLs", async () => {
    const client = await open();
    const r = await call(client, "list_games");
    expect(r.isError).toBe(false);
    expect(r.data.games).toHaveLength(2);
    const g = r.data.games.find((x: Json) => x.slug === "cube-composer");
    expect(g).toEqual({
      slug: "cube-composer",
      title: "Cube Composer",
      blurb: cube.blurb,
      author: "David Peter",
      developer: cube.developerName,
      licence: "MIT",
      sourceUrl: "https://github.com/sharkdp/cube-composer",
      status: "live",
      price: { usd: "$1.00", ckb: "100 CKB", shannons: "10000000000" },
      ratePerMinute: { usd: "2.9c", ckb: "2.85714285 CKB", shannons: "285714285" },
      freeMinutes: 10,
      paidMinutes: 35,
      minutesToOwn: 45,
      typicalPlaythroughMinutes: 60,
      playUrl: `${SITE}/play/cube-composer`,
      storeUrl: `${SITE}/g/cube-composer`,
    });
    const e = r.data.games.find((x: Json) => x.slug === "elevator-saga");
    expect(e.price).toEqual({ usd: "$3.00", ckb: "300 CKB", shannons: "30000000000" });
    expect(e.ratePerMinute.usd).toBe("3c");
    expect(r.data.note).toMatch(/1 CKB = 1 US cent/);
    expect(r.text).toContain("Cube Composer (cube-composer) by David Peter: own it for $1.00 (100 CKB)");
  });

  it("matches the rate the API itself publishes", async () => {
    const client = await open();
    const r = await call(client, "list_games");
    for (const g of games) expect(r.data.games.find((x: Json) => x.slug === g.slug).ratePerMinute.shannons).toBe(g.rateShannons);
  });

  it("says so when there are no games", async () => {
    const client = await open(testDeps({ apiOptions: { games: [] } }));
    const r = await call(client, "list_games");
    expect(r.data.games).toEqual([]);
    expect(r.text).toMatch(/No games/);
  });
});

describe("get_game", () => {
  it("returns the game and a plain explanation of owning it from zero", async () => {
    const client = await open();
    const r = await call(client, "get_game", { slug: "elevator-saga" });
    expect(r.isError).toBe(false);
    expect(r.data.game.title).toBe("Elevator Saga");
    expect(r.data.ownershipFromZero).toContain("Elevator Saga costs $3.00 (300 CKB) to own");
    expect(r.data.ownershipFromZero).toContain("The first 10 minutes are free.");
    expect(r.data.ownershipFromZero).toContain("about 3c (3 CKB) a minute for 100 paid minutes");
    expect(r.data.ownershipFromZero).toContain("After 110 minutes of play");
    expect(r.text).toContain("Play: https://ownd.test/play/elevator-saga");
    expect(r.text).toContain("Game page: https://ownd.test/g/elevator-saga");
    expect(r.data.ownershipFromZero).toMatch(/Everything runs on CKB testnet with test money only; dollars are shown at a fixed demo rate of 1 CKB = 1 US cent\.$/);
  });

  it("explains an unknown slug", async () => {
    const client = await open();
    const r = await call(client, "get_game", { slug: "no-such-game" });
    expect(r.isError).toBe(true);
    expect(r.text).toBe('No live game with slug "no-such-game". Call list_games for the available slugs.');
  });

  it("rejects a malformed slug before calling the API", async () => {
    const { api, requests } = fakeApi();
    const client = await open(testDeps({ api }));
    const r = await call(client, "get_game", { slug: "../api/hub" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/slug/i);
    expect(requests).toEqual([]);
  });
});

describe("ownership_cost", () => {
  const plan = planPrice({ priceShannons: fromDecimal(cube.priceShannons), medianMinutes: cube.medianMinutes, freeMinutes: cube.freeMinutes });

  it("from zero: the whole price, all minutes left", async () => {
    const client = await open();
    const r = await call(client, "ownership_cost", { slug: "cube-composer" });
    expect(r.data).toMatchObject({
      minutesAlreadyPlayed: 0,
      owned: false,
      percentOwned: 0,
      freeMinutesLeft: 10,
      paidMinutesSoFar: 0,
      paidSoFar: { shannons: "0" },
      minutesLeftToOwn: 45,
      paidMinutesLeft: 35,
      leftToPay: { usd: "$1.00", ckb: "100 CKB", shannons: "10000000000" },
      nextMinuteCharge: { shannons: minuteCharge(plan, 1).toString() },
    });
    const split = r.data.leftToPaySplit;
    expect(BigInt(split.developer.shannons) + BigInt(split.owndFee.shannons)).toBe(10_000_000_000n);
    // The hub keeps 10% of what the player pays (to within rounding of one shannon a minute).
    expect(Number(split.owndFee.shannons) / 1e10).toBeCloseTo(0.1, 6);
  });

  it("part way through the paid minutes: what is paid and what is left add up to the price", async () => {
    const client = await open();
    const r = await call(client, "ownership_cost", { slug: "cube-composer", minutesAlreadyPlayed: 20 });
    expect(r.data).toMatchObject({ owned: false, freeMinutesLeft: 0, paidMinutesSoFar: 10, minutesLeftToOwn: 25, paidMinutesLeft: 25, percentOwned: 44 });
    expect(r.data.paidSoFar.shannons).toBe(paidTotal(plan, 10).toString());
    expect(BigInt(r.data.paidSoFar.shannons) + BigInt(r.data.leftToPay.shannons)).toBe(plan.priceShannons);
    expect(r.data.nextMinuteCharge.shannons).toBe(minuteCharge(plan, 11).toString());
    expect(r.text).toContain("Cube Composer after 20 minutes of play: 44% owned. 25 more minutes to own it (25 paid minutes)");
  });

  it("during the free minutes", async () => {
    const client = await open();
    const r = await call(client, "ownership_cost", { slug: "elevator-saga", minutesAlreadyPlayed: 4 });
    expect(r.data).toMatchObject({ freeMinutesLeft: 6, paidMinutesSoFar: 0, minutesLeftToOwn: 106, paidMinutesLeft: 100, nextMinuteCharge: { usd: "3c", ckb: "3 CKB" } });
    expect(r.text).toContain("6 free minutes left, then 100 paid minutes");
  });

  it("at and past the price: owned, nothing left, billing stopped", async () => {
    const client = await open();
    for (const minutes of [45, 500]) {
      const r = await call(client, "ownership_cost", { slug: "cube-composer", minutesAlreadyPlayed: minutes });
      expect(r.data).toMatchObject({ owned: true, percentOwned: 100, minutesLeftToOwn: 0, paidMinutesLeft: 0, leftToPay: { shannons: "0" }, nextMinuteCharge: null, paidSoFar: { usd: "$1.00" } });
      expect(r.text).toMatch(/is owned/);
    }
  });

  it("rejects negative or fractional minutes", async () => {
    const client = await open();
    expect((await call(client, "ownership_cost", { slug: "cube-composer", minutesAlreadyPlayed: -1 })).isError).toBe(true);
    expect((await call(client, "ownership_cost", { slug: "cube-composer", minutesAlreadyPlayed: 2.5 })).isError).toBe(true);
  });
});

describe("game_dashboard", () => {
  it("returns the public figures with money formatted", async () => {
    const client = await open();
    const r = await call(client, "game_dashboard", { slug: "cube-composer" });
    const raw = fixture<Json>("dashboard-cube-composer");
    expect(r.isError).toBe(false);
    expect(r.data.game).toEqual({ slug: "cube-composer", title: "Cube Composer", price: { usd: "$1.00", ckb: "100 CKB", shannons: "10000000000" } });
    expect(r.data.totals.revenue.shannons).toBe(raw.totals.revenue);
    expect(BigInt(r.data.totals.developerShare.shannons)).toBe(BigInt(raw.totals.revenue) - BigInt(raw.totals.owndFee));
    expect(r.data.totals.players).toBe(raw.totals.players);
    expect(r.data.totals.adsBaselinePer1000Minutes).toEqual({ lowUsd: "$1.00", highUsd: "$3.00" });
    expect(r.data.recentPayments[0]).toMatchObject({ paymentHash: raw.recentPayments[0].paymentHash, minute: raw.recentPayments[0].minute });
    expect(r.data.recentPayments[0].arrivedAt).toBe(new Date(raw.recentPayments[0].arrivedAt).toISOString());
    expect(r.data.funnel.length).toBe(raw.funnel.length);
    expect(r.text).toContain(`Cube Composer: ${raw.totals.minutes} minutes played by ${raw.totals.players} players`);
  });

  it("explains that only the live pilot games have public dashboards", async () => {
    const client = await open(testDeps({ apiOptions: { games: [...games, { ...cube, slug: "private-game" }] } }));
    const r = await call(client, "game_dashboard", { slug: "private-game" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/dashboards are public only for the live games/);
  });
});

describe("verify_licence", () => {
  it("verifies the real licence from recorded chain data", async () => {
    const client = await open();
    const r = await call(client, "verify_licence", { txHash: SAMPLE_LICENCE_TX });
    expect(r.isError).toBe(false);
    expect(r.data.ok).toBe(true);
    expect(r.data.checks).toHaveLength(11);
    expect(r.data.licence).toMatchObject({ game: "cube-composer", paidCkb: "100 CKB", paidUsd: "$1.00" });
    expect(r.text).toMatch(/^Genuine Ownd licence: cube-composer, paid 100 CKB \(\$1\.00\)/);
    expect(r.text).toContain(`https://testnet.explorer.nervos.org/transaction/${SAMPLE_LICENCE_TX}`);
  });

  it("reports a transaction that is not a licence as a result, not an error", async () => {
    const client = await open();
    const r = await call(client, "verify_licence", { txHash: `0x${"cd".repeat(32)}` });
    expect(r.isError).toBe(false);
    expect(r.data.ok).toBe(false);
    expect(r.text).toMatch(/^Not a valid Ownd licence: 1 check\(s\) failed \(transaction found on CKB testnet/);
  });

  it("rejects a malformed hash", async () => {
    const client = await open();
    const r = await call(client, "verify_licence", { txHash: "0x1234" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/transaction hash/);
  });

  it("turns an RPC timeout into a tool error", async () => {
    const client = await open(
      testDeps({
        verifyLicence: async () => {
          throw new VerifyTimeoutError(30_000);
        },
      }),
    );
    const r = await call(client, "verify_licence", { txHash: SAMPLE_LICENCE_TX });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/did not finish within 30 s/);
  });
});

describe("network_status", () => {
  it("reports a healthy API and the hub's key and dial address", async () => {
    const client = await open();
    const r = await call(client, "network_status");
    const hub = fixture<Json>("hub");
    expect(r.data).toMatchObject({
      network: "CKB testnet",
      site: SITE,
      api: { reachable: true, healthy: true, database: true, hubReachableFromApi: true, error: null },
      hub: { pubkey: hub.pubkey, dialAddress: hub.peerAddress, error: null },
      licenceIssuerPubkey: "0x021942b4c745af91ced0d8f5ba84cfdbea595424e228036585c4526c68140719e7",
    });
    expect(r.text).toMatch(/^Ownd API healthy/);
  });

  it("reports a degraded API (503 with a body) and a hub that is down", async () => {
    const health = { ...fixture<Json>("health"), ok: false, hub: { ok: false, pubkey: null } };
    const client = await open(testDeps({ apiOptions: { healthStatus: 503, healthBody: health, hubDown: true } }));
    const r = await call(client, "network_status");
    expect(r.isError).toBe(false);
    expect(r.data.api).toMatchObject({ reachable: true, healthy: false, hubReachableFromApi: false });
    expect(r.data.hub).toMatchObject({ pubkey: null, dialAddress: null, error: expect.stringMatching(/hub is not reachable/) });
    expect(r.text).toMatch(/degraded/);
  });

  it("reports an unreachable API", async () => {
    const client = await open(testDeps({ apiOptions: { unreachable: true } }));
    const r = await call(client, "network_status");
    expect(r.data.api).toMatchObject({ reachable: false, healthy: null, error: expect.stringMatching(/unreachable/) });
    expect(r.text).toMatch(/^Ownd API unreachable/);
  });
});

describe("API failures", () => {
  it("times out instead of hanging", async () => {
    const client = await open(testDeps({ api: fakeApi({ hang: true }, 150).api }));
    const t = Date.now();
    const r = await call(client, "list_games");
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/did not answer \/api\/games within 0.15 s/);
    expect(Date.now() - t).toBeLessThan(2_000);
  });

  it("refuses answers that break the API contract", async () => {
    const client = await open(testDeps({ apiOptions: { games: [{ slug: "cube-composer", title: "no price" }] } }));
    const r = await call(client, "list_games");
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/does not match the contract/);
  });
});

describe("resources", () => {
  it("serves the how-it-works Markdown", async () => {
    const client = await open();
    const r = await client.readResource({ uri: "ownd://how-it-works" });
    const c = r.contents[0] as { mimeType?: string; text: string };
    expect(c.mimeType).toBe("text/markdown");
    expect(c.text).toBe(howItWorks());
    expect(c.text).not.toContain("{{");
    expect(c.text).toContain("Everything runs on CKB testnet with test money only; dollars are shown at a fixed demo rate of 1 CKB = 1 US cent.");
    expect(c.text).toContain(`signed by Ownd's licence key on CKB testnet, \`${CHAINS.testnet.licencePubkey}\``);
    expect(c.text).toContain("about 434 CKB");
    for (const topic of ["Free minutes", "Paying per minute over Fiber", "The 90/10 split", "The cap at the price", "The Spore licence"]) expect(c.text).toContain(`## ${topic}`);
  });

  it("serves one game as JSON through the template", async () => {
    const client = await open();
    const r = await client.readResource({ uri: "ownd://games/cube-composer" });
    const c = r.contents[0] as { mimeType?: string; text: string; uri: string };
    expect(c.uri).toBe("ownd://games/cube-composer");
    expect(c.mimeType).toBe("application/json");
    const body = JSON.parse(c.text);
    expect(body.game.price.usd).toBe("$1.00");
    expect(body.ownershipFromZero).toContain("Cube Composer costs $1.00");
  });

  it("fails cleanly for an unknown game", async () => {
    const client = await open();
    await expect(client.readResource({ uri: "ownd://games/nope" })).rejects.toThrow(/not found/);
  });

  it("completes game slugs", async () => {
    const client = await open();
    const r = await client.complete({ ref: { type: "ref/resource", uri: "ownd://games/{slug}" }, argument: { name: "slug", value: "cu" } });
    expect(r.completion.values).toEqual(["cube-composer"]);
  });
});

describe("config", () => {
  it("defaults to the hosted API and site", () => {
    const c = loadConfig({});
    expect(c).toMatchObject({ apiUrl: "https://api.tryownd.site", siteUrl: "https://tryownd.site", http: { host: "127.0.0.1", port: 43003 } });
    expect(c.http.allowedHosts).toEqual(["localhost", "127.0.0.1", "[::1]"]);
  });

  it("defaults to the hosted mainnet API and site on mainnet", () => {
    expect(loadConfig({ OWND_NETWORK: "mainnet" })).toMatchObject({ apiUrl: "https://api.mainnet.tryownd.site", siteUrl: "https://mainnet.tryownd.site" });
  });

  it("reads overrides from the environment", () => {
    const c = loadConfig({ OWND_API_URL: "http://127.0.0.1:43001/", OWND_SITE_URL: "http://localhost:43000/", OWND_MCP_PORT: "43090", OWND_MCP_ALLOWED_HOSTS: "MCP.example.com, other.test" });
    expect(c).toMatchObject({ apiUrl: "http://127.0.0.1:43001", siteUrl: "http://localhost:43000", http: { port: 43090 } });
    expect(c.http.allowedHosts).toEqual(["localhost", "127.0.0.1", "[::1]", "mcp.example.com", "other.test"]);
    expect(() => loadConfig({ OWND_MCP_PORT: "abc" })).toThrow(/OWND_MCP_PORT/);
  });

  it("reports the package version", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(SERVER_VERSION).toBe(pkg.version);
  });
});

describe("a mainnet server", () => {
  afterEach(async () => {
    const { setMcpNetwork } = await import("../src/network");
    setMcpNetwork("testnet");
  });

  it("names mainnet, its own licence issuer and the market rate", async () => {
    const { setMcpNetwork } = await import("../src/network");
    const { marketRate, CHAINS } = await import("@ownd/core");
    setMcpNetwork("mainnet", marketRate(0.00125, "2026-12-15"));
    const client = await open();
    const status = await call(client, "network_status");
    expect(status.data).toMatchObject({ network: "CKB mainnet", licenceIssuerPubkey: CHAINS.mainnet.licencePubkey });
    const list = await call(client, "list_games");
    expect(list.data.note).toMatch(/real CKB; dollars are shown at 1 CKB = \$0.00125 \(2026-12-15\)/);
    expect(list.data.games.find((g: Json) => g.slug === "cube-composer").price.usd).toBe("$0.13"); // 100 CKB at $0.00125
    const how = (await client.readResource({ uri: "ownd://how-it-works" })).contents[0] as { text: string };
    expect(how.text).toContain("Everything runs on CKB mainnet with real CKB; dollars are shown at 1 CKB = $0.00125 (2026-12-15), and amounts are capped for the pilot.");
    expect(how.text).toContain(`signed by Ownd's licence key on CKB mainnet, \`${CHAINS.mainnet.licencePubkey}\``);
    expect(how.text).not.toContain(CHAINS.testnet.licencePubkey);
    expect(how.text).not.toMatch(/testnet|1 US cent/);
    // Every summary ends on the mainnet sentence, never testnet's demo rate.
    const game = await call(client, "get_game", { slug: "cube-composer" });
    expect(game.data.ownershipFromZero).toMatch(/Everything runs on CKB mainnet with real CKB; dollars are shown at 1 CKB = \$0\.00125 \(2026-12-15\), and amounts are capped for the pilot\.$/);
    expect(game.data.ownershipFromZero).not.toMatch(/testnet|1 US cent/);
    const cost = await call(client, "ownership_cost", { slug: "cube-composer", minutesAlreadyPlayed: 20 });
    expect(cost.text).toMatch(/CKB mainnet with real CKB/);
  });

  it("refuses to start mainnet without a market rate", async () => {
    const { setMcpNetwork } = await import("../src/network");
    expect(() => setMcpNetwork("mainnet")).toThrow(/OWND_USD_PER_CKB/);
    expect(() => loadConfig({ OWND_NETWORK: "devnet" })).toThrow(/OWND_NETWORK/);
  });
});
