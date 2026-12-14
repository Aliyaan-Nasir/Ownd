import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { ccc } from "@ckb-ccc/core";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authMessage, buildUploadResponse, ckb, dashboardSchema, devAuthResponse, devGameResponse, gamesResponse, payoutResponse, splitCharge } from "@ownd/core";
import * as s from "../src/db/schema";
import { loadBuildProcessor } from "../src/gateways/builds";
import { approveGame } from "../src/services/games";
import { call, client, DEV1_URL, FakeBuilds, HUB_URL, invoiceFor, newPlayer, openSession, pay, payMinutes, randomKey, setup, startSession, type T } from "./helpers";

let t: T;
beforeEach(async () => {
  t = await setup();
});
afterEach(async () => t.close());

async function devSignIn(): Promise<{ token: string; developerId: string }> {
  const signer = new ccc.SignerCkbPrivateKey(client, randomKey());
  const { nonce } = (await call(t, { method: "POST", url: "/api/dev/auth/nonce" })).json() as { nonce: string };
  const res = await call(t, {
    method: "POST",
    url: "/api/dev/auth",
    payload: { nonce, address: await signer.getRecommendedAddress(), signature: await signer.signMessage(authMessage(nonce, "developer")) },
  });
  const body = devAuthResponse.parse(res.json());
  return { token: body.token, developerId: body.developerId };
}

const gameBody = (over: Record<string, unknown> = {}) => ({
  title: "Cube Composer",
  slug: "cube-composer",
  blurb: "A puzzle about functions.",
  authorCredit: "David Peter",
  licenceSpdx: "MIT",
  sourceUrl: "https://github.com/sharkdp/cube-composer",
  permission: "not_endorsed",
  permissionStatement: "Listed under the MIT licence with credit; not endorsed by the author.",
  priceCents: 300,
  medianMinutes: 147,
  freeMinutes: 10,
  idleTimeoutS: 60,
  ...over,
});

