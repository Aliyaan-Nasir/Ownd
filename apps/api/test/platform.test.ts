import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { ckb, gamesResponse } from "@ownd/core";
import { openDatabase } from "../src/db/client";
import * as s from "../src/db/schema";
import { CccIdentity, WrongNetworkError } from "../src/gateways/chain";
import { FakeFnnNetwork } from "../src/gateways/fake-fnn";
import { NodeRpcError, NodeUnavailableError, RpcFiberGateway, paymentHashOf } from "../src/gateways/fiber";
import { loadBuildProcessor } from "../src/gateways/builds";
import { KeyedMutex, ManualClock } from "../src/lib/util";
import { SEED_FILE, seed } from "../src/seed";
import { call, client, DEV1_URL, DEV2_URL, newPlayer, openSession, randomKey, seedGame, setup, type T } from "./helpers";

describe("migrations", () => {
  it("apply cleanly to an empty PGlite and again on reopen", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ownd-db-"));
    const first = await openDatabase(`pglite://${dir}`);
    const tables = await first.db.execute<{ table_name: string }>(sql`select table_name from information_schema.tables where table_schema = 'public' order by 1`);
    const names = (tables as unknown as { rows: Array<{ table_name: string }> }).rows.map((r) => r.table_name);
    for (const tbl of ["players", "auth_nonces", "player_tokens", "developers", "developer_tokens", "games", "builds", "progress", "sessions", "minutes", "invoices", "payouts", "licences", "funnel_events", "exit_answers", "sponsor_grants", "budgets", "reports"])
      expect(names).toContain(tbl);
    await first.close();
    const second = await openDatabase(`pglite://${dir}`);
    await second.db.select().from(s.players);
    await second.close();
  });

  it("seeds pilot developers and games idempotently, keeping prices under API control", async () => {
    const db = await openDatabase("memory:");
    const owner = await new ccc.SignerCkbPrivateKey(client, randomKey()).getRecommendedAddress();
    const game = (slug: string, developer: string) => ({
      developer,
      slug,
      title: `Fixture ${slug}`,
      blurb: "",
      authorCredit: "Fixture author",
      licenceSpdx: "MIT",
      sourceUrl: null,
      permission: "not_endorsed",
      permissionStatement: "Fixture listing for the seed test.",
      coverUrl: null,
      priceCents: 300,
      medianMinutes: 147,
      freeMinutes: 10,
      idleTimeoutS: 60,
      status: "live",
    });
    const data = {
      developers: [
        { key: "fixture-1", name: "Fixture one", ckbAddress: owner, payoutMode: "pilot_account", nodeRpcUrl: "http://127.0.0.1:43021" },
        { key: "fixture-2", name: "Fixture two", ckbAddress: null, payoutMode: "pilot_account", nodeRpcUrl: "http://127.0.0.1:43031" },
      ],
      games: [game("fixture-a", "fixture-1"), game("fixture-b", "fixture-2")],
    };
    expect(await seed(db.db, data)).toEqual({ developers: 2, games: 2 });
    await seed(db.db, { ...data, games: [{ ...game("fixture-a", "fixture-1"), title: "Renamed", priceCents: 500 }, data.games[1]] });
    const devs = await db.db.select().from(s.developers);
    expect(devs.map((d) => d.nodeRpcUrl).sort()).toEqual(["http://127.0.0.1:43021", "http://127.0.0.1:43031"]);
    expect(devs.find((d) => d.name === "Fixture one")!.ckbAddress).toBe(owner);
    const games = await db.db.select().from(s.games);
    expect(games.map((g) => g.slug).sort()).toEqual(["fixture-a", "fixture-b"]);
    const a = games.find((g) => g.slug === "fixture-a")!;
    expect(a.title).toBe("Renamed");
    expect(a.priceShannons).toBe(ckb(300));
    await db.close();
  });

  it("accepts the repository's own seed file", async () => {
    const db = await openDatabase("memory:");
    const data = JSON.parse(readFileSync(SEED_FILE, "utf8"));
    const result = await seed(db.db, data);
    expect(result.games).toBeGreaterThan(0);
    await db.close();
  });
});

