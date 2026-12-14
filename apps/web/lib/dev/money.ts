import { shannonsToCents } from "@ownd/core";

/** "17,104.5 CKB", "2.7 CKB": CKB rounded to at most two decimals for dashboards (exact values live in tables and receipts). */
export function ckbRounded(shannons: bigint): string {
  const v = Number(shannons) / 1e8;
  return `${v.toLocaleString("en-US", { maximumFractionDigits: 2 })} CKB`;
}

/** Counts on developer pages, always written out in full: "11,412", "9,977". */
export function count(n: number): string {
  return n.toLocaleString("en-US");
}

export interface RevenueVsAds {
  /** Revenue per 1,000 minutes in dollars, at the deployment's display rate. */
  owndDollars: number;
  adsLow: number;
  adsHigh: number;
  /** How many times the top of the ads range the revenue is; 0 when there is nothing to compare. */
  times: number;
}

/** Revenue per 1,000 minutes (shannons) beside the ads baseline (US cents, a real-world figure). */
export function revenueVsAds(per1000: bigint, adsCents: { low: number; high: number }): RevenueVsAds {
  const owndDollars = shannonsToCents(per1000) / 100;
  const adsLow = adsCents.low / 100;
  const adsHigh = adsCents.high / 100;
  return { owndDollars, adsLow, adsHigh, times: adsHigh > 0 && owndDollars > 0 ? owndDollars / adsHigh : 0 };
}
