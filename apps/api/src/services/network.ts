/**
 * The deployment's network, rules and admission state (GET /api/network).
 *
 * Admission is the mainnet guardrail that keeps players from depositing CKB the hub cannot serve: each player
 * channel the hub accepts locks 100 CKB of the hub's own, so new wallets are admitted only while the hub has
 * free on-chain CKB above the rules' floor and fewer player channels than the rules' cap. The answer is cached
 * for 30 s; a hub or chain that cannot be read means "not admitting".
 */
import { inArray } from "drizzle-orm";
import { toDecimal, type NetworkResponse } from "@ownd/core";
import type { Ctx } from "../context";
import * as s from "../db/schema";

/** One channel acceptance costs the hub this much (its reserve, Fiber v0.10.1 channel V2). */
const HUB_ACCEPT_COST = 100n * 100_000_000n;
const CACHE_MS = 30_000;

interface Admission {
  admitting: boolean;
  notice: string | null;
  at: number;
}

const cache = new WeakMap<Ctx, Admission>();

export async function admission(ctx: Ctx): Promise<Admission> {
  const now = ctx.clock.now();
  const hit = cache.get(ctx);
  if (hit && now - hit.at < CACHE_MS) return hit;
  const result = await computeAdmission(ctx).catch((err: unknown) => {
    ctx.log.warn({ err: (err as Error).message }, "admission check failed");
    return { admitting: false, notice: "Ownd cannot check its payment hub right now. Try again in a minute." };
  });
  const value = { ...result, at: now };
  cache.set(ctx, value);
  return value;
}

async function computeAdmission(ctx: Ctx): Promise<Omit<Admission, "at">> {
  const { rules } = ctx.config;
  const hub = await ctx.fiber.hubNode();
  if (hub.chainHash !== ctx.config.network.chainHash) {
    return { admitting: false, notice: "Ownd's payment hub is on another network. This is being fixed." };
  }
  const channels = await ctx.fiber.hubChannels();
  const open = channels.filter((c) => !/closed/i.test(c.state));
  const peers = [...new Set(open.map((c) => c.peerPubkey))];
  const registered = peers.length
    ? await ctx.db.select({ k: s.players.nodePubkey }).from(s.players).where(inArray(s.players.nodePubkey, peers))
    : [];
  const playerChannels = open.filter((c) => registered.some((r) => r.k === c.peerPubkey)).length;
  if (playerChannels >= rules.maxPlayerChannels) {
    return { admitting: false, notice: "This deployment has all the players it can take for now. Try again later." };
  }
  if (rules.rules === "mainnet") {
    if (!hub.lock) return { admitting: false, notice: "Ownd cannot check its payment hub right now. Try again in a minute." };
    const free = await ctx.chain.lockBalance(hub.lock);
    if (free < rules.hubFloor + HUB_ACCEPT_COST) {
      return { admitting: false, notice: "New wallets are paused while Ownd tops up its payment hub. Nothing has been charged." };
    }
  }
  return { admitting: true, notice: null };
}

export async function networkInfo(ctx: Ctx): Promise<NetworkResponse> {
  const { network, rules, rate } = ctx.config;
  const a = await admission(ctx);
  return {
    network: network.id,
    rules: rules.rules,
    sponsor: rules.sponsor,
    deposit: rules.deposit,
    passkeyBeforeDeposit: rules.passkeyBeforeDeposit,
    channelFunding: toDecimal(rules.channelFunding),
    channelNeed: toDecimal(rules.channelNeed),
    suggestedDeposit: toDecimal(rules.suggestedDeposit),
    maxPrice: toDecimal(rules.maxPrice),
    rate: { kind: rate.kind, usdPerCkb: rate.usdPerCkb, asOf: rate.asOf },
    admitting: a.admitting,
    notice: a.notice,
    watchtower: ctx.config.watchtowerRpcUrl !== null,
  };
}