describe("HTTP behaviour", () => {
  let t: T;
  afterEach(async () => t.close());

  it("answers unknown routes and malformed bodies with the error shape", async () => {
    t = await setup();
    const missing = await call(t, { method: "GET", url: "/api/nope" });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ code: "not_found", message: expect.any(String) });
    const broken = await t.app.inject({ method: "POST", url: "/api/players", headers: { "content-type": "application/json" }, payload: "{not json" });
    expect(broken.statusCode).toBe(400);
    expect(broken.json().code).toBe("invalid_request");
    const wrongType = await call(t, { method: "POST", url: "/api/players", payload: { nonce: 5 } });
    expect(wrongType.json()).toEqual({ code: "invalid_request", message: expect.stringMatching(/nonce/) });
  });

  it("rate limits per caller with the error shape", async () => {
    t = await setup({ env: { RATE_LIMIT: "true", RATE_LIMIT_MAX: "5" } });
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await call(t, { method: "GET", url: "/api/games", remoteAddress: "192.0.2.50" })).statusCode);
    expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
    const limited = await call(t, { method: "GET", url: "/api/games", remoteAddress: "192.0.2.50" });
    expect(limited.json()).toEqual({ code: "rate_limited", message: expect.any(String) });
    expect((await call(t, { method: "GET", url: "/api/games", remoteAddress: "192.0.2.51" })).statusCode).toBe(200);
  });

  it("keys the IP limit before authentication, so made-up tokens share the caller's bucket", async () => {
    t = await setup({ env: { RATE_LIMIT: "true" } });
    const codes: number[] = [];
    for (let i = 0; i < 35; i++) codes.push((await call(t, { method: "POST", url: "/api/auth/nonce", headers: { authorization: `Bearer junk-${i}` } })).statusCode);
    expect(codes.filter((c) => c === 429).length).toBeGreaterThan(0);
  });

  it("limits each signed-in account across IPs", async () => {
    t = await setup({ env: { RATE_LIMIT: "true", PLAYER_RATE_LIMIT_MAX: "5" } });
    const p = await newPlayer(t);
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await call(t, { method: "GET", url: "/api/me", token: p.token, remoteAddress: `198.51.100.${i + 1}` })).statusCode);
    expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
    t.clock.advance(61_000);
    expect((await call(t, { method: "GET", url: "/api/me", token: p.token, remoteAddress: "198.51.100.99" })).statusCode).toBe(200);
  });

  it("purges expired nonces and tokens", async () => {
    t = await setup();
    await call(t, { method: "POST", url: "/api/auth/nonce" });
    const p = await newPlayer(t);
    t.clock.advance(6 * 60_000);
    await t.jobs.run("housekeeping");
    expect(await t.db.select().from(s.authNonces)).toHaveLength(0);
    expect((await call(t, { method: "GET", url: "/api/me", token: p.token })).statusCode).toBe(200);
    t.clock.advance(91 * 24 * 3600_000);
    await t.jobs.run("housekeeping");
    expect(await t.db.select().from(s.playerTokens)).toHaveLength(0);
  });

  it("reports health of the database and hub", async () => {
    t = await setup();
    const ok = (await call(t, { method: "GET", url: "/api/health" })).json();
    expect(ok).toMatchObject({ ok: true, db: true, hub: { ok: true, pubkey: t.hub.pubkey }, builds: true });
    t.hub.offline = true;
    expect((await call(t, { method: "GET", url: "/api/health" })).json()).toMatchObject({ ok: false, hub: { ok: false } });
  });

  it("lists games without a session token", async () => {
    t = await setup();
    expect(gamesResponse.parse((await call(t, { method: "GET", url: "/api/games" })).json()).games).toEqual([]);
  });
});

