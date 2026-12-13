/**
 * Per-player plan math on top of @ownd/core pricing, plus row-to-DTO mappers.
 * A player's plan is snapshotted when they start a game; the cap only ever goes down.
 */
import {
  averageRate,
  gameOrigin,
  minuteCharge,
  ownership,
  paidTotal,
  planPrice,
  toDecimal,
  type GamePublic,
  type PricePlan,
  type ProgressDto,
} from "@ownd/core";
import type { Config } from "../config";
import type * as s from "../db/schema";

export type GameRow = typeof s.games.$inferSelect;
export type ProgressRow = typeof s.progress.$inferSelect;
export type PlayerRow = typeof s.players.$inferSelect;
export type DeveloperRow = typeof s.developers.$inferSelect;
export type SessionRow = typeof s.sessions.$inferSelect;
export type InvoiceRow = typeof s.invoices.$inferSelect;
export type MinuteRow = typeof s.minutes.$inferSelect;
export type LicenceRow = typeof s.licences.$inferSelect;

export function gamePlan(g: Pick<GameRow, "priceShannons" | "medianMinutes" | "freeMinutes">): PricePlan {
  return planPrice({ priceShannons: g.priceShannons, medianMinutes: g.medianMinutes, freeMinutes: g.freeMinutes });
}

export interface PlayerPlan {
  plan: PricePlan;
  cap: bigint;
  freeMinutes: number;
  /** Paid minutes until the cap is reached (fewer than plan.paidMinutes after a price drop). */
  paidMinutesToOwn: number;
  minutesToOwn: number;
}

/** Smallest k with paidTotal(plan, k) >= cap. */
export function paidMinutesForCap(plan: PricePlan, cap: bigint): number {
  if (cap >= plan.priceShannons) return plan.paidMinutes;
  let lo = 0;
  let hi = plan.paidMinutes;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (paidTotal(plan, mid) >= cap) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export function playerPlan(p: ProgressRow): PlayerPlan {
  const plan = planPrice({ priceShannons: p.planPriceShannons, medianMinutes: p.planMedianMinutes, freeMinutes: p.planFreeMinutes });
  const paidMinutesToOwn = Math.max(1, paidMinutesForCap(plan, p.capShannons));
  return { plan, cap: p.capShannons, freeMinutes: p.planFreeMinutes, paidMinutesToOwn, minutesToOwn: p.planFreeMinutes + paidMinutesToOwn };
}

/** Minutes the player may play: free + paid + credits used. */
export function coveredMinutes(p: ProgressRow): number {
  return p.planFreeMinutes + p.paidMinutes + p.creditsUsed;
}

/** Charge for the next paid minute: the locked per-minute charge, never past the cap. 0 when nothing is left. */
export function nextCharge(p: ProgressRow): bigint {
  const { plan, cap } = playerPlan(p);
  const remaining = cap - p.paidShannons;
  if (remaining <= 0n) return 0n;
  const k = p.paidMinutes + 1;
  if (k > plan.paidMinutes) return remaining;
  const c = minuteCharge(plan, k);
  return c < remaining ? c : remaining;
}

export function percentOwned(p: ProgressRow, minuteMs: number): number {
  if (p.ownedAt) return 100;
  const { plan, paidMinutesToOwn } = playerPlan(p);
  const view = { ...plan, paidMinutes: paidMinutesToOwn, minutesToOwn: p.planFreeMinutes + paidMinutesToOwn };
  return ownership(view, p.activeMs, minuteMs, p.paidMinutes).percent;
}

export function progressDto(p: ProgressRow, g: GameRow, minuteMs: number, licence: LicenceRow | null, creditsAvailable: number): ProgressDto {
  return {
    slug: g.slug,
    title: g.title,
    activeMs: p.activeMs,
    freeMinutesUsed: Math.min(p.planFreeMinutes, p.activeMs / minuteMs),
    paidMinutes: p.paidMinutes,
    paidShannons: toDecimal(p.paidShannons),
    creditsAvailable,
    creditsUsed: p.creditsUsed,
    lockedPriceShannons: p.lockedAt ? toDecimal(p.capShannons) : null,
    ownedAt: p.ownedAt ? p.ownedAt.getTime() : null,
    sporeId: licence?.status === "confirmed" ? licence.sporeId : null,
    licenceTxHash: licence?.status === "confirmed" ? licence.txHash : null,
    licenceStatus: licence?.status === "confirmed" ? "confirmed" : licence?.status === "pending" ? "pending" : licence?.status === "failed" || licence?.status === "invalid" ? "failed" : "none",
  };
}

export function gamePublic(g: GameRow, developerName: string, config: Pick<Config, "gamesBaseUrl">): GamePublic {
  const plan = gamePlan(g);
  const origin = gameOrigin(g.slug, config.gamesBaseUrl);
  return {
    id: g.id,
    slug: g.slug,
    title: g.title,
    developerName,
    authorCredit: g.authorCredit,
    licenceSpdx: g.licenceSpdx,
    sourceUrl: g.sourceUrl,
    permission: g.permission as GamePublic["permission"],
    coverUrl: g.coverUrl,
    blurb: g.blurb,
    priceShannons: toDecimal(g.priceShannons),
    medianMinutes: g.medianMinutes,
    freeMinutes: g.freeMinutes,
    minutesToOwn: plan.minutesToOwn,
    paidMinutes: plan.paidMinutes,
    rateShannons: toDecimal(averageRate(plan)),
    idleTimeoutS: g.idleTimeoutS,
    priceVersion: g.priceVersion,
    // Every build serves index.html at its root (a single wrapper folder in the zip is stripped), and the
    // game host redirects the origin root into the active build, so the zip-relative entry path is not used.
    gameUrl: `${origin}/`,
    gameOrigin: origin,
    viewport: g.viewportWidth !== null && g.viewportHeight !== null ? { width: g.viewportWidth, height: g.viewportHeight } : null,
    status: g.status as GamePublic["status"],
  };
}
