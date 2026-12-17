import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ccc } from "@ckb-ccc/core";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { authMessage, ckb, configureDisplayRate, DEMO_RATE, devAuthResponse, networkResponse } from "@ownd/core";
import { loadConfig } from "../src/config";
import { WATCHTOWER_MESSAGE } from "../src/services/watchtower";
import { call, client, newPlayer, randomKey, setup, type T, type TestPlayer } from "./helpers";

let t: T | null = null;
let server: Server | null = null;
afterEach(async () => {
  await t?.close();
  t = null;
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = null;
  configureDisplayRate(DEMO_RATE.shannonsPerCent);
});

const MAINNET_ENV = {
  NETWORK: "mainnet",
  TREASURY_KEY_FILE: "/nonexistent/no-treasury-on-mainnet",
  HUB_MANUAL_ACCEPT: "true",
  USD_PER_CKB: "0.00125",
  USD_RATE_DATE: "2026-12-15",
  PLAY_ORIGIN: "https://ownd.example",
  HUB_RPC_URL: "http://127.0.0.1:43016",
};

describe("config fails closed on mainnet", () => {
  it("refuses test settings with every problem named", () => {
    expect(() => loadConfig({ NETWORK: "mainnet", RULES: "testnet", MINUTE_MS: "3000", CKB_RPC_URL: "https://testnet.ckb.dev/", RATE_LIMIT: "false" })).toThrow(
      /refusing to start on mainnet: RULES must be mainnet; MINUTE_MS must be 60000; USD_PER_CKB and USD_RATE_DATE are required; CKB_RPC_URL points at testnet; RATE_LIMIT must stay on; HUB_MANUAL_ACCEPT must be on .*; PLAY_ORIGIN must be https/,
    );
    // A readable treasury key is refused outright on mainnet.
    expect(() => loadConfig({ ...MAINNET_ENV, TREASURY_KEY_FILE: new URL(import.meta.url).pathname })).toThrow(/TREASURY_KEY_FILE must not exist/);
    // A watchtower whose settlements nothing could forward to players is refused too.
    expect(() => loadConfig({ ...MAINNET_ENV, WATCHTOWER_RPC_URL: "http://127.0.0.1:43036" })).toThrow(/WATCHTOWER_KEY_FILE must exist/);
    expect(loadConfig({ ...MAINNET_ENV, WATCHTOWER_RPC_URL: "http://127.0.0.1:43036", WATCHTOWER_KEY_FILE: new URL(import.meta.url).pathname }).watchtowerKeyFile).toBeTruthy();
    // Players can always get a lost channel's money back: recovery is on by default on mainnet too.
    expect(loadConfig({ ...MAINNET_ENV, WATCHTOWER_RPC_URL: "http://127.0.0.1:43036", WATCHTOWER_KEY_FILE: new URL(import.meta.url).pathname }).channelRecovery).toBe(true);
    expect(loadConfig({ ...MAINNET_ENV, CHANNEL_RECOVERY: "off" }).channelRecovery).toBe(false);
  });

  it("reads PLAY_ORIGIN as the same comma-separated list as the game host, every entry https on mainnet", () => {
    expect(loadConfig({}).playOrigins).toEqual(["http://localhost:43000"]);
    const list = "https://mainnet.tryownd.site,https://ownd-mainnet.vercel.app";
    expect(loadConfig({ ...MAINNET_ENV, PLAY_ORIGIN: list }).playOrigins).toEqual(["https://mainnet.tryownd.site", "https://ownd-mainnet.vercel.app"]);
    expect(() => loadConfig({ ...MAINNET_ENV, PLAY_ORIGIN: "https://mainnet.tryownd.site,http://localhost:43000" })).toThrow(/PLAY_ORIGIN must be https/);
    expect(() => loadConfig({ PLAY_ORIGIN: "https://tryownd.site,https://ownd-rose.vercel.app/" })).toThrow(/invalid environment: PLAY_ORIGIN: origin must be an exact/);
    expect(() => loadConfig({ PLAY_ORIGIN: "https://tryownd.site," })).toThrow(/invalid environment: PLAY_ORIGIN: empty entry/);
  });

  it("accepts a mainnet configuration and derives its network, rules and market rate", () => {
    const c = loadConfig(MAINNET_ENV);
    expect(c.network.id).toBe("mainnet");
    expect(c.network.invoiceCurrency).toBe("Fibb");
    expect(c.ckbRpcUrl).toBe("https://mainnet.ckb.dev/");
    expect(c.rules).toMatchObject({ rules: "mainnet", sponsor: false, deposit: true, maxPrice: ckb(880), channelFunding: ckb(1000) });
    // 1 cent = 0.01 / 0.00125 = 8 CKB
    expect(c.rate).toMatchObject({ kind: "market", shannonsPerCent: ckb(8), asOf: "2026-12-15" });
  });

  it("testnet keeps the demo rate and testnet rules unless mainnet rules are asked for", () => {
    expect(loadConfig({}).rules.rules).toBe("testnet");
    expect(loadConfig({}).rate.kind).toBe("demo");
    expect(loadConfig({ RULES: "mainnet" })).toMatchObject({ network: { id: "testnet" }, rules: { rules: "mainnet", sponsor: false } });
  });
});

