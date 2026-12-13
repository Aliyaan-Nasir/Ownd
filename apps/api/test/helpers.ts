/**
 * Test harness: a migrated PGlite template cloned per test, the real Fiber gateway over a fake fnn
 * network, real CCC signatures from throwaway keys, a fake treasury/chain and a manual clock.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { ccc } from "@ckb-ccc/core";
import type { InjectOptions } from "fastify";
import {
  authMessage,
  canonicalEvidence,
  ckb,
  registerPlayerResponse,
  startSessionResponse,
  minuteResponse,
  type Evidence,
  type MinuteInvoice,
  type MinuteResponse,
} from "@ownd/core";
import { generatePlayTokenSeed, playTokenKeyFromSeed, type PlayTokenKey } from "@ownd/play-token";
import { buildApp } from "../src/app";
import { loadConfig } from "../src/config";
import { fromPglite, migratePgliteClient } from "../src/db/client";
import * as s from "../src/db/schema";
import type { BuildProcessor } from "../src/gateways/builds";
import { FakeChainGateway, testnetClient } from "../src/gateways/chain";
import { FakeFnnNetwork } from "../src/gateways/fake-fnn";
import { RpcFiberGateway } from "../src/gateways/fiber";
import { CccLicenceSigner } from "../src/gateways/licence-signer";
import { FakeSettlementGateway } from "../src/gateways/settlements";
import { ManualClock, newId } from "../src/lib/util";
import { availableCredits } from "../src/services/credits";

export const HUB_URL = "http://hub.test/";
export const DEV1_URL = "http://dev1.test/";
export const DEV2_URL = "http://dev2.test/";

let template: Promise<PGlite> | null = null;
async function freshDb(): Promise<PGlite> {
  template ??= (async () => {
    const pg = new PGlite();
    await migratePgliteClient(pg);
    return pg;
  })();
  return (await (await template).clone(false)) as PGlite;
}

export const client = testnetClient("http://127.0.0.1:9/");
export const randomKey = () => "0x" + randomBytes(32).toString("hex");

export class FakeBuilds implements BuildProcessor {
  readonly activated: Array<{ slug: string; buildId: string }> = [];
  failWith: string | null = null;
  /** Holds processBuild until released (to test concurrent uploads). */
  gate: Promise<void> | null = null;
  async processBuild(input: { zip: Buffer | string; gamesDir: string; slug: string }) {
    if (this.gate) await this.gate;
    if (this.failWith) throw Object.assign(new Error(this.failWith), { name: "BuildError" });
    const buildId = newId("bd");
    const bytes = typeof input.zip === "string" ? statSync(input.zip).size : input.zip.length;
    return {
      buildId,
      dir: join(input.gamesDir, input.slug, buildId),
      report: { files: 3, bytes, entry: "index.html", externalHosts: [], warnings: [], sha256: "ab".repeat(32) },
    };
  }
  activateBuild(_gamesDir: string, slug: string, buildId: string) {
    this.activated.push({ slug, buildId });
  }
}

export type T = Awaited<ReturnType<typeof setup>>;

export async function setup(opts: { env?: Record<string, string>; builds?: BuildProcessor | null; playTokenKey?: PlayTokenKey | null; invoiceCurrency?: "Fibt" | "Fibb" } = {}) {
  const clock = new ManualClock();
  const config = loadConfig({
    LOG_LEVEL: "silent",
    RATE_LIMIT: "false",
    DATABASE_URL: "memory:",
    HUB_RPC_URL: HUB_URL,
    HUB_PEER_ADDRESS: "/ip4/127.0.0.1/tcp/43010/ws/p2p/QmTestHub",
    GAMES_DIR: mkdtempSync(join(tmpdir(), "ownd-games-")),
    ...opts.env,
  });
  const net = new FakeFnnNetwork(clock);
  const hub = net.add(HUB_URL);
  const dev1 = net.add(DEV1_URL);
  const dev2 = net.add(DEV2_URL);
  hub.addChannel(dev1.pubkey);
  hub.addChannel(dev2.pubkey);
  const fiber = new RpcFiberGateway({ hubUrl: HUB_URL, fetch: net.fetch, sleep: async () => {}, now: () => clock.now(), ...(opts.invoiceCurrency ? { invoiceCurrency: opts.invoiceCurrency } : {}) });
  const chain = new FakeChainGateway(client);
  const licence = new CccLicenceSigner(client, randomKey());
  const builds = opts.builds === undefined ? new FakeBuilds() : opts.builds;
  // Play tokens are signed with a key made in memory, never one from keys/.
  const playTokenKey = opts.playTokenKey === undefined ? playTokenKeyFromSeed(generatePlayTokenSeed()) : opts.playTokenKey;
  const pg = await freshDb();
  const database = fromPglite(pg);
  const settlements = new FakeSettlementGateway();
  const { app, ctx, jobs } = await buildApp({ config, db: database.db, fiber, chain, licence, builds, clock, playTokenKey, settlements });
  return {
    app,
    ctx,
    jobs,
    db: database.db,
    clock,
    net,
    hub,
    dev1,
    dev2,
    chain,
    licence,
    fiber,
    builds,
    settlements,
    config,
    playTokenKey,
    close: async () => {
      await app.close();
      await pg.close();
    },
  };
}

