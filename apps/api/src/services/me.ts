/**
 * The signed-in player's own state: budget, progress per game, sponsor grant and passkey record.
 */
import { and, eq } from "drizzle-orm";
import { ckb, type MeResponse } from "@ownd/core";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { invalid, notFound } from "../lib/errors";
import { budgetFor } from "./budget";
import { creditsByGame } from "./credits";
import { progressDto, type PlayerRow } from "./plan";

/** Highest daily budget a player may set ($100 at the demo rate). */
export const MAX_DAILY_BUDGET = ckb(10_000);

export async function me(ctx: Ctx, player: PlayerRow): Promise<MeResponse> {
  const rows = await ctx.db
    .select({ progress: s.progress, game: s.games, licence: s.licences })
    .from(s.progress)
    .innerJoin(s.games, eq(s.games.id, s.progress.gameId))
    .leftJoin(s.licences, and(eq(s.licences.playerId, s.progress.playerId), eq(s.licences.gameId, s.progress.gameId)))
    .where(eq(s.progress.playerId, player.id))
    .orderBy(s.progress.updatedAt);
  const credits = await creditsByGame(ctx.db, player.id, ctx.clock.now());
  const [grant] = await ctx.db.select().from(s.sponsorGrants).where(eq(s.sponsorGrants.playerId, player.id));
  // A grant whose broadcast outcome is still unknown shows as sent: its funds are probably on the way.
  const sponsorStatus: "none" | "sent" | "confirmed" =
    !grant?.txHash || grant.status === "failed" || grant.status === "sending" ? "none" : grant.status === "confirmed" ? "confirmed" : "sent";
  return {
    playerId: player.id,
    ckbAddress: player.ckbAddress,
    nodePubkey: player.nodePubkey,
    budget: await budgetFor(ctx, player),
    progress: rows.map((r) => progressDto(r.progress, r.game, ctx.config.minuteMs, r.licence, credits.get(r.game.id) ?? 0)),
    sponsor: {
      status: sponsorStatus,
      txHash: sponsorStatus === "none" ? null : grant!.txHash,
      amount: sponsorStatus === "none" ? null : grant!.amount.toString(),
    },
    passkey: player.passkeyCredentialId && player.prfSalt ? { credentialId: player.passkeyCredentialId, prfSalt: player.prfSalt } : null,
  };
}

export async function setBudget(ctx: Ctx, player: PlayerRow, dailyLimit: bigint) {
  if (dailyLimit <= 0n || dailyLimit > MAX_DAILY_BUDGET) throw invalid("The daily budget must be more than 0 and at most $100.");
  const [row] = await ctx.db.update(s.players).set({ dailyBudget: dailyLimit }).where(eq(s.players.id, player.id)).returning();
  return { budget: await budgetFor(ctx, row!) };
}

/** The stored passkey salt and encrypted key backup for a credential id (wallet restore), or 404. */
export async function passkeyBackup(ctx: Ctx, credentialId: string): Promise<{ credentialId: string; prfSalt: string; encryptedBackup: string | null }> {
  const [row] = await ctx.db
    .select({ prfSalt: s.players.prfSalt, encryptedBackup: s.players.encryptedBackup })
    .from(s.players)
    .where(eq(s.players.passkeyCredentialId, credentialId))
    .limit(1);
  if (!row?.prfSalt) throw notFound("passkey");
  return { credentialId, prfSalt: row.prfSalt, encryptedBackup: row.encryptedBackup };
}

export async function recordPasskey(ctx: Ctx, player: PlayerRow, req: { credentialId: string; prfSalt: string; encryptedBackup: string | null }) {
  await ctx.db
    .update(s.players)
    .set({ passkeyCredentialId: req.credentialId, prfSalt: req.prfSalt, encryptedBackup: req.encryptedBackup })
    .where(eq(s.players.id, player.id));
  return { ok: true as const };
}
