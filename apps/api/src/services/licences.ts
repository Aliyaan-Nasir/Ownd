/**
 * Licences (compact form from spike 2). Once a player owns a game the backend signs the
 * compact licence with the Ownd licence key; the player's own wallet mints it as a Spore. The prepared
 * bytes are stored and returned identically on every call, because the confirmer later checks the
 * on-chain content byte for byte and the cell's lock against the player's lock.
 */
import { and, desc, eq } from "drizzle-orm";
import { LICENCE_CONTENT_TYPE, bare, encodeLicence, licenceDepositCkb, licenceMessage, type LicenceFields } from "@ownd/core";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { ApiError, invalid, notFound } from "../lib/errors";
import { newId } from "../lib/util";
import { loadProgress } from "./minutes";
import type { LicenceRow, PlayerRow } from "./plan";

/** A licence whose transaction is still unknown to the chain this long after confirm is marked failed. */
export const LICENCE_GIVE_UP_MS = 30 * 60_000;

async function gameBySlug(ctx: Ctx, slug: string) {
  const [game] = await ctx.db.select().from(s.games).where(eq(s.games.slug, slug));
  if (!game) throw notFound("game");
  return game;
}

async function prepared(ctx: Ctx, content: string) {
  let issuerPubkey: string;
  try {
    issuerPubkey = await ctx.licence.publicKey();
  } catch {
    throw new ApiError("internal", "The licence key is not configured.", 503);
  }
  return { content, contentType: LICENCE_CONTENT_TYPE, depositCkb: licenceDepositCkb(content), issuerPubkey };
}

export async function prepareLicence(ctx: Ctx, player: PlayerRow, slug: string) {
  const game = await gameBySlug(ctx, slug);
  const p = await loadProgress(ctx, player.id, game.id);
  if (!p?.ownedAt) throw new ApiError("invalid_request", "You don't own this game yet.", 409);
  return ctx.locks.run(`licence:${player.id}:${game.id}`, async () => {
    const [existing] = await ctx.db
      .select()
      .from(s.licences)
      .where(and(eq(s.licences.playerId, player.id), eq(s.licences.gameId, game.id)));
    if (existing) return prepared(ctx, existing.content);
    const [last] = await ctx.db
      .select({ hash: s.minutes.paymentHash })
      .from(s.minutes)
      .where(and(eq(s.minutes.playerId, player.id), eq(s.minutes.gameId, game.id), eq(s.minutes.kind, "paid"), eq(s.minutes.status, "paid")))
      .orderBy(desc(s.minutes.minuteIndex))
      .limit(1);
    const fields: LicenceFields = { v: 1, g: game.slug, p: bare(player.ckbLockHash), n: p.spentShannons.toString(), t: Math.floor(ctx.clock.now() / 1000) };
    let signature: string;
    try {
      signature = await ctx.licence.sign(licenceMessage(fields));
    } catch {
      throw new ApiError("internal", "The licence key is not configured.", 503);
    }
    const content = encodeLicence({ ...fields, s: bare(signature) });
    await ctx.db.insert(s.licences).values({
      id: newId("li"),
      playerId: player.id,
      gameId: game.id,
      content,
      signature,
      priceVersion: p.priceVersion,
      lastPaymentHash: last?.hash ?? null,
      totalPaid: p.spentShannons,
      status: "prepared",
      createdAt: new Date(ctx.clock.now()),
    });
    return prepared(ctx, content);
  });
}

/** Checks a pending licence on chain once; returns its new status. */
export async function checkLicence(ctx: Ctx, licence: LicenceRow, playerLockHash: string): Promise<string> {
  if (licence.status !== "pending" || !licence.sporeId || !licence.txHash) return licence.status;
  const at = new Date(ctx.clock.now());
  let spore;
  try {
    spore = await ctx.chain.findSpore(licence.sporeId);
  } catch (err) {
    ctx.log.warn({ err: (err as Error).message, licenceId: licence.id }, "spore lookup failed");
    return licence.status;
  }
  let status = licence.status;
  let failure: string | null = null;
  if (spore) {
    if (spore.lockHash !== playerLockHash) {
      status = "invalid";
      failure = "the Spore is not under the player's lock";
    } else if (spore.contentUtf8 !== licence.content) {
      status = "invalid";
      failure = "the Spore content differs from the prepared licence";
    } else status = "confirmed";
  } else {
    const tx = await ctx.chain.txStatus(licence.txHash).catch(() => "unknown" as const);
    if (tx === "rejected") {
      status = "failed";
      failure = "the mint transaction was rejected";
    } else if (tx === "unknown" && licence.confirmRequestedAt && ctx.clock.now() - licence.confirmRequestedAt.getTime() > LICENCE_GIVE_UP_MS) {
      status = "failed";
      failure = "the mint transaction never appeared on chain";
    }
  }
  if (status !== licence.status) {
    await ctx.db
      .update(s.licences)
      .set({ status, failure, confirmedAt: status === "confirmed" ? at : null })
      .where(and(eq(s.licences.id, licence.id), eq(s.licences.status, "pending")));
    ctx.log.info({ licenceId: licence.id, status, failure }, "licence checked");
  }
  return status;
}

export async function confirmLicence(ctx: Ctx, player: PlayerRow, slug: string, req: { txHash: string; sporeId: string }) {
  const game = await gameBySlug(ctx, slug);
  return ctx.locks.run(`licence:${player.id}:${game.id}`, async () => {
    const [licence] = await ctx.db
      .select()
      .from(s.licences)
      .where(and(eq(s.licences.playerId, player.id), eq(s.licences.gameId, game.id)));
    if (!licence) throw invalid("Prepare the licence before confirming it.");
    if (licence.status === "confirmed") {
      if (licence.sporeId !== req.sporeId) throw new ApiError("invalid_request", "This licence is already confirmed with another Spore.", 409);
      return { status: "confirmed" as const, sporeId: licence.sporeId!, txHash: licence.txHash! };
    }
    const [row] = await ctx.db
      .update(s.licences)
      .set({ txHash: req.txHash, sporeId: req.sporeId, status: "pending", failure: null, confirmRequestedAt: new Date(ctx.clock.now()) })
      .where(eq(s.licences.id, licence.id))
      .returning();
    const status = await checkLicence(ctx, row!, player.ckbLockHash);
    return { status: status === "confirmed" ? ("confirmed" as const) : ("pending" as const), sporeId: req.sporeId, txHash: req.txHash };
  });
}

export async function confirmLicences(ctx: Ctx): Promise<number> {
  const rows = await ctx.db
    .select({ licence: s.licences, lockHash: s.players.ckbLockHash })
    .from(s.licences)
    .innerJoin(s.players, eq(s.players.id, s.licences.playerId))
    .where(eq(s.licences.status, "pending"))
    .limit(100);
  for (const r of rows) await checkLicence(ctx, r.licence, r.lockHash);
  return rows.length;
}