export async function call(t: T, opts: InjectOptions & { token?: string }) {
  const { token, ...rest } = opts;
  const headers = { ...(rest.headers ?? {}), ...(token ? { authorization: `Bearer ${token}` } : {}) };
  return t.app.inject({ ...rest, headers });
}

export interface TestPlayer {
  signer: ccc.SignerCkbPrivateKey;
  nodePubkey: string;
  address: string;
  token: string;
  playerId: string;
  lockHash: string;
}

export async function newPlayer(t: T): Promise<TestPlayer> {
  const signer = new ccc.SignerCkbPrivateKey(client, randomKey());
  const address = await signer.getRecommendedAddress();
  const { nonce } = (await call(t, { method: "POST", url: "/api/auth/nonce" })).json() as { nonce: string };
  const signature = await signer.signMessage(authMessage(nonce, "player"));
  const nodePubkey = "03" + randomBytes(32).toString("hex");
  const res = await call(t, {
    method: "POST",
    url: "/api/players",
    payload: { nonce, ckbAddress: address, nodePubkey, signature, adultConfirmed: true },
  });
  if (res.statusCode !== 200) throw new Error(`register failed: ${res.body}`);
  const body = registerPlayerResponse.parse(res.json());
  return { signer, nodePubkey, address, token: body.token, playerId: body.playerId, lockHash: body.ckbLockHash };
}

export interface SeedGame {
  slug?: string;
  priceShannons?: bigint;
  medianMinutes?: number;
  freeMinutes?: number;
  devUrl?: string | null;
  devPubkey?: string | null;
  status?: string;
}

/** Inserts a developer and a live game directly (bypasses plan validation for tiny test plans). */
export async function seedGame(t: T, g: SeedGame = {}) {
  const at = new Date(t.clock.now());
  const devId = newId("dv");
  await t.db.insert(s.developers).values({
    id: devId,
    ckbLockHash: "0x" + randomBytes(32).toString("hex"),
    ckbAddress: "ckt1-test-" + devId,
    name: "Pilot Dev",
    payoutMode: "pilot_account",
    nodeRpcUrl: g.devUrl === undefined ? DEV1_URL : g.devUrl,
    nodePubkey: g.devPubkey === undefined ? null : g.devPubkey,
    createdAt: at,
  });
  const price = g.priceShannons ?? ckb(300);
  const median = g.medianMinutes ?? 147;
  const free = g.freeMinutes ?? 10;
  const minutesToOwn = Math.round(0.75 * median);
  const gameId = newId("gm");
  const slug = g.slug ?? "game-" + randomBytes(3).toString("hex");
  await t.db.insert(s.games).values({
    id: gameId,
    slug,
    developerId: devId,
    title: "Test Game " + slug,
    authorCredit: "Test Author",
    licenceSpdx: "MIT",
    permission: "granted",
    permissionStatement: "Written permission from the author.",
    priceShannons: price,
    medianMinutes: median,
    freeMinutes: free,
    minutesToOwn,
    paidMinutes: minutesToOwn - free,
    rateShannons: price / BigInt(Math.max(1, minutesToOwn - free)),
    idleTimeoutS: 60,
    status: g.status ?? "live",
    createdAt: at,
    updatedAt: at,
  });
  return { gameId, slug, developerId: devId };
}