describe("channel monitor", () => {
  let t: T;
  afterEach(async () => t.close());

  it("learns developer pubkeys and hub channels, flags low liquidity and offline nodes", async () => {
    t = await setup();
    const a = await seedGame(t, { devUrl: DEV1_URL });
    const b = await seedGame(t, { devUrl: DEV2_URL });
    t.hub.channels[1]!.local_balance = "0x" + ckb(50).toString(16);
    const dev = async (id: string) => (await t.db.select().from(s.developers).where(eq(s.developers.id, id)))[0]!;

    await t.jobs.run("channelMonitor");
    expect(await dev(a.developerId)).toMatchObject({ nodePubkey: t.dev1.pubkey, hubChannelId: t.hub.channels[0]!.channel_id, liquidityLow: false, nodeOnline: true });
    expect(await dev(b.developerId)).toMatchObject({ nodePubkey: t.dev2.pubkey, hubChannelId: t.hub.channels[1]!.channel_id, liquidityLow: true });

    t.dev1.offline = true;
    await t.jobs.run("channelMonitor");
    expect((await dev(a.developerId)).nodeOnline).toBe(false);
    t.dev1.offline = false;
    await t.jobs.run("channelMonitor");
    expect((await dev(a.developerId)).nodeOnline).toBe(true);

    t.hub.channels.splice(0, 1);
    await t.jobs.run("channelMonitor");
    expect(await dev(a.developerId)).toMatchObject({ hubChannelId: null, liquidityLow: true });
  });

  it("records the channel_ready funnel stage once the hub sees the player's channel ready", async () => {
    t = await setup();
    const g = await seedGame(t);
    const p = await newPlayer(t);
    await openSession(t, p, g.slug, { headers: { "x-visitor-id": "visitor-channel1" } });
    await t.jobs.run("channelMonitor");
    const ready = async () => (await t.db.select().from(s.funnelEvents)).filter((r) => r.stage === "channel_ready");
    expect(await ready()).toHaveLength(0);
    const [player] = await t.db.select().from(s.players).where(eq(s.players.id, p.playerId));
    t.hub.addChannel(player!.nodePubkey);
    await t.jobs.run("channelMonitor");
    await t.jobs.run("channelMonitor");
    expect((await ready()).map((r) => [r.visitorId, r.stage])).toEqual([["visitor-channel1", "channel_ready"]]);
  });
});

describe("Fiber gateway", () => {
  const clock = new ManualClock();
  function gw() {
    const net = new FakeFnnNetwork(clock);
    const hub = net.add("http://hub/");
    const dev = net.add("http://dev/");
    const fiber = new RpcFiberGateway({ hubUrl: "http://hub/", fetch: net.fetch, sleep: async () => {}, now: () => clock.now() });
    return { net, hub, dev, fiber, target: { kind: "dev" as const, url: "http://dev/", token: null } };
  }
  const preimage = () => randomKey();

  it("retries new_invoice through HTTP 429 and keeps the backend's preimage", async () => {
    const { dev, fiber, target } = gw();
    dev.burst429 = 3;
    const p = preimage();
    const r = await fiber.newInvoice(target, { amount: 270_000_027n, description: "ownd:x", expirySeconds: 300, preimage: p });
    expect(r.paymentHash).toBe(paymentHashOf(p));
    expect(dev.count("new_invoice")).toBe(1);
  });

  it("recovers a duplicate invoice after a lost response", async () => {
    const { dev, fiber, target } = gw();
    const p = preimage();
    await fiber.newInvoice(target, { amount: 5n, description: "a", expirySeconds: 300, preimage: p });
    const again = await fiber.newInvoice(target, { amount: 5n, description: "a", expirySeconds: 300, preimage: p });
    expect(again.paymentHash).toBe(paymentHashOf(p));
    expect(dev.invoices.size).toBe(1);
  });

  it("translates offline nodes, RPC errors and unknown invoices", async () => {
    const { dev, fiber, target } = gw();
    dev.offline = true;
    await expect(fiber.newInvoice(target, { amount: 5n, description: "a", expirySeconds: 300, preimage: preimage() })).rejects.toBeInstanceOf(NodeUnavailableError);
    expect((await fiber.health(target)).ok).toBe(false);
    dev.offline = false;
    dev.rpcErrors.set("new_invoice", "Invalid parameter: currency");
    await expect(fiber.newInvoice(target, { amount: 5n, description: "a", expirySeconds: 300, preimage: preimage() })).rejects.toBeInstanceOf(NodeRpcError);
    expect(await fiber.getInvoice(target, "0x" + "00".repeat(32))).toBeNull();
    dev.rpcErrors.set("node_info", "Unauthorized");
    expect(await fiber.health(target)).toEqual({ ok: true, pubkey: null, error: expect.stringMatching(/Unauthorized/) });
  });

  it("refuses a node that ignores the requested hash algorithm", async () => {
    const { dev, fiber, target } = gw();
    const original = dev.handle.bind(dev);
    dev.handle = (method, params) => original(method, method === "new_invoice" ? { ...params, hash_algorithm: "sha256" } : params);
    await expect(fiber.newInvoice(target, { amount: 5n, description: "a", expirySeconds: 300, preimage: preimage() })).rejects.toThrow(/payment hash mismatch/);
  });

  it("builds the hop hint from the hub's ready channel and caches it", async () => {
    const { hub, dev, fiber } = gw();
    expect(await fiber.hopHintFor(dev.pubkey)).toBeNull();
    clock.advance(20_000);
    hub.addChannel(dev.pubkey, { state: { state_name: "AwaitingChannelReady" } });
    const ready = hub.addChannel(dev.pubkey, { tlc_fee_proportional_millionths: "0x1b208" });
    const hint = await fiber.hopHintFor(dev.pubkey);
    expect(hint).toMatchObject({ feePpm: 111_112n, channelId: ready.channel_id, hint: { pubkey: hub.pubkey, channel_outpoint: ready.channel_outpoint, fee_rate: "0x1b208" } });
    const calls = hub.count("list_channels");
    await fiber.hopHintFor(dev.pubkey);
    expect(hub.count("list_channels")).toBe(calls);
  });
});

