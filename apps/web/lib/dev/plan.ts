/**
 * Live price preview for the developer form: what a price and playthrough length mean
 * for players, using core's own rules so the form, the API and the meter can never disagree.
 */
import {
  averageRate,
  averageRateCents,
  centsToShannons,
  dollarsShort,
  isDemoRate,
  planPrice,
  priceRange,
  priceRangeCkb,
  priceRangeText,
  shannonsToCents,
  splitCharge,
  validatePlan,
  type PricePlan,
  type Shannons,
} from "@ownd/core";
import { NETWORK_RULES } from "../env";

export interface PlanInput {
  priceCents: number;
  medianMinutes: number;
  freeMinutes: number;
}

export interface PlanPreview {
  plan: PricePlan | null;
  minutesToOwn: number;
  paidMinutes: number;
  /** Average per-minute rate in cents (what a player pays). */
  rateCents: number;
  /** About 90% of the rate: what arrives on the developer's node. */
  developerCents: number;
  feeCents: number;
  errors: string[];
}

/** `maxPrice` is the deployment's highest price (the API refuses anything above it). */
export function previewPlan(i: PlanInput, maxPrice: Shannons = NETWORK_RULES.maxPrice): PlanPreview {
  const valid = Number.isFinite(i.priceCents) && Number.isFinite(i.medianMinutes) && Number.isFinite(i.freeMinutes);
  if (!valid || i.priceCents <= 0 || i.medianMinutes <= 0) {
    return { plan: null, minutesToOwn: 0, paidMinutes: 0, rateCents: 0, developerCents: 0, feeCents: 0, errors: ["Enter a price and a typical playthrough length."] };
  }
  const plan = planPrice({ priceShannons: centsToShannons(i.priceCents), medianMinutes: Math.round(i.medianMinutes), freeMinutes: Math.round(i.freeMinutes) });
  const errors = validatePlan(plan, maxPrice);
  const rateCents = plan.paidMinutes > 0 ? averageRateCents(plan) : 0;
  let developerCents = 0;
  let feeCents = 0;
  if (plan.paidMinutes > 0 && rateCents > 0) {
    const split = splitCharge(averageRate(plan));
    developerCents = shannonsToCents(split.invoiceAmount);
    feeCents = shannonsToCents(split.fee);
  }
  return { plan, minutesToOwn: plan.minutesToOwn, paidMinutes: plan.paidMinutes, rateCents, developerCents, feeCents, errors };
}

export interface PriceBounds {
  /** Lowest and highest price in whole cents, as the form's dollar field holds them. */
  minCents: number;
  maxCents: number;
  /** Field hint: "$1-5"; at a market rate with the CKB too, "$1-1.10 (800-880 CKB)". */
  hint: string;
  /** "The price must be between $1 and $5." */
  error: string;
}

/** The prices this deployment accepts (core's LIMITS capped by the network's highest price), for the form. */
export function priceBounds(maxPrice: Shannons = NETWORK_RULES.maxPrice): PriceBounds {
  const r = priceRange(maxPrice);
  const minCents = Math.ceil(shannonsToCents(r.min) - 1e-9);
  let maxCents = Math.floor(shannonsToCents(r.max) + 1e-9);
  while (maxCents > minCents && centsToShannons(maxCents) > r.max) maxCents--;
  const ckb = isDemoRate() ? "" : ` (${priceRangeCkb(r)})`;
  return { minCents, maxCents, hint: `${dollarsShort(r.min)}-${dollarsShort(r.max).slice(1)}${ckb}`, error: `The price must be ${priceRangeText(r)}.` };
}

/** "3c", "2.4c", "0.5c". */
export function centsText(c: number): string {
  if (!Number.isFinite(c) || c <= 0) return "0c";
  const r = Math.round(c * 10) / 10;
  return `${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)}c`;
}

/** "$3.00" from cents. */
export function dollarsFromCents(c: number): string {
  return `$${(c / 100).toFixed(2)}`;
}

/** A URL-safe slug from a title, valid for SLUG_RE (lowercase DNS label, at most 40 chars). */
export function slugify(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}