export async function startSession(t: T, p: TestPlayer, slug: string, extra: { deviceId?: string; takeover?: boolean; arm?: "A" | "B"; headers?: Record<string, string> } = {}) {
  return call(t, {
    method: "POST",
    url: "/api/sessions",
    token: p.token,
    headers: extra.headers,
    payload: { slug, deviceId: extra.deviceId ?? "device-one", arm: extra.arm ?? "A", takeover: extra.takeover ?? false },
  });
}

export async function openSession(t: T, p: TestPlayer, slug: string, extra: Parameters<typeof startSession>[3] = {}) {
  const res = await startSession(t, p, slug, extra);
  if (res.statusCode !== 200) throw new Error(`session failed: ${res.body}`);
  return startSessionResponse.parse(res.json());
}

export async function evidence(
  t: T,
  p: TestPlayer,
  e: { sessionId: string; slug: string; minute: number; prev: string | null; activeS?: number; signer?: ccc.SignerCkbPrivateKey; level?: number | null },
) {
  const ev: Evidence = {
    v: 1,
    session: e.sessionId,
    game: e.slug,
    minute: e.minute,
    active_s: e.activeS ?? Math.round(((e.minute - 1) * t.config.minuteMs + t.config.minuteMs * 0.75) / 1000),
    last_input_at: t.clock.now() - 1000,
    level: e.level ?? null,
    prev_payment_hash: e.prev,
  };
  const signature = await (e.signer ?? p.signer).signMessage(canonicalEvidence(ev));
  return { evidence: ev, signature };
}

export async function minuteReq(
  t: T,
  p: TestPlayer,
  e: { sessionId: string; slug: string; minute: number; prev: string | null; activeS?: number; signer?: ccc.SignerCkbPrivateKey; level?: number | null },
) {
  const { evidence: ev, signature } = await evidence(t, p, e);
  return call(t, { method: "POST", url: "/api/minutes", token: p.token, payload: { sessionId: e.sessionId, minute: e.minute, evidence: ev, signature } });
}

export async function invoiceFor(t: T, p: TestPlayer, e: Parameters<typeof minuteReq>[2]): Promise<MinuteInvoice> {
  const res = await minuteReq(t, p, e);
  if (res.statusCode !== 200) throw new Error(`minute ${e.minute} failed: ${res.statusCode} ${res.body}`);
  const body = minuteResponse.parse(res.json()) as MinuteResponse;
  if (body.kind !== "invoice") throw new Error(`expected an invoice, got ${body.kind}`);
  return body;
}

/** Settles the invoice at its node (as if the player's payment arrived) and reports Success from the page. */
export async function pay(t: T, p: TestPlayer, inv: MinuteInvoice, opts: { report?: boolean } = {}) {
  const node = t.net.holderOf(inv.paymentHash);
  if (!node) throw new Error("no node holds that invoice");
  const preimage = node.pay(inv.paymentHash);
  if (opts.report === false) return preimage;
  const res = await call(t, { method: "POST", url: `/api/minutes/${inv.paymentHash}/result`, token: p.token, payload: { status: "Success", fee: inv.expectedFee, preimage, error: null } });
  if (res.statusCode !== 200) throw new Error(`result failed: ${res.body}`);
  return preimage;
}

/** Plays and pays minutes [from, to) for a session, returning the last payment hash. */
export async function payMinutes(t: T, p: TestPlayer, sessionId: string, slug: string, from: number, to: number, prev: string | null = null): Promise<string | null> {
  let last = prev;
  for (let m = from; m < to; m++) {
    const inv = await invoiceFor(t, p, { sessionId, slug, minute: m, prev: last });
    await pay(t, p, inv);
    last = inv.paymentHash;
  }
  return last;
}

export const ckbAmount = ckb;

/** Unused, unexpired free-minute credits of a player in a game. */
export function credits(t: T, playerId: string, gameId: string): Promise<number> {
  return availableCredits(t.db, playerId, gameId, t.clock.now());
}