/** Minimal zip writer (stored entries only) for upload tests. */
function storedZip(items: Array<{ name: string; data: string }>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const item of items) {
    const name = Buffer.from(item.name);
    const data = Buffer.from(item.data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE((3 << 8) | 30, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

function multipart(zip: Buffer) {
  const boundary = "----ownd" + randomBytes(8).toString("hex");
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="game.zip"\r\nContent-Type: application/zip\r\n\r\n`),
    zip,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload, headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

async function createLiveGame(token: string, over: Record<string, unknown> = {}) {
  const created = devGameResponse.parse((await call(t, { method: "POST", url: "/api/dev/games", token, payload: gameBody(over) })).json());
  const up = await call(t, { method: "POST", url: `/api/dev/games/${created.game.id}/builds`, token, ...multipart(Buffer.from("PK\u0003\u0004 fake zip")) });
  expect(up.statusCode).toBe(200);
  expect(await approveGame(t.ctx, created.game.id)).toBe(true);
  // Route this developer's minutes to the pilot node dev1.
  const [game] = await t.db.select().from(s.games).where(eq(s.games.id, created.game.id));
  await t.db.update(s.developers).set({ nodeRpcUrl: DEV1_URL }).where(eq(s.developers.id, game!.developerId));
  return created.game;
}

describe("developer games", () => {
  it("creates a draft game with the suggested rate and readable plan errors", async () => {
    const { token } = await devSignIn();
    const res = await call(t, { method: "POST", url: "/api/dev/games", token, payload: gameBody() });
    expect(res.statusCode).toBe(200);
    const { game } = devGameResponse.parse(res.json());
    expect(game).toMatchObject({ slug: "cube-composer", status: "draft", priceShannons: ckb(300).toString(), minutesToOwn: 110, rateShannons: ckb(3).toString() });

    const taken = await call(t, { method: "POST", url: "/api/dev/games", token, payload: gameBody() });
    expect(taken.statusCode).toBe(409);
    const tooFast = await call(t, { method: "POST", url: "/api/dev/games", token, payload: gameBody({ slug: "too-fast", priceCents: 100, medianMinutes: 20 }) });
    expect(tooFast.statusCode).toBe(400);
    expect(tooFast.json().message).toMatch(/c a minute; the rate must be 0.5-5c/);
    const shortTitle = await call(t, { method: "POST", url: "/api/dev/games", token, payload: gameBody({ slug: "short", title: "x" }) });
    expect(shortTitle.statusCode).toBe(400);
    expect(shortTitle.json().code).toBe("invalid_request");
  });

  it("lists only the developer's own games", async () => {
    const a = await devSignIn();
    const b = await devSignIn();
    await call(t, { method: "POST", url: "/api/dev/games", token: a.token, payload: gameBody() });
    expect(gamesResponse.parse((await call(t, { method: "GET", url: "/api/dev/games", token: a.token })).json()).games).toHaveLength(1);
    expect((await call(t, { method: "GET", url: "/api/dev/games", token: b.token })).json().games).toHaveLength(0);
  });

  it("uploads a build through the build processor; the first build waits for operator approval", async () => {
    const { token } = await devSignIn();
    const { game } = devGameResponse.parse((await call(t, { method: "POST", url: "/api/dev/games", token, payload: gameBody() })).json());
    expect(await approveGame(t.ctx, game.id)).toBe(false); // no build yet
    const zip = Buffer.from("PK\u0003\u0004 a zip");
    const res = await call(t, { method: "POST", url: `/api/dev/games/${game.id}/builds`, token, ...multipart(zip) });
    expect(res.statusCode).toBe(200);
    const body = buildUploadResponse.parse(res.json());
    expect(body.report.bytes).toBe(zip.length);
    expect(body.game.status).toBe("review");
    expect(gamesResponse.parse((await call(t, { method: "GET", url: "/api/games" })).json()).games).toHaveLength(0);
    expect((t.builds as FakeBuilds).activated).toEqual([{ slug: "cube-composer", buildId: body.buildId }]);
    const [row] = await t.db.select().from(s.builds);
    expect(row).toMatchObject({ id: body.buildId, gameId: game.id, entry: "index.html" });
    expect(await approveGame(t.ctx, game.id)).toBe(true);
    expect((await call(t, { method: "GET", url: "/api/games" })).json().games.map((g: { slug: string }) => g.slug)).toEqual(["cube-composer"]);
    // A later build of a live game stays live.
    const again = buildUploadResponse.parse((await call(t, { method: "POST", url: `/api/dev/games/${game.id}/builds`, token, ...multipart(zip) })).json());
    expect(again.game.status).toBe("live");

    (t.builds as FakeBuilds).failWith = "index.html is missing";
    const rejected = await call(t, { method: "POST", url: `/api/dev/games/${game.id}/builds`, token, ...multipart(zip) });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json().message).toMatch(/index.html is missing/);
    const notMultipart = await call(t, { method: "POST", url: `/api/dev/games/${game.id}/builds`, token, payload: { zip: "x" } });
    expect(notMultipart.statusCode).toBe(400);
    const other = await devSignIn();
    expect((await call(t, { method: "POST", url: `/api/dev/games/${game.id}/builds`, token: other.token, ...multipart(zip) })).statusCode).toBe(404);
  });

  it("processes a real zip with @ownd/builds and activates it for the game host", async () => {
    await t.close();
    const builds = await loadBuildProcessor("@ownd/builds", { info: () => {}, warn: () => {} });
    expect(builds).not.toBeNull();
    t = await setup({ builds });
    const { token } = await devSignIn();
    const { game } = devGameResponse.parse((await call(t, { method: "POST", url: "/api/dev/games", token, payload: gameBody() })).json());
    const page = "<!doctype html><html><head><title>Cube</title></head><body><script src=\"game.js\"></script></body></html>";
    const zip = storedZip([
      { name: "index.html", data: page },
      { name: "game.js", data: "console.log('hi')" },
    ]);
    const res = await call(t, { method: "POST", url: `/api/dev/games/${game.id}/builds`, token, ...multipart(zip) });
    expect(res.statusCode).toBe(200);
    const body = buildUploadResponse.parse(res.json());
    expect(body.report).toMatchObject({ entry: "index.html", externalHosts: [] });
    const current = JSON.parse(readFileSync(join(t.config.gamesDir, "cube-composer", "current.json"), "utf8"));
    expect(current.buildId).toBe(body.buildId);
    expect(readFileSync(join(t.config.gamesDir, "cube-composer", body.buildId, "index.html"), "utf8")).toContain("<script");

    const bad = await call(t, { method: "POST", url: `/api/dev/games/${game.id}/builds`, token, ...multipart(storedZip([{ name: "../evil.html", data: "x" }])) });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/^The zip was rejected/);
  });

  it("allows one upload per developer at a time and streams with the size limit", async () => {
    const { token } = await devSignIn();
    const { game } = devGameResponse.parse((await call(t, { method: "POST", url: "/api/dev/games", token, payload: gameBody() })).json());
    const builds = t.builds as FakeBuilds;
    let release!: () => void;
    builds.gate = new Promise((r) => (release = r));
    const first = call(t, { method: "POST", url: `/api/dev/games/${game.id}/builds`, token, ...multipart(Buffer.from("zip one")) });
    await new Promise((r) => setTimeout(r, 50));
    const second = await call(t, { method: "POST", url: `/api/dev/games/${game.id}/builds`, token, ...multipart(Buffer.from("zip two")) });
    expect(second.statusCode).toBe(429);
    expect(second.json().code).toBe("rate_limited");
    release();
    expect((await first).statusCode).toBe(200);
    builds.gate = null;
    expect((await call(t, { method: "POST", url: `/api/dev/games/${game.id}/builds`, token, ...multipart(Buffer.from("zip three")) })).statusCode).toBe(200);

    await t.close();
    t = await setup({ env: { MAX_UPLOAD_MB: "1" } });
    const dev2 = await devSignIn();
    const { game: g2 } = devGameResponse.parse((await call(t, { method: "POST", url: "/api/dev/games", token: dev2.token, payload: gameBody() })).json());
    const big = await call(t, { method: "POST", url: `/api/dev/games/${g2.id}/builds`, token: dev2.token, ...multipart(Buffer.alloc(1_600_000, 7)) });
    expect(big.statusCode).toBe(413);
    expect((t.builds as FakeBuilds).activated).toHaveLength(0);
  });

  it("answers 500, not 400, when the build processor fails for its own reasons", async () => {
    const { token } = await devSignIn();
    const { game } = devGameResponse.parse((await call(t, { method: "POST", url: "/api/dev/games", token, payload: gameBody() })).json());
    (t.builds as FakeBuilds).processBuild = async () => {
      throw new Error("disk full");
    };
    const res = await call(t, { method: "POST", url: `/api/dev/games/${game.id}/builds`, token, ...multipart(Buffer.from("zip")) });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ code: "internal", message: expect.any(String) });
  });

  it("answers 503 for uploads until the build package is available", async () => {
    await t.close();
    t = await setup({ builds: null });
    const { token } = await devSignIn();
    const { game } = devGameResponse.parse((await call(t, { method: "POST", url: "/api/dev/games", token, payload: gameBody() })).json());
    const res = await call(t, { method: "POST", url: `/api/dev/games/${game.id}/builds`, token, ...multipart(Buffer.from("zip")) });
    expect(res.statusCode).toBe(503);
  });

  it("sets the payout to the developer's own node or a pilot account", async () => {
    const { token, developerId } = await devSignIn();
    const pubkey = "02" + "ab".repeat(32);
    const own = await call(t, { method: "PUT", url: "/api/dev/payout", token, payload: { mode: "own_node", nodePubkey: pubkey, rpcUrl: "http://127.0.0.1:43021/", rpcToken: "biscuit-token" } });
    expect(payoutResponse.parse(own.json()).payout).toEqual({ mode: "own_node", nodePubkey: pubkey, channelId: null });
    const [dev] = await t.db.select().from(s.developers).where(eq(s.developers.id, developerId));
    expect(dev).toMatchObject({ nodeRpcUrl: "http://127.0.0.1:43021/", nodeToken: "biscuit-token" });
    expect(own.body).not.toContain("biscuit-token");
    const pilot = await call(t, { method: "PUT", url: "/api/dev/payout", token, payload: { mode: "pilot_account" } });
    expect(pilot.json().payout).toEqual({ mode: "pilot_account", nodePubkey: null, channelId: null });
    const bad = await call(t, { method: "PUT", url: "/api/dev/payout", token, payload: { mode: "own_node", nodePubkey: "nope", rpcUrl: "x", rpcToken: null } });
    expect(bad.statusCode).toBe(400);
  });

  it("accepts node RPC URLs over https or on operator-approved hosts only, never the hub", async () => {
    const { token } = await devSignIn();
    const put = (rpcUrl: string) => call(t, { method: "PUT", url: "/api/dev/payout", token, payload: { mode: "own_node", nodePubkey: "03" + "cd".repeat(32), rpcUrl, rpcToken: null } });
    expect((await put("https://node.example.org/rpc")).statusCode).toBe(200);
    expect((await put("http://127.0.0.1:43031")).statusCode).toBe(200);
    for (const url of ["http://10.0.0.5:8227", "http://127.0.0.1:43011", "http://169.254.169.254/latest", "https://user:pw@node.example.org", HUB_URL, "ftp://node.example.org"])
      expect((await put(url)).statusCode, url).toBe(400);
    await t.close();
    t = await setup({ env: { ALLOWED_NODE_HOSTS: "hub.test:80,127.0.0.1:43021" } });
    const dev = await devSignIn();
    const hub = await call(t, { method: "PUT", url: "/api/dev/payout", token: dev.token, payload: { mode: "own_node", nodePubkey: "03" + "cd".repeat(32), rpcUrl: HUB_URL, rpcToken: null } });
    expect(hub.statusCode).toBe(400);
    expect(hub.json().message).toMatch(/not Ownd's hub/);
  });
});

describe("price changes", () => {
  it("never applies an increase to players who started; new players get the new price", async () => {
    const { token } = await devSignIn();
    const game = await createLiveGame(token);
    const early = await newPlayer(t);
    const s1 = await openSession(t, early, game.slug);
    const up = await call(t, { method: "PUT", url: `/api/dev/games/${game.id}/price`, token, payload: { priceCents: 500, medianMinutes: 147 } });
    expect(up.json().game).toMatchObject({ priceShannons: ckb(500).toString(), priceVersion: 2 });
    const inv = await invoiceFor(t, early, { sessionId: s1.sessionId, slug: game.slug, minute: 10, prev: null });
    expect(BigInt(inv.total)).toBeLessThanOrEqual(ckb(3));
    expect(BigInt(inv.total)).toBeGreaterThan(ckb(3) - 100n);
    const late = await newPlayer(t);
    const s2 = await openSession(t, late, game.slug, { deviceId: "late-device" });
    const inv2 = await invoiceFor(t, late, { sessionId: s2.sessionId, slug: game.slug, minute: 10, prev: null });
    expect(BigInt(inv2.total)).toBeGreaterThan(ckb(5) - 100n);
  });

  it("lowers the cap of started players on a decrease and cancels an invoice priced past it", async () => {
    const { token } = await devSignIn();
    const game = await createLiveGame(token);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, game.slug);
    const last = await payMinutes(t, p, ses.sessionId, game.slug, 10, 12);
    // Leave the player 1 CKB below the new cap, with a 3 CKB invoice already open.
    await t.db.update(s.progress).set({ paidShannons: ckb(99) }).where(eq(s.progress.playerId, p.playerId));
    const open = await invoiceFor(t, p, { sessionId: ses.sessionId, slug: game.slug, minute: 12, prev: last });
    const down = await call(t, { method: "PUT", url: `/api/dev/games/${game.id}/price`, token, payload: { priceCents: 100, medianMinutes: 147 } });
    expect(down.statusCode).toBe(200);
    expect(t.dev1.invoiceStatus(open.paymentHash)).toBe("Cancelled");
    const next = await openSession(t, p, game.slug);
    expect(next.progress.lockedPriceShannons).toBe(ckb(100).toString());
    const remainder = await invoiceFor(t, p, { sessionId: next.sessionId, slug: game.slug, minute: 12, prev: last });
    expect(remainder.total).toBe(splitCharge(ckb(1), 111_111n).total.toString());
    await pay(t, p, remainder);
    const [prog] = await t.db.select().from(s.progress).where(eq(s.progress.playerId, p.playerId));
    expect(prog!.ownedAt).not.toBeNull();
    expect(prog!.paidShannons).toBe(ckb(100));
  });

  it("grants ownership at once when a decrease puts the price below what the player paid", async () => {
    const { token } = await devSignIn();
    const game = await createLiveGame(token);
    const p = await newPlayer(t);
    await openSession(t, p, game.slug);
    await t.db.update(s.progress).set({ paidShannons: ckb(150), paidMinutes: 50 }).where(eq(s.progress.playerId, p.playerId));
    await call(t, { method: "PUT", url: `/api/dev/games/${game.id}/price`, token, payload: { priceCents: 100, medianMinutes: 147 } });
    const next = await openSession(t, p, game.slug);
    expect(next.priceDropNotice).toBe(true);
    expect(next.progress.ownedAt).not.toBeNull();
    const hb = await call(t, {
      method: "POST",
      url: `/api/sessions/${next.sessionId}/heartbeat`,
      token: p.token,
      payload: { activeMs: 0, minute: 0, lastInputAt: t.clock.now(), level: null, paused: [] },
    });
    expect(hb.json().notices).toEqual([{ kind: "price_drop", message: expect.stringMatching(/you own/) }]);
    const [prog] = await t.db
      .select()
      .from(s.progress)
      .where(and(eq(s.progress.playerId, p.playerId)));
    expect(prog!.ownedVia).toBe("price_drop");
  });

  it("gives players who have not paid a minute yet the whole lower plan", async () => {
    const { token } = await devSignIn();
    const game = await createLiveGame(token);
    const p = await newPlayer(t);
    await openSession(t, p, game.slug);
    await call(t, { method: "PUT", url: `/api/dev/games/${game.id}/price`, token, payload: { priceCents: 200, medianMinutes: 147 } });
    const ses = await openSession(t, p, game.slug);
    expect(ses.meter.paidMinutesToOwn).toBe(100);
    const inv = await invoiceFor(t, p, { sessionId: ses.sessionId, slug: game.slug, minute: 10, prev: null });
    expect(BigInt(inv.total)).toBeLessThanOrEqual(ckb(2));
    expect(BigInt(inv.total)).toBeGreaterThan(ckb(2) - 100n);
    const [prog] = await t.db.select().from(s.progress).where(eq(s.progress.playerId, p.playerId));
    expect(prog).toMatchObject({ priceVersion: 2, capShannons: ckb(200), planPriceShannons: ckb(200) });
  });

  it("validates the new plan and the owner", async () => {
    const { token } = await devSignIn();
    const game = await createLiveGame(token);
    const bad = await call(t, { method: "PUT", url: `/api/dev/games/${game.id}/price`, token, payload: { priceCents: 100, medianMinutes: 20 } });
    expect(bad.statusCode).toBe(400);
    const other = await devSignIn();
    expect((await call(t, { method: "PUT", url: `/api/dev/games/${game.id}/price`, token: other.token, payload: { priceCents: 200, medianMinutes: 147 } })).statusCode).toBe(404);
  });
});

describe("design viewport", () => {
  it("stores the design size given at creation and shows it on the public listing", async () => {
    const { token } = await devSignIn();
    const res = await call(t, { method: "POST", url: "/api/dev/games", token, payload: gameBody({ viewport: { width: 820, height: 788 } }) });
    expect(res.statusCode).toBe(200);
    const { game } = devGameResponse.parse(res.json());
    expect(game.viewport).toEqual({ width: 820, height: 788 });
    await t.db.update(s.games).set({ status: "live" }).where(eq(s.games.id, game.id));
    const listed = gamesResponse.parse((await call(t, { method: "GET", url: "/api/games" })).json()).games.find((g) => g.id === game.id);
    expect(listed?.viewport).toEqual({ width: 820, height: 788 });
    const page = await call(t, { method: "GET", url: `/api/games/${game.slug}` });
    expect(page.json().game.viewport).toEqual({ width: 820, height: 788 });
  });

  it("defaults to filling any screen", async () => {
    const { token } = await devSignIn();
    const { game } = devGameResponse.parse((await call(t, { method: "POST", url: "/api/dev/games", token, payload: gameBody() })).json());
    expect(game.viewport).toBeNull();
    const [row] = await t.db.select().from(s.games).where(eq(s.games.id, game.id));
    expect(row).toMatchObject({ viewportWidth: null, viewportHeight: null });
  });

  it("rejects sizes outside 320-2560 x 240-1600 and half-given sizes", async () => {
    const { token } = await devSignIn();
    for (const [i, viewport] of [{ width: 319, height: 600 }, { width: 2561, height: 600 }, { width: 800, height: 239 }, { width: 800, height: 1601 }, { width: 800.5, height: 600 }, { width: 800 }].entries()) {
      const res = await call(t, { method: "POST", url: "/api/dev/games", token, payload: gameBody({ slug: `bad-${i}`, viewport }) });
      expect(res.statusCode, JSON.stringify(viewport)).toBe(400);
      expect(res.json().code).toBe("invalid_request");
    }
    const edge = await call(t, { method: "POST", url: "/api/dev/games", token, payload: gameBody({ slug: "edge", viewport: { width: 320, height: 1600 } }) });
    expect(edge.statusCode).toBe(200);
  });

  it("changes through the settings route without touching the price version or players' plans", async () => {
    const { token } = await devSignIn();
    const game = await createLiveGame(token);
    const p = await newPlayer(t);
    await startSession(t, p, game.slug);
    const [before] = await t.db.select().from(s.progress).where(eq(s.progress.gameId, game.id));

    const set = await call(t, { method: "PUT", url: `/api/dev/games/${game.id}/settings`, token, payload: { viewport: { width: 1240, height: 500 } } });
    expect(set.statusCode).toBe(200);
    expect(devGameResponse.parse(set.json()).game).toMatchObject({ viewport: { width: 1240, height: 500 }, priceVersion: 1, priceShannons: game.priceShannons });
    const [after] = await t.db.select().from(s.progress).where(eq(s.progress.gameId, game.id));
    expect(after).toEqual(before);

    const cleared = await call(t, { method: "PUT", url: `/api/dev/games/${game.id}/settings`, token, payload: { viewport: null } });
    expect(devGameResponse.parse(cleared.json()).game).toMatchObject({ viewport: null, priceVersion: 1 });

    expect((await call(t, { method: "PUT", url: `/api/dev/games/${game.id}/settings`, token, payload: { viewport: { width: 100, height: 100 } } })).statusCode).toBe(400);
    expect((await call(t, { method: "PUT", url: `/api/dev/games/${game.id}/settings`, token, payload: {} })).statusCode).toBe(400);
    const other = await devSignIn();
    expect((await call(t, { method: "PUT", url: `/api/dev/games/${game.id}/settings`, token: other.token, payload: { viewport: null } })).statusCode).toBe(404);
  });

  it("refuses a half-set viewport in the database", async () => {
    const { token } = await devSignIn();
    const game = await createLiveGame(token);
    await expect(t.db.update(s.games).set({ viewportWidth: 800 }).where(eq(s.games.id, game.id))).rejects.toThrow();
  });
});

describe("dashboard", () => {
  it("reports minutes, players, revenue, drop-off, funnel and arriving payments", async () => {
    const { token } = await devSignIn();
    const game = await createLiveGame(token);
    const payer = await newPlayer(t);
    const headers = { "x-visitor-id": "visitor-payer01" };
    const ses = await openSession(t, payer, game.slug, { headers, arm: "B" });
    await call(t, { method: "POST", url: `/api/sessions/${ses.sessionId}/heartbeat`, token: payer.token, payload: { activeMs: 12 * 60_000, minute: 11, lastInputAt: t.clock.now(), level: 2, paused: [] } });
    await payMinutes(t, payer, ses.sessionId, game.slug, 10, 12);
    await call(t, { method: "POST", url: `/api/sessions/${ses.sessionId}/heartbeat`, token: payer.token, payload: { activeMs: 12 * 60_000, minute: 11, lastInputAt: t.clock.now(), level: 2, paused: [] } });
    await t.jobs.run("minuteConfirmer");
    const browser = await newPlayer(t);
    const s2 = await openSession(t, browser, game.slug, { deviceId: "browser-dev" });
    await call(t, { method: "POST", url: `/api/sessions/${s2.sessionId}/heartbeat`, token: browser.token, payload: { activeMs: 5 * 60_000, minute: 4, lastInputAt: t.clock.now(), level: 1, paused: [] } });

    const res = await call(t, { method: "GET", url: `/api/dev/games/${game.id}/dashboard`, token });
    expect(res.statusCode).toBe(200);
    const d = dashboardSchema.parse(res.json());
    const split = splitCharge(ckb(3), 111_111n);
    expect(d.totals).toMatchObject({
      minutes: 17,
      paidMinutes: 2,
      players: 2,
      payingPlayers: 1,
      pastFreeShare: 0.5,
      owningShare: 0,
      revenue: (2n * split.invoiceAmount).toString(),
      owndFee: (2n * split.fee).toString(),
      revenuePer1000Minutes: ((2n * split.invoiceAmount * 1000n) / 17n).toString(),
      adsBaselinePer1000MinutesCents: { low: 100, high: 300 },
      owed: "0",
    });
    expect(d.dropOff).toHaveLength(12);
    expect(d.dropOff[0]).toEqual({ minute: 1, players: 2 });
    expect(d.dropOff[11]).toEqual({ minute: 12, players: 1 });
    expect(d.levels).toEqual([
      { level: 1, players: 2 },
      { level: 2, players: 1 },
    ]);
    expect(d.funnel).toHaveLength(14);
    expect(d.funnel.find((f) => f.arm === "B" && f.stage === "first_paid_minute")!.visitors).toBe(1);
    expect(d.funnel.find((f) => f.arm === "B" && f.stage === "paid_minutes")!.visitors).toBe(1);
    expect(d.recentPayments).toHaveLength(2);
    expect(d.recentPayments.every((r) => r.arrivedAt !== null)).toBe(true);
    expect(d.payout.mode).toBe("pilot_account");

    const other = await devSignIn();
    expect((await call(t, { method: "GET", url: `/api/dev/games/${game.id}/dashboard`, token: other.token })).statusCode).toBe(404);
  });
});
