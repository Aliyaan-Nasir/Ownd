/**
 * Display helpers on top of core's units. Money is shown in dollars at the deployment's display rate (lib/env.ts:
 * testnet's labelled 1 CKB = 1 cent, or mainnet's market rate); progress is "% owned", never a ticking cents counter.
 */
import "./env"; // configures the display rate before any amount is formatted
import { averageRate, formatCkb, formatUsd, planPrice, type GamePublic, type PricePlan, type Shannons } from "@ownd/core";

/** "$3" for whole dollars, "$2.99" otherwise. */
export function priceShort(s: Shannons): string {
  const full = formatUsd(s);
  return full.endsWith(".00") ? full.slice(0, -3) : full;
}

/** Small amounts as cents ("36c"), larger ones as dollars ("$1.20"). */
export function money(s: Shannons): string {
  return formatUsd(s, { centsBelowDollar: true });
}

export { formatCkb };

/** CKB for display, rounded to `digits` decimals ("0.3 CKB" for 0.29999973); exact values go in titles. */
export function ckbShort(s: Shannons, digits = 2): string {
  const v = Number(s) / 1e8;
  const r = Math.round(v * 10 ** digits) / 10 ** digits;
  return `${r.toLocaleString("en-US", { maximumFractionDigits: digits })} CKB`;
}

/** "3c" for the average per-minute rate of a plan. */
export function rateText(rate: Shannons): string {
  return formatUsd(rate, { centsBelowDollar: true });
}

export function gamePlan(g: Pick<GamePublic, "priceShannons" | "medianMinutes" | "freeMinutes">, lockedPrice?: string | null): PricePlan {
  return planPrice({ priceShannons: BigInt(lockedPrice ?? g.priceShannons), medianMinutes: g.medianMinutes, freeMinutes: g.freeMinutes });
}

export function gameRate(g: Pick<GamePublic, "rateShannons" | "priceShannons" | "medianMinutes" | "freeMinutes">): Shannons {
  const fromApi = BigInt(g.rateShannons);
  return fromApi > 0n ? fromApi : averageRate(gamePlan(g));
}

/** "about 2 hours", "about 1.5 hours", "about 45 minutes". */
export function aboutDuration(minutes: number): string {
  if (minutes < 55) return `about ${Math.max(5, Math.round(minutes / 5) * 5)} minutes`;
  const halfHours = Math.round(minutes / 30) / 2;
  if (halfHours === 1) return "about an hour";
  return `about ${Number.isInteger(halfHours) ? halfHours.toFixed(0) : halfHours.toFixed(1)} hours`;
}

/** "By Magnus Wolffelt" for a bare name; credits that already read as a sentence are kept. */
export function creditLine(authorCredit: string): string {
  return /^(by|made by|original|created by|a game by)\b/i.test(authorCredit.trim()) ? authorCredit : `By ${authorCredit}`;
}

/** "0x12ab...cdef" */
export function shortHash(hash: string, head = 6, tail = 4): string {
  if (hash.length <= head + tail + 2) return hash;
  return `${hash.slice(0, head)}...${hash.slice(-tail)}`;
}

export function clockTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export interface ReceiptLineInput {
  minutesPlayed: number;
  paidMinutes: number;
  paidShannons: string;
  percentOwned: number;
  priceShannons: string;
}

/** "22 min played, 12 paid, 36c, 20% owned, never more than $3". */
export function receiptLine(r: ReceiptLineInput): string {
  const played = Math.max(0, Math.round(r.minutesPlayed));
  return `${played} min played, ${r.paidMinutes} paid, ${money(BigInt(r.paidShannons))}, ${r.percentOwned}% owned, never more than ${priceShort(BigInt(r.priceShannons))}`;
}

/** Whole-percent text for 0..1 shares on the dashboard. */
export function pct(share: number): string {
  if (!Number.isFinite(share)) return "0%";
  return `${Math.round(share * 100)}%`;
}