describe("identity checks", () => {
  const identity = new CccIdentity(client);
  it("parses testnet addresses and rejects mainnet and garbage", async () => {
    const signer = new ccc.SignerCkbPrivateKey(client, randomKey());
    const address = await signer.getRecommendedAddress();
    expect((await identity.parseAddress(address)).lockHash).toBe((await signer.getRecommendedAddressObj()).script.hash());
    const main = await new ccc.SignerCkbPrivateKey(new ccc.ClientPublicMainnet({ url: "http://127.0.0.1:9/" }), randomKey()).getRecommendedAddress();
    await expect(identity.parseAddress(main)).rejects.toBeInstanceOf(WrongNetworkError);
    await expect(identity.parseAddress("ckt1notanaddress")).rejects.toThrow();
  });

  it("derives the signer's lock from a CkbSecp256k1 signature", async () => {
    const signer = new ccc.SignerCkbPrivateKey(client, randomKey());
    const sig = await signer.signMessage("hello");
    expect(await identity.verifyMessage("hello", sig)).toBe(true);
    expect(await identity.verifyMessage("hellp", sig)).toBe(false);
    expect((await identity.signerLock(sig)).address).toBe(await signer.getRecommendedAddress());
    expect(await identity.verifyMessage("hello", { ...sig, signType: "JoyId" })).toBe(false);
  });
});

describe("utilities", () => {
  it("serialises work per key and lets other keys run", async () => {
    const m = new KeyedMutex();
    const log: string[] = [];
    const job = (key: string, name: string, ms: number) =>
      m.run(key, async () => {
        log.push(`start ${name}`);
        await new Promise((r) => setTimeout(r, ms));
        log.push(`end ${name}`);
      });
    await Promise.all([job("a", "a1", 20), job("a", "a2", 1), job("b", "b1", 1)]);
    expect(log.indexOf("end a1")).toBeLessThan(log.indexOf("start a2"));
    expect(log.indexOf("start b1")).toBeLessThan(log.indexOf("end a1"));
  });

  it("loads no build processor when the package is missing", async () => {
    const warnings: string[] = [];
    const log = { info: () => {}, warn: (_o: object, m?: string) => warnings.push(m ?? "") };
    expect(await loadBuildProcessor("@ownd/builds-not-installed", log)).toBeNull();
    expect(await loadBuildProcessor("", log)).toBeNull();
    expect(warnings).toHaveLength(1);
  });
});
