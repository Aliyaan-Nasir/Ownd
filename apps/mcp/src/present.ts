/**
 * Turns API data into what an agent needs: money in dollars, CKB and exact shannons, and the cost of
 * owning a game. Every amount comes from the pricing functions in @ownd/core (bigint shannons); nothing here
 * re-implements pricing.
 */
import { z } from "zod";
import { moneyNote } from "./network";
import {
  averageRate,
  formatCkb,
  formatUsd,
  fromDecimal,
  minuteCharge,
  ownership,
  splitCharge,
  toDecimal,
  type Dashboard,
  type GamePublic,
  type PricePlan,
  type Shannons,
} from "@ownd/core";

export const moneySchema = z.object({
  usd: z.string().describe('Dollars at the deployment\'s display rate (testnet: 1 CKB shown as 1 cent), e.g. "$3.00" or "2.9c"'),
  ckb: z.string().describe('CKB on the deployment\'s network, e.g. "300 CKB"'),
  shannons: z.string().describe("Exact amount in shannons (1 CKB = 100,000,000 shannons), decimal string"),
});
export type Money = z.infer<typeof moneySchema>;

export function money(s: Shannons, opts: { centsBelowDollar?: boolean } = {}): Money {
  return { usd: formatUsd(s, opts), ckb: formatCkb(s), shannons: toDecimal(s) };
}

export const gameSchema = z.object({
  slug: z.string(),
  title: z.string(),
  blurb: z.string(),
  author: z.string().describe("Who made the game (credited author)"),
  developer: z.string().describe("Who lists it on Ownd and is paid for it"),
  licence: z.string().describe("SPDX licence of the game's code"),
  sourceUrl: z.string().nullable(),
  status: z.string().describe("live: open to new players"),
  price: moneySchema.describe("What owning the game costs in total, paid minute by minute"),
  ratePerMinute: moneySchema.describe("Average charge per paid minute (each minute differs by at most one shannon)"),
  freeMinutes: z.number().int().describe("Minutes of play that cost nothing"),
  paidMinutes: z.number().int().describe("Paid minutes until the game is owned"),
  minutesToOwn: z.number().int().describe("Total minutes of play (free + paid) until the game is owned"),
  typicalPlaythroughMinutes: z.number().int().describe("Median playthrough the developer declared; minutes to own is 75% of it"),
  playUrl: z.string().describe("Opens the game; the first minutes are free"),
  storeUrl: z.string().describe("The game's page"),
});
export type GameView = z.infer<typeof gameSchema>;

/** The game's own price plan, exactly as the API serves it. */
export function planOf(g: GamePublic): PricePlan {
  return {
    priceShannons: fromDecimal(g.priceShannons),
    medianMinutes: g.medianMinutes,
    freeMinutes: g.freeMinutes,
    minutesToOwn: g.minutesToOwn,
    paidMinutes: g.paidMinutes,
  };
}

export function gameView(g: GamePublic, siteUrl: string): GameView {
  const plan = planOf(g);
  return {
    slug: g.slug,
    title: g.title,
    blurb: g.blurb,
    author: g.authorCredit,
    developer: g.developerName,
    licence: g.licenceSpdx,
    sourceUrl: g.sourceUrl,
    status: g.status,
    price: money(plan.priceShannons),
    ratePerMinute: money(averageRate(plan), { centsBelowDollar: true }),
    freeMinutes: plan.freeMinutes,
    paidMinutes: plan.paidMinutes,
    minutesToOwn: plan.minutesToOwn,
    typicalPlaythroughMinutes: plan.medianMinutes,
    playUrl: `${siteUrl}/play/${g.slug}`,
    storeUrl: `${siteUrl}/g/${g.slug}`,
  };
}