describe("GET /api/network", () => {
  it("testnet: sponsor on, demo rate, admitting", async () => {
    t = await setup();
    const n = networkResponse.parse((await call(t, { method: "GET", url: "/api/network" })).json());
    expect(n).toMatchObject({ network: "testnet", rules: "testnet", sponsor: true, deposit: false, admitting: true, notice: null, watchtower: false, rate: { kind: "demo" } });
  });

  it("mainnet rules: no sponsor, deposit behind a passkey, admission follows the hub's free CKB", async () => {
    t = await setup({ env: { RULES: "mainnet" } });
    const hubArgs = "0x" + t.hub.pubkey.slice(2, 42);
    t.chain.balances.set(hubArgs, ckb(350)); // below the 300 CKB floor plus one 100 CKB acceptance
    const closed = networkResponse.parse((await call(t, { method: "GET", url: "/api/network" })).json());
    expect(closed).toMatchObject({ sponsor: false, deposit: true, passkeyBeforeDeposit: true, admitting: false });
    expect(closed.notice).toMatch(/paused while Ownd tops up/);

    t.chain.balances.set(hubArgs, ckb(5000));
    t.clock.advance(31_000); // past the 30 s cache
    expect(networkResponse.parse((await call(t, { method: "GET", url: "/api/network" })).json()).admitting).toBe(true);
  });

  it("stops admitting at the rules' player-channel cap", async () => {
    t = await setup({ env: { RULES: "mainnet" } });
    t.chain.balances.set("0x" + t.hub.pubkey.slice(2, 42), ckb(100_000));
    for (let i = 0; i < 20; i++) t.hub.addChannel((await newPlayer(t)).nodePubkey);
    const n = networkResponse.parse((await call(t, { method: "GET", url: "/api/network" })).json());
    expect(n.admitting).toBe(false);
    expect(n.notice).toMatch(/all the players it can take/);
  });

  it("a hub on another chain is never admitting", async () => {
    t = await setup();
    t.hub.chainHash = "0x92b197aa1fba0f63633922c61c92375c9c074a93e85963554f5499fe1450d0e5";
    const n = networkResponse.parse((await call(t, { method: "GET", url: "/api/network" })).json());
    expect(n.admitting).toBe(false);
  });
});

