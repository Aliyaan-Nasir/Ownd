/**
 * Free-minute credits: no minutes bank. Crash and report credits expire at the end of the
 * UTC day they were granted; a refund in kind (a minute paid twice) does not expire.
 * A credit covers the next minute that is due without a live invoice.
 */
import { and, count, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import type { Db } from "../db/client";
import * as s from "../db/schema";
import { utcDay } from "../lib/util";

export type CreditKind = "crash" | "report" | "refund";

export function endOfUtcDay(ms: number): Date {
  const d = new Date(ms);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
}

function usable(now: Date) {
  return and(isNull(s.creditGrants.usedAt), or(isNull(s.creditGrants.expiresAt), gt(s.creditGrants.expiresAt, now)));
}

export async function availableCredits(db: Db, playerId: string, gameId: string, now: number): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(s.creditGrants)
    .where(and(eq(s.creditGrants.playerId, playerId), eq(s.creditGrants.gameId, gameId), usable(new Date(now))));
  return Number(row?.n ?? 0);
}

export async function creditsByGame(db: Db, playerId: string, now: number): Promise<Map<string, number>> {
  const rows = await db
    .select({ gameId: s.creditGrants.gameId, n: count() })
    .from(s.creditGrants)
    .where(and(eq(s.creditGrants.playerId, playerId), usable(new Date(now))))
    .groupBy(s.creditGrants.gameId);
  return new Map(rows.map((r) => [r.gameId, Number(r.n)]));
}

export async function grantCredit(
  ctx: Ctx,
  db: Db,
  g: { playerId: string; gameId: string; kind: CreditKind; minute: number | null; sessionId: string | null },
): Promise<void> {
  const now = ctx.clock.now();
  await db.insert(s.creditGrants).values({
    playerId: g.playerId,
    gameId: g.gameId,
    kind: g.kind,
    day: utcDay(now),
    minute: g.minute,
    sessionId: g.sessionId,
    expiresAt: g.kind === "refund" ? null : endOfUtcDay(now),
    createdAt: new Date(now),
  });
}

export async function grantsToday(db: Db, playerId: string, gameId: string, kind: CreditKind, now: number): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(s.creditGrants)
    .where(and(eq(s.creditGrants.playerId, playerId), eq(s.creditGrants.gameId, gameId), eq(s.creditGrants.kind, kind), eq(s.creditGrants.day, utcDay(now))));
  return Number(row?.n ?? 0);
}

/** Marks the oldest usable credit used for `minute`; false when none is left. */
export async function consumeCredit(db: Db, playerId: string, gameId: string, minute: number, now: number): Promise<boolean> {
  const at = new Date(now);
  const used = await db
    .update(s.creditGrants)
    .set({ usedAt: at, usedMinute: minute })
    .where(
      eq(
        s.creditGrants.id,
        sql`(select ${s.creditGrants.id} from ${s.creditGrants} where ${and(
          eq(s.creditGrants.playerId, playerId),
          eq(s.creditGrants.gameId, gameId),
          usable(at),
        )} order by ${s.creditGrants.createdAt}, ${s.creditGrants.id} limit 1)`,
      ),
    )
    .returning({ id: s.creditGrants.id });
  return used.length > 0;
}