export const costSchema = z.object({
  minutesAlreadyPlayed: z.number().int(),
  owned: z.boolean().describe("True when these minutes already reach the price"),
  percentOwned: z.number().int().describe('Progress as the play page shows it ("% owned")'),
  freeMinutesLeft: z.number().int(),
  paidMinutesSoFar: z.number().int(),
  paidSoFar: moneySchema,
  minutesLeftToOwn: z.number().int().describe("More minutes of play until owned (free minutes left included)"),
  paidMinutesLeft: z.number().int(),
  leftToPay: moneySchema.describe("What the remaining paid minutes cost together; never more than the price"),
  leftToPaySplit: z.object({
    developer: moneySchema.describe("Invoiced on the developer's Fiber node (about 90%)"),
    owndFee: moneySchema.describe("The hub's forwarding fee, Ownd's cut (about 10%)"),
  }),
  nextMinuteCharge: moneySchema.nullable().describe("The next paid minute's exact charge; null when nothing is left to pay"),
  price: moneySchema,
});
export type OwnershipCost = z.infer<typeof costSchema>;

/**
 * Cost of owning a game after `played` whole minutes of active play, at the game's current price.
 * The page pays one minute ahead, so the minute in progress is already paid; whole minutes avoid that ambiguity.
 */
export function ownershipCost(g: GamePublic, played: number): OwnershipCost {
  const plan = planOf(g);
  const paidSoFarMinutes = Math.min(Math.max(0, played - plan.freeMinutes), plan.paidMinutes);
  // What the player actually pays per minute: the developer's invoice plus the hub fee, never above the charge.
  let soFar = 0n;
  let leftTotal = 0n;
  let leftDev = 0n;
  let leftFee = 0n;
  for (let k = 1; k <= plan.paidMinutes; k++) {
    const split = splitCharge(minuteCharge(plan, k));
    if (k <= paidSoFarMinutes) {
      soFar += split.total;
      continue;
    }
    leftTotal += split.total;
    leftDev += split.invoiceAmount;
    leftFee += split.fee;
  }
  const own = ownership(plan, played * 60_000, 60_000, paidSoFarMinutes);
  const nextK = paidSoFarMinutes + 1;
  return {
    minutesAlreadyPlayed: played,
    owned: own.owned,
    percentOwned: own.percent,
    freeMinutesLeft: Math.max(0, plan.freeMinutes - played),
    paidMinutesSoFar: paidSoFarMinutes,
    paidSoFar: money(soFar),
    minutesLeftToOwn: Math.max(0, plan.minutesToOwn - played),
    paidMinutesLeft: plan.paidMinutes - paidSoFarMinutes,
    leftToPay: money(leftTotal),
    leftToPaySplit: { developer: money(leftDev), owndFee: money(leftFee) },
    nextMinuteCharge: nextK <= plan.paidMinutes ? money(minuteCharge(plan, nextK), { centsBelowDollar: true }) : null,
    price: money(plan.priceShannons),
  };
}

export function costSummary(g: GamePublic, c: OwnershipCost): string {
  if (c.owned) return `After ${c.minutesAlreadyPlayed} minutes of play, ${g.title} is owned: the ${c.paidMinutesSoFar} paid minutes reached its price of ${c.price.usd} (${c.price.ckb}) and billing has stopped.`;
  const free = c.freeMinutesLeft > 0 ? `${c.freeMinutesLeft} free minute${c.freeMinutesLeft === 1 ? "" : "s"} left, then ` : "";
  return `${g.title} after ${c.minutesAlreadyPlayed} minutes of play: ${c.percentOwned}% owned. ${c.minutesLeftToOwn} more minutes to own it (${free}${c.paidMinutesLeft} paid minutes), costing ${c.leftToPay.usd} (${c.leftToPay.ckb}) more. Paid so far: ${c.paidSoFar.usd}. ${moneyNote()}`;
}

/** Plain explanation of owning a game from zero minutes. */
export function ownershipExplanation(v: GameView): string {
  return [
    `${v.title} costs ${v.price.usd} (${v.price.ckb}) to own, and you never pay more than that.`,
    `The first ${v.freeMinutes} minutes are free.`,
    `After that the play page pays for each minute of active play, one minute ahead, over the Fiber Network: about ${v.ratePerMinute.usd} (${v.ratePerMinute.ckb}) a minute for ${v.paidMinutes} paid minutes.`,
    `After ${v.minutesToOwn} minutes of play in total the payments reach the price, billing stops for good, and the player's own key mints a Spore licence on CKB that anyone can verify.`,
    `About 90% of each minute goes to the developer and 10% to Ownd.`,
    `Pausing, going idle or switching tabs stops the meter, so only real play is paid.`,
    moneyNote(),
  ].join(" ");
}

