/**
 * Pricing rules.
 * - Minutes to own M = round(0.75 x median playthrough T).
 * - The first F minutes are free; the remaining N = M - F minutes are paid.
 * - Paid minute k (1..N) costs floor(P*k/N) - floor(P*(k-1)/N), so the N charges sum to exactly P.
 * - Each charge is split into an invoice on the developer's node (about 90%) plus the hub's
 *   forwarding fee (about 10%), chosen so invoice + fee never exceeds the charge.
 */
import { centsToShannons, formatCkb, formatUsd, isDemoRate, shannonsToCents, type Shannons } from "./units";

export const PPM = 1_000_000n;

/** Hub forwarding fee on the hub-to-developer channel: 111111 ppm of the forwarded amount, which is 10% of what the player pays. */
export const OWND_FEE_PPM = 111_111n;

export const LIMITS = {
  priceCents: { min: 100, max: 500 },
  medianMinutes: { min: 20, max: 300 },
  freeMinutes: { min: 0, max: 30 },
  rateCentsPerMinute: { min: 0.5, max: 5 },
  idleTimeoutSeconds: { min: 30, max: 300 },
} as const;

export interface PriceInput {
  priceShannons: Shannons;
  medianMinutes: number;
  freeMinutes: number;
}

export interface PricePlan extends PriceInput {
  minutesToOwn: number;
  paidMinutes: number;
}

export function minutesToOwn(medianMinutes: number): number {
  return Math.round(0.75 * medianMinutes);
}

export function planPrice(input: PriceInput): PricePlan {
  const M = minutesToOwn(input.medianMinutes);
  return { ...input, minutesToOwn: M, paidMinutes: M - input.freeMinutes };
}

/** Average per-minute rate in shannons, rounded down (display and validation only; charges use minuteCharge). */
export function averageRate(plan: PricePlan): Shannons {
  if (plan.paidMinutes <= 0) return 0n;
  return plan.priceShannons / BigInt(plan.paidMinutes);
}

export function averageRateCents(plan: PricePlan): number {
  return shannonsToCents(averageRate(plan));
}

export interface PriceRange {
  min: Shannons;
  max: Shannons;
}

/**
 * The prices a deployment accepts: LIMITS.priceCents at the display rate, capped by the network's highest price
 * (`NetworkRules.maxPrice`). At 1 CKB = $0.00125 with mainnet's 880 CKB cap that is $1-1.10 (800-880 CKB).
 */
export function priceRange(maxPrice?: Shannons): PriceRange {
  const min = centsToShannons(LIMITS.priceCents.min);
  const top = centsToShannons(LIMITS.priceCents.max);
  return { min, max: maxPrice !== undefined && maxPrice < top ? maxPrice : top };
}

/** "$1", "$1.10": dollars without a zero cents part. */
export function dollarsShort(s: Shannons): string {
  const full = formatUsd(s);
  return full.endsWith(".00") ? full.slice(0, -3) : full;
}

/** "800-880 CKB". */
export function priceRangeCkb(r: PriceRange): string {
  return `${formatCkb(r.min).replace(/ CKB$/, "")}-${formatCkb(r.max)}`;
}

/** "between $1 and $5" at the demo rate; "between $1 and $1.10 (800-880 CKB)" at a market rate. */
export function priceRangeText(r: PriceRange): string {
  return `between ${dollarsShort(r.min)} and ${dollarsShort(r.max)}${isDemoRate() ? "" : ` (${priceRangeCkb(r)})`}`;
}

/**
 * Returns human-readable problems with a plan; empty when valid. With the network's `maxPrice` the price is checked
 * against the deployment's range (as the API does), not only against LIMITS.
 */
export function validatePlan(plan: PricePlan, maxPrice?: Shannons): string[] {
  const errors: string[] = [];
  const range = priceRange(maxPrice);
  if (plan.priceShannons < range.min || plan.priceShannons > range.max) errors.push(`Price must be ${priceRangeText(range)}.`);
  if (!Number.isInteger(plan.medianMinutes) || plan.medianMinutes < LIMITS.medianMinutes.min || plan.medianMinutes > LIMITS.medianMinutes.max)
    errors.push(`Typical playthrough must be ${LIMITS.medianMinutes.min}-${LIMITS.medianMinutes.max} minutes.`);
  if (!Number.isInteger(plan.freeMinutes) || plan.freeMinutes < LIMITS.freeMinutes.min || plan.freeMinutes > LIMITS.freeMinutes.max)
    errors.push(`Free minutes must be ${LIMITS.freeMinutes.min}-${LIMITS.freeMinutes.max}.`);
  if (plan.paidMinutes < 1) {
    errors.push("The free minutes must be fewer than the minutes to own.");
  } else {
    const rate = averageRateCents(plan);
    if (rate < LIMITS.rateCentsPerMinute.min || rate > LIMITS.rateCentsPerMinute.max)
      errors.push(
        `That works out to ${rate.toFixed(2)}c a minute; the rate must be ${LIMITS.rateCentsPerMinute.min}-${LIMITS.rateCentsPerMinute.max}c. Change the price or playthrough length.`,
      );
  }
  return errors;
}