describe("mainnet rules guard money", () => {
  it("the sponsor never sends CKB", async () => {
    t = await setup({ env: { RULES: "mainnet" } });
    const p = await newPlayer(t);
    const res = await call(t, { method: "POST", url: "/api/sponsor", token: p.token });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ code: "sponsor_unavailable" });
    expect(t.chain.sent).toHaveLength(0);
  });

  it("caps game prices at the rules' maximum", async () => {
    t = await setup({ env: { RULES: "mainnet", USD_PER_CKB: "0.00125", USD_RATE_DATE: "2026-12-15" } });
    const signer = new ccc.SignerCkbPrivateKey(client, randomKey());
    const { nonce } = (await call(t, { method: "POST", url: "/api/dev/auth/nonce" })).json() as { nonce: string };
    const auth = devAuthResponse.parse(
      (await call(t, { method: "POST", url: "/api/dev/auth", payload: { nonce, address: await signer.getRecommendedAddress(), signature: await signer.signMessage(authMessage(nonce, "developer")) } })).json(),
    );
    const body = { title: "Pricey", slug: "pricey", blurb: "x", authorCredit: "Someone", licenceSpdx: "MIT", sourceUrl: null, permission: "granted", permissionStatement: "I made this game and I list it.", medianMinutes: 147, freeMinutes: 10, idleTimeoutS: 60 };
    // At 1 CKB = $0.00125 a cent is 8 CKB: $2.00 is 1,600 CKB, over the 880 CKB mainnet cap; $1.00 is 800 CKB.
    const over = await call(t, { method: "POST", url: "/api/dev/games", token: auth.token, payload: { ...body, priceCents: 200 } });
    expect(over.statusCode).toBe(400);
    expect(over.json().message).toBe("Price must be between $1 and $1.10 (800-880 CKB).");
    // $1.10 is exactly the cap: accepted, like the developer form.
    const top = await call(t, { method: "POST", url: "/api/dev/games", token: auth.token, payload: { ...body, slug: "pricey-top", priceCents: 110 } });
    expect(top.statusCode).toBe(200);
    const ok = await call(t, { method: "POST", url: "/api/dev/games", token: auth.token, payload: { ...body, priceCents: 100 } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().game.priceShannons).toBe(ckb(800).toString());
  });
});

