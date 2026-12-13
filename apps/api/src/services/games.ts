/**
 * Library listing and the developer's game management: create, price changes, builds and payout.
 */
import { and, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { buildReportSchema, centsToShannons, formatUsd, planPrice, averageRate, validatePlan, type BuildReport, type GamePublic, type Viewport } from "@ownd/core";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { normPubkey } from "../gateways/fiber";
import { ApiError, invalid, notFound, parse } from "../lib/errors";
import { newId } from "../lib/util";
import { addNotice } from "./budget";
import { retireQuietly } from "./minutes";
import { gamePublic, type DeveloperRow, type GameRow } from "./plan";
import { announceOwned, markOwned } from "./settle";

export async function publicGames(ctx: Ctx, where: { slug?: string; developerId?: string; liveOnly?: boolean }): Promise<GamePublic[]> {
  const conds = [];
  if (where.slug) conds.push(eq(s.games.slug, where.slug));
  if (where.developerId) conds.push(eq(s.games.developerId, where.developerId));
  if (where.liveOnly) conds.push(eq(s.games.status, "live"));
  const rows = await ctx.db
    .select({ game: s.games, devName: s.developers.name })
    .from(s.games)
    .innerJoin(s.developers, eq(s.developers.id, s.games.developerId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(s.games.createdAt);
  return rows.map((r) => gamePublic(r.game, r.devName ?? r.game.authorCredit, ctx.config));
}

export async function ownGame(ctx: Ctx, dev: DeveloperRow, gameId: string): Promise<GameRow> {
  const [game] = await ctx.db
    .select()
    .from(s.games)
    .where(and(eq(s.games.id, gameId), eq(s.games.developerId, dev.id)));
  if (!game) throw notFound("game");
  return game;
}

async function publicOne(ctx: Ctx, gameId: string): Promise<GamePublic> {
  const [row] = await ctx.db
    .select({ game: s.games, devName: s.developers.name })
    .from(s.games)
    .innerJoin(s.developers, eq(s.developers.id, s.games.developerId))
    .where(eq(s.games.id, gameId));
  return gamePublic(row!.game, row!.devName ?? row!.game.authorCredit, ctx.config);
}

function checkedPlan(ctx: Ctx, priceCents: number, medianMinutes: number, freeMinutes: number) {
  const plan = planPrice({ priceShannons: centsToShannons(priceCents), medianMinutes, freeMinutes });
  const errors = validatePlan(plan, ctx.config.rules.maxPrice);
  if (errors.length) throw invalid(errors.join(" "));
  return plan;
}

export async function createGame(
  ctx: Ctx,
  dev: DeveloperRow,
  req: {
    title: string;
    slug: string;
    blurb: string;
    authorCredit: string;
    licenceSpdx: string;
    sourceUrl: string | null;
    permission: "granted" | "not_endorsed";
    permissionStatement: string;
    priceCents: number;
    medianMinutes: number;
    freeMinutes: number;
    idleTimeoutS: number;
    viewport: Viewport | null;
  },
): Promise<GamePublic> {
  const plan = checkedPlan(ctx, req.priceCents, req.medianMinutes, req.freeMinutes);
  const at = new Date(ctx.clock.now());
  const id = newId("gm");
  const rows = await ctx.db
    .insert(s.games)
    .values({
      id,
      slug: req.slug,
      developerId: dev.id,
      title: req.title,
      blurb: req.blurb,
      authorCredit: req.authorCredit,
      licenceSpdx: req.licenceSpdx,
      sourceUrl: req.sourceUrl,
      permission: req.permission,
      permissionStatement: req.permissionStatement,
      priceShannons: plan.priceShannons,
      medianMinutes: plan.medianMinutes,
      freeMinutes: plan.freeMinutes,
      minutesToOwn: plan.minutesToOwn,
      paidMinutes: plan.paidMinutes,
      rateShannons: averageRate(plan),
      idleTimeoutS: req.idleTimeoutS,
      viewportWidth: req.viewport?.width ?? null,
      viewportHeight: req.viewport?.height ?? null,
      status: "draft",
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoNothing({ target: s.games.slug })
    .returning({ id: s.games.id });
  if (rows.length === 0) throw new ApiError("invalid_request", `The address ${req.slug} is taken; choose another.`, 409);
  return publicOne(ctx, id);
}

/** Listing settings that leave the price, the price version and every player's plan alone. */
export async function updateSettings(ctx: Ctx, dev: DeveloperRow, gameId: string, req: { viewport: Viewport | null }): Promise<GamePublic> {
  const game = await ownGame(ctx, dev, gameId);
  await ctx.db
    .update(s.games)
    .set({ viewportWidth: req.viewport?.width ?? null, viewportHeight: req.viewport?.height ?? null, updatedAt: new Date(ctx.clock.now()) })
    .where(eq(s.games.id, game.id));
  return publicOne(ctx, game.id);
}

/**
 * Price changes: an increase never applies to players who started (their plan is a
 * snapshot); a decrease lowers their cap and grants ownership at once if they already paid that much.
 * Players who have not paid a minute yet (nothing locked) take the whole new plan when its rate is not higher.
 */
export async function updatePrice(ctx: Ctx, dev: DeveloperRow, gameId: string, req: { priceCents: number; medianMinutes: number }): Promise<GamePublic> {
  const game = await ownGame(ctx, dev, gameId);
  const plan = checkedPlan(ctx, req.priceCents, req.medianMinutes, game.freeMinutes);
  const at = new Date(ctx.clock.now());
  await ctx.db
    .update(s.games)
    .set({
      priceShannons: plan.priceShannons,
      medianMinutes: plan.medianMinutes,
      minutesToOwn: plan.minutesToOwn,
      paidMinutes: plan.paidMinutes,
      rateShannons: averageRate(plan),
      priceVersion: sql`${s.games.priceVersion} + 1`,
      updatedAt: at,
    })
    .where(eq(s.games.id, game.id));

  if (plan.priceShannons < game.priceShannons) {
    const newCap = plan.priceShannons;
    const affected = await ctx.db
      .select({ playerId: s.progress.playerId })
      .from(s.progress)
      .where(and(eq(s.progress.gameId, game.id), gt(s.progress.capShannons, newCap), isNull(s.progress.ownedAt)));
    // Each cap changes under that player's minute lock, so no invoice is priced against the old cap meanwhile.
    for (const { playerId } of affected)
      await ctx.locks.run(`minute:${playerId}:${game.id}`, () => lowerCap(ctx, game, playerId, newCap, plan.medianMinutes));
  }
  return publicOne(ctx, game.id);
}

async function lowerCap(ctx: Ctx, game: GameRow, playerId: string, newCap: bigint, newMedian: number): Promise<void> {
  const at = new Date(ctx.clock.now());
  const [p] = await ctx.db
    .update(s.progress)
    .set({ capShannons: newCap, priceVersion: game.priceVersion + 1, updatedAt: at })
    .where(and(eq(s.progress.playerId, playerId), eq(s.progress.gameId, game.id), gt(s.progress.capShannons, newCap), isNull(s.progress.ownedAt)))
    .returning();
  if (!p) return;
  // Not paying yet (nothing locked): the whole new plan applies, unless its per-minute rate is higher.
  if (!p.lockedAt) {
    const mine = planPrice({ priceShannons: newCap, medianMinutes: newMedian, freeMinutes: p.planFreeMinutes });
    const before = planPrice({ priceShannons: p.planPriceShannons, medianMinutes: p.planMedianMinutes, freeMinutes: p.planFreeMinutes });
    if (mine.paidMinutes > 0 && averageRate(mine) <= averageRate(before))
      await ctx.db
        .update(s.progress)
        .set({ planPriceShannons: newCap, planMedianMinutes: mine.medianMinutes, planPaidMinutes: mine.paidMinutes })
        .where(and(eq(s.progress.playerId, playerId), eq(s.progress.gameId, game.id), isNull(s.progress.lockedAt)));
  }
  if (p.paidShannons >= newCap) {
    const owned = await ctx.db.transaction((tx) => markOwned(ctx, tx, playerId, game.id, "price_drop"));
    if (owned) await announceOwned(ctx, playerId, game.id);
  } else {
    await addNotice(ctx, ctx.db, playerId, "price_drop", `${game.title} dropped to ${formatUsd(newCap)}. You'll never pay more than that.`);
  }
  // An open invoice priced before the drop must not charge past the new cap. If it cannot be cancelled
  // now, the minute route refuses to hand it out again and retries the cancel first.
  const live = await ctx.db
    .select()
    .from(s.invoices)
    .where(and(eq(s.invoices.playerId, playerId), eq(s.invoices.gameId, game.id), inArray(s.invoices.status, [...s.LIVE_INVOICE_STATUSES])));
  for (const inv of live) if (p.paidShannons >= newCap || inv.charge > newCap - p.paidShannons) await retireQuietly(ctx, inv);
}

/** Developers may name nodes over https, or over http only on hosts the operator allows; never the hub. */
export function checkNodeUrl(config: Ctx["config"], raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalid("rpcUrl is not a URL");
  }
  const hostPort = (u: URL) => `${u.hostname}:${u.port || (u.protocol === "https:" ? "443" : "80")}`;
  if (hostPort(url) === hostPort(new URL(config.hubRpcUrl))) throw invalid("rpcUrl must be your own node, not Ownd's hub");
  if (url.username || url.password) throw invalid("put the node token in rpcToken, not in the URL");
  if (url.protocol === "https:") return url.toString();
  if (url.protocol === "http:" && config.allowedNodeHosts.includes(hostPort(url))) return url.toString();
  throw invalid("rpcUrl must use https (plain http only for operator-approved hosts)");
}

/**
 * Processes an uploaded zip (a path to the streamed temp file, or bytes) and activates it.
 * A game's first build goes to review; an operator approves it (`pnpm --filter @ownd/api admin approve <slug>`).
 */
export async function uploadBuild(ctx: Ctx, dev: DeveloperRow, gameId: string, zip: Buffer | string): Promise<{ buildId: string; report: BuildReport; game: GamePublic }> {
  const game = await ownGame(ctx, dev, gameId);
  if (!ctx.builds) throw new ApiError("internal", "Build uploads are not available yet.", 503);
  let processed;
  try {
    processed = await ctx.builds.processBuild({ zip, gamesDir: ctx.config.gamesDir, slug: game.slug });
  } catch (err) {
    // @ownd/builds throws BuildError, written for the developer; anything else is our failure.
    if ((err as Error).name === "BuildError") throw invalid(`The zip was rejected: ${(err as Error).message}`);
    throw err;
  }
  const report = parse(buildReportSchema, processed.report);
  const at = new Date(ctx.clock.now());
  await ctx.db.insert(s.builds).values({
    id: processed.buildId,
    gameId: game.id,
    path: processed.dir,
    sha256: report.sha256,
    bytes: report.bytes,
    files: report.files,
    entry: report.entry,
    externalHosts: report.externalHosts,
    warnings: report.warnings,
    createdAt: at,
  });
  await ctx.builds.activateBuild(ctx.config.gamesDir, game.slug, processed.buildId);
  await ctx.db
    .update(s.games)
    .set({ activeBuildId: processed.buildId, entryPath: report.entry, status: game.status === "draft" ? "review" : game.status, updatedAt: at })
    .where(eq(s.games.id, game.id));
  return { buildId: processed.buildId, report, game: await publicOne(ctx, game.id) };
}

export async function setPayout(
  ctx: Ctx,
  dev: DeveloperRow,
  req: { mode: "own_node"; nodePubkey: string; rpcUrl: string; rpcToken: string | null } | { mode: "pilot_account" },
): Promise<{ mode: "own_node" | "pilot_account"; nodePubkey: string | null; channelId: string | null }> {
  if (req.mode === "own_node") {
    const rpcUrl = checkNodeUrl(ctx.config, req.rpcUrl);
    const [row] = await ctx.db
      .update(s.developers)
      .set({ payoutMode: "own_node", nodePubkey: normPubkey(req.nodePubkey), nodeRpcUrl: rpcUrl, nodeToken: req.rpcToken, nodeOnline: true, nodeCheckedAt: null, hubChannelId: null })
      .where(eq(s.developers.id, dev.id))
      .returning();
    return { mode: "own_node", nodePubkey: row!.nodePubkey, channelId: row!.hubChannelId };
  }
  // Leaving one's own node: Ownd holds the share as a labelled pilot account until a node is set.
  const set =
    dev.payoutMode === "own_node"
      ? { payoutMode: "pilot_account", nodePubkey: null, nodeRpcUrl: null, nodeToken: null, hubChannelId: null }
      : { payoutMode: "pilot_account" };
  const [row] = await ctx.db.update(s.developers).set(set).where(eq(s.developers.id, dev.id)).returning();
  return { mode: "pilot_account", nodePubkey: row!.nodePubkey, channelId: row!.hubChannelId };
}

/** Reports from this many different paying players within 24 hours send a live game to review. */
export const REVIEW_REPORTS = 3;

export async function maybeSendToReview(ctx: Ctx, gameId: string): Promise<boolean> {
  const since = new Date(ctx.clock.now() - 24 * 3600_000);
  const [row] = await ctx.db
    .select({ n: sql<string>`count(distinct ${s.reports.playerId})` })
    .from(s.reports)
    .where(and(eq(s.reports.gameId, gameId), eq(s.reports.counts, true), gt(s.reports.createdAt, since)));
  if (Number(row?.n ?? 0) < REVIEW_REPORTS) return false;
  const rows = await ctx.db
    .update(s.games)
    .set({ status: "review", updatedAt: new Date(ctx.clock.now()) })
    .where(and(eq(s.games.id, gameId), eq(s.games.status, "live")))
    .returning({ id: s.games.id });
  if (rows.length) ctx.log.warn({ gameId }, "game sent to review after reports from paying players");
  return rows.length > 0;
}

/** Operator approval: a game in review (first upload or reports) goes live. */
export async function approveGame(ctx: Pick<Ctx, "db" | "clock"> & { log: { info(obj: object, msg?: string): void } }, gameId: string): Promise<boolean> {
  const rows = await ctx.db
    .update(s.games)
    .set({ status: "live", delistedAt: null, updatedAt: new Date(ctx.clock.now()) })
    .where(and(eq(s.games.id, gameId), eq(s.games.status, "review"), isNotNull(s.games.activeBuildId)))
    .returning({ id: s.games.id, slug: s.games.slug });
  if (rows.length) ctx.log.info({ gameId, slug: rows[0]!.slug }, "game approved");
  return rows.length > 0;
}