/** Cumulative price of the first `count` paid minutes; exactly P when count = N. */
export function paidTotal(plan: PricePlan, count: number): Shannons {
  if (count <= 0) return 0n;
  const n = BigInt(plan.paidMinutes);
  const k = BigInt(Math.min(count, plan.paidMinutes));
  return (plan.priceShannons * k) / n;
}

/** Charge for paid minute k, 1-based. */
export function minuteCharge(plan: PricePlan, k: number): Shannons {
  if (!Number.isInteger(k) || k < 1 || k > plan.paidMinutes) throw new RangeError(`paid minute ${k} outside 1..${plan.paidMinutes}`);
  return paidTotal(plan, k) - paidTotal(plan, k - 1);
}

/** fnn's forwarding fee: ceil(amount * ppm / 1e6) (fiber-lib fee.rs calculate_fee_with_base at v0.10.1). */
export function forwardingFee(amount: Shannons, feePpm: bigint = OWND_FEE_PPM): Shannons {
  const scaled = amount * feePpm;
  return scaled / PPM + (scaled % PPM === 0n ? 0n : 1n);
}

export interface MinuteSplit {
  /** Invoice amount on the developer node: what the developer receives. */
  invoiceAmount: Shannons;
  /** Hub forwarding fee: what Ownd keeps. */
  fee: Shannons;
  /** What the player pays: invoiceAmount + fee, never more than the charge. */
  total: Shannons;
}

/** Largest invoice amount A with A + fee(A) <= charge. */
export function splitCharge(charge: Shannons, feePpm: bigint = OWND_FEE_PPM): MinuteSplit {
  if (charge <= 0n) throw new RangeError("charge must be positive");
  let a = (charge * PPM) / (PPM + feePpm);
  while (a + 1n + forwardingFee(a + 1n, feePpm) <= charge) a += 1n;
  while (a > 0n && a + forwardingFee(a, feePpm) > charge) a -= 1n;
  const fee = forwardingFee(a, feePpm);
  return { invoiceAmount: a, fee, total: a + fee };
}

/**
 * Payer's `max_fee_rate` for send_payment, in per-thousand units (fnn default 5).
 * The smallest integer that admits the hub fee, so a misconfigured hub charging more is refused.
 */
export function maxFeeRatePerThousand(feePpm: bigint = OWND_FEE_PPM): bigint {
  return (feePpm + 999n) / 1000n;
}

/** Payer-side cap on the route's TLC expiry: one day (fnn otherwise adds a random multi-day delay). */
export const TLC_EXPIRY_LIMIT_MS = 24n * 60n * 60n * 1000n;
/** Hop hints must carry at least the hub's 4-hour TLC expiry delta. */
export const MIN_HOP_TLC_EXPIRY_DELTA_MS = 4n * 60n * 60n * 1000n;

export interface Ownership {
  /** Free minutes played so far, fractional, capped at F. */
  freeMinutesPlayed: number;
  paidMinutes: number;
  /** 0..1, drawn as the outlined arc. */
  freeFraction: number;
  /** 0..1, filled only from payment-success callbacks. */
  paidFraction: number;
  /** Whole percent shown in the ring. */
  percent: number;
  owned: boolean;
}

export function ownership(plan: PricePlan, activeMs: number, minuteMs: number, paidMinutes: number): Ownership {
  const M = plan.minutesToOwn;
  const freeMinutesPlayed = Math.min(plan.freeMinutes, Math.max(0, activeMs) / minuteMs);
  const paid = Math.min(paidMinutes, plan.paidMinutes);
  const owned = paid >= plan.paidMinutes;
  const fraction = owned ? 1 : (freeMinutesPlayed + paid) / M;
  return {
    freeMinutesPlayed,
    paidMinutes: paid,
    freeFraction: freeMinutesPlayed / M,
    paidFraction: owned ? 1 - freeMinutesPlayed / M : paid / M,
    percent: owned ? 100 : Math.min(99, Math.floor(fraction * 100 + 1e-9)),
    owned,
  };
}

/** Demo profile: 300 CKB shown as $3.00, T = 147, M = 110, F = 10, rate 3 CKB. */
export const DEMO_PLAN: PricePlan = planPrice({ priceShannons: 300n * 100_000_000n, medianMinutes: 147, freeMinutes: 10 });