export const dashboardViewSchema = z.object({
  game: z.object({ slug: z.string(), title: z.string(), price: moneySchema }),
  totals: z.object({
    minutesPlayed: z.number().int(),
    paidMinutes: z.number().int(),
    players: z.number().int(),
    payingPlayers: z.number().int(),
    pastFreeShare: z.number().describe("Share of players who played past the free minutes (0..1)"),
    owningShare: z.number().describe("Share of players who own the game (0..1)"),
    revenue: moneySchema.describe("What players paid in total"),
    owndFee: moneySchema,
    developerShare: moneySchema.describe("Revenue minus Ownd's fee"),
    revenuePer1000Minutes: moneySchema,
    adsBaselinePer1000Minutes: z.object({ lowUsd: z.string(), highUsd: z.string() }).describe("What ads would typically earn for the same play time"),
    owedToDeveloper: moneySchema.describe("Paid while the developer's node was offline, still to be forwarded"),
  }),
  dropOff: z.array(z.object({ minute: z.number().int(), players: z.number().int() })).describe("Retention curve: how many players reached at least this minute of play"),
  levels: z.array(z.object({ level: z.number().int(), players: z.number().int() })).describe("How many players reached at least this level (as the game reports levels)"),
  funnel: z.array(z.object({ arm: z.string(), stage: z.string(), visitors: z.number().int() })).describe("A/B test of the game page headline, by stage"),
  recentPayments: z.array(
    z.object({
      paymentHash: z.string(),
      minute: z.number().int(),
      toDeveloper: moneySchema,
      owndFee: moneySchema,
      arrivedAt: z.string().nullable().describe("When the developer's node settled it (ISO time)"),
    }),
  ),
  payout: z.object({ mode: z.string(), nodePubkey: z.string().nullable(), channelId: z.string().nullable() }),
});
export type DashboardView = z.infer<typeof dashboardViewSchema>;

const usdFromCents = (c: number) => `$${(c / 100).toFixed(2)}`;

export function dashboardView(d: Dashboard): DashboardView {
  const plan = planOf(d.game);
  const revenue = fromDecimal(d.totals.revenue);
  const fee = fromDecimal(d.totals.owndFee);
  return {
    game: { slug: d.game.slug, title: d.game.title, price: money(plan.priceShannons) },
    totals: {
      minutesPlayed: d.totals.minutes,
      paidMinutes: d.totals.paidMinutes,
      players: d.totals.players,
      payingPlayers: d.totals.payingPlayers,
      pastFreeShare: d.totals.pastFreeShare,
      owningShare: d.totals.owningShare,
      revenue: money(revenue, { centsBelowDollar: true }),
      owndFee: money(fee, { centsBelowDollar: true }),
      developerShare: money(revenue - fee, { centsBelowDollar: true }),
      revenuePer1000Minutes: money(fromDecimal(d.totals.revenuePer1000Minutes)),
      adsBaselinePer1000Minutes: { lowUsd: usdFromCents(d.totals.adsBaselinePer1000MinutesCents.low), highUsd: usdFromCents(d.totals.adsBaselinePer1000MinutesCents.high) },
      owedToDeveloper: money(fromDecimal(d.totals.owed), { centsBelowDollar: true }),
    },
    dropOff: d.dropOff,
    levels: d.levels,
    funnel: d.funnel,
    recentPayments: d.recentPayments.map((p) => ({
      paymentHash: p.paymentHash,
      minute: p.minute,
      toDeveloper: money(fromDecimal(p.invoiceAmount), { centsBelowDollar: true }),
      owndFee: money(fromDecimal(p.fee), { centsBelowDollar: true }),
      arrivedAt: p.arrivedAt === null ? null : new Date(p.arrivedAt).toISOString(),
    })),
    payout: d.payout,
  };
}