describe("watchtower relay", () => {
  async function fakeWatchtower(): Promise<{ url: string; calls: Array<{ method: string; params: unknown }> }> {
    const calls: Array<{ method: string; params: unknown }> = [];
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const r = JSON.parse(body) as { id: unknown; method: string; params: unknown };
        calls.push({ method: r.method, params: r.params });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ jsonrpc: "2.0", id: r.id, result: null }));
      });
    });
    await new Promise<void>((r) => server!.listen(43076, "127.0.0.1", () => r()));
    return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}/`, calls };
  }

  async function relayUrl(p: TestPlayer): Promise<string> {
    const sig = await p.signer.signMessage(WATCHTOWER_MESSAGE);
    return `/api/watchtower/${sig.identity}/${sig.signature}`;
  }

  const rpc = (method: string, params: Record<string, unknown>) => ({ jsonrpc: "2.0", id: 7, method, params: [params] });
  const CH = "0x" + "c1".repeat(32);

  it("is off without a watchtower", async () => {
    t = await setup();
    const p = await newPlayer(t);
    expect((await call(t, { method: "POST", url: await relayUrl(p), payload: rpc("create_watch_channel", { channel_id: CH }) })).statusCode).toBe(404);
  });

  it("forwards a registered wallet's watch, and only its owner may update or remove it", async () => {
    const wt = await fakeWatchtower();
    t = await setup({ env: { WATCHTOWER_RPC_URL: wt.url } });
    const alice = await newPlayer(t);
    const mallory = await newPlayer(t);

    const created = await call(t, { method: "POST", url: await relayUrl(alice), payload: rpc("create_watch_channel", { channel_id: CH, local_settlement_key: "0x01" }) });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toEqual({ jsonrpc: "2.0", id: 7, result: null });
    expect(wt.calls).toEqual([{ method: "create_watch_channel", params: [{ channel_id: CH, local_settlement_key: "0x01" }] }]);

    for (const m of ["create_watch_channel", "update_revocation", "remove_watch_channel"]) {
      const res = await call(t, { method: "POST", url: await relayUrl(mallory), payload: rpc(m, { channel_id: CH }) });
      expect(res.json().error.message).toMatch(/another wallet/);
    }
    expect(wt.calls).toHaveLength(1);

    const batch = await call(t, {
      method: "POST",
      url: await relayUrl(alice),
      payload: [rpc("update_revocation", { channel_id: CH }), rpc("remove_watch_channel", { channel_id: CH })],
    });
    expect(batch.json()).toHaveLength(2);
    expect(wt.calls.map((c) => c.method)).toEqual(["create_watch_channel", "update_revocation", "remove_watch_channel"]);
  });

  it("refuses unknown wallets, forged credentials, other methods and channels nobody registered", async () => {
    const wt = await fakeWatchtower();
    t = await setup({ env: { WATCHTOWER_RPC_URL: wt.url } });
    const p = await newPlayer(t);
    const stranger = new ccc.SignerCkbPrivateKey(client, randomKey());
    const sig = await stranger.signMessage(WATCHTOWER_MESSAGE);
    expect((await call(t, { method: "POST", url: `/api/watchtower/${sig.identity}/${sig.signature}`, payload: rpc("create_watch_channel", { channel_id: CH }) })).statusCode).toBe(401);
    const real = await p.signer.signMessage(WATCHTOWER_MESSAGE);
    const forged = real.signature.slice(0, -2) + (real.signature.endsWith("00") ? "01" : "00");
    expect((await call(t, { method: "POST", url: `/api/watchtower/${real.identity}/${forged}`, payload: rpc("create_watch_channel", { channel_id: CH }) })).statusCode).toBe(401);
    const url = await relayUrl(p);
    expect((await call(t, { method: "POST", url, payload: rpc("list_channels", {}) })).json().error.message).toBe("method not allowed");
    expect((await call(t, { method: "POST", url, payload: rpc("update_revocation", { channel_id: CH }) })).json().error.message).toBe("unknown channel");
    // A channel the hub has with this wallet's node is accepted even without an earlier registration.
    const ch = t.hub.addChannel(p.nodePubkey);
    expect((await call(t, { method: "POST", url, payload: rpc("update_revocation", { channel_id: ch.channel_id }) })).json().result).toBeNull();
    expect(wt.calls.map((c) => c.method)).toEqual(["update_revocation"]);
  });
});

describe("watchtower relay over WebSocket (the in-page node's transport)", () => {
  it("authenticates before the upgrade and relays JSON-RPC in order", async () => {
    const calls: string[] = [];
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const r = JSON.parse(body) as { id: unknown; method: string };
        calls.push(r.method);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ jsonrpc: "2.0", id: r.id, result: null }));
      });
    });
    await new Promise<void>((r) => server!.listen(43076, "127.0.0.1", () => r()));
    t = await setup({ env: { WATCHTOWER_RPC_URL: "http://127.0.0.1:43076/" } });
    await t.app.listen({ port: 43079, host: "127.0.0.1" });
    const p = await newPlayer(t);
    const sig = await p.signer.signMessage(WATCHTOWER_MESSAGE);

    const refused = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:43079/api/watchtower/${sig.identity}/0x${"00".repeat(65)}`);
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.on("open", () => resolve(101));
    });
    expect(refused).toBe(401);

    const ws = new WebSocket(`ws://127.0.0.1:43079/api/watchtower/${sig.identity}/${sig.signature}`);
    await new Promise<void>((r) => ws.on("open", () => r()));
    const replies: Array<{ id: number; result?: unknown; error?: unknown }> = [];
    const got = new Promise<void>((resolve) =>
      ws.on("message", (d) => {
        replies.push(JSON.parse(d.toString()));
        if (replies.length === 3) resolve();
      }),
    );
    const CH = "0x" + "d2".repeat(32);
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "create_watch_channel", params: [{ channel_id: CH }] }));
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "update_revocation", params: [{ channel_id: CH }] }));
    ws.send("not json");
    await got;
    ws.close();
    expect(replies.slice(0, 2)).toEqual([
      { jsonrpc: "2.0", id: 1, result: null },
      { jsonrpc: "2.0", id: 2, result: null },
    ]);
    expect(replies[2]).toMatchObject({ error: { code: -32700 } });
    expect(calls).toEqual(["create_watch_channel", "update_revocation"]);
  });

  it("closes open relay sockets at shutdown instead of waiting for pages to leave, so a restart is quick", async () => {
    t = await setup({ env: { WATCHTOWER_RPC_URL: "http://127.0.0.1:43076/" } });
    await t.app.listen({ port: 43079, host: "127.0.0.1" });
    const p = await newPlayer(t);
    const sig = await p.signer.signMessage(WATCHTOWER_MESSAGE);
    const ws = new WebSocket(`ws://127.0.0.1:43079/api/watchtower/${sig.identity}/${sig.signature}`);
    await new Promise<void>((r) => ws.on("open", () => r()));
    const closed = new Promise<void>((r) => ws.on("close", () => r()));
    const started = Date.now();
    await t.app.close();
    expect(Date.now() - started).toBeLessThan(2_000);
    await closed;
  });
});
