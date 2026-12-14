/**
 * Seed data for mock mode, plus helpers shared by MockApi and FakeWallet.
 * Elevator Saga and Cube Composer are the two real MIT games, listed with their authors' permission and
 * credit; Lantern Drift is fictional and shows a game whose developer listed it themselves. Nothing here
 * ships in a production build.
 */
import { averageRate, ckb, planPrice, toDecimal, type GamePublic, type Viewport } from "@ownd/core";

export interface SeedGame {
  slug: string;
  title: string;
  developerId: string;
  developerName: string;
  authorCredit: string;
  licenceSpdx: string;
  sourceUrl: string | null;
  permission: "granted" | "not_endorsed";
  blurb: string;
  priceCkb: number;
  medianMinutes: number;
  freeMinutes: number;
  idleTimeoutS: number;
  /** The real games' measured design sizes (each game.json under games/); Lantern Drift fills any screen. */
  viewport: Viewport | null;
}

export const SEED_GAMES: SeedGame[] = [
  {
    slug: "elevator-saga",
    title: "Elevator Saga",
    developerId: "dev_ownd_pilot",
    developerName: "Ownd pilot (Magnus Wolffelt's game)",
    authorCredit: "Magnus Wolffelt",
    licenceSpdx: "MIT",
    sourceUrl: "https://github.com/magwo/elevatorsaga",
    permission: "granted",
    blurb: "Program the lifts of a busy building in JavaScript. Every challenge asks you to move more people, faster, with fewer trips.",
    priceCkb: 300,
    medianMinutes: 147,
    freeMinutes: 10,
    idleTimeoutS: 60,
    viewport: { width: 1240, height: 500 },
  },
  {
    slug: "cube-composer",
    title: "Cube Composer",
    developerId: "dev_ownd_pilot",
    developerName: "Ownd pilot (David Peter's game)",
    authorCredit: "David Peter",
    licenceSpdx: "MIT",
    sourceUrl: "https://github.com/sharkdp/cube-composer",
    permission: "granted",
    blurb: "A puzzle about functions: chain small transformations on stacks of coloured cubes until they match the target.",
    priceCkb: 100,
    medianMinutes: 60,
    freeMinutes: 10,
    idleTimeoutS: 60,
    viewport: { width: 820, height: 816 },
  },
  {
    slug: "lantern-drift",
    title: "Lantern Drift",
    developerId: "dev_quiet_hollow",
    developerName: "Quiet Hollow",
    authorCredit: "Made by Mara Quill",
    licenceSpdx: "MIT",
    sourceUrl: null,
    permission: "granted",
    blurb: "Guide paper lanterns down a night river, gate by gate. Calm, short levels; a full run takes an evening or two.",
    priceCkb: 200,
    medianMinutes: 90,
    freeMinutes: 10,
    idleTimeoutS: 60,
    viewport: null,
  },
];

/** The developer the mock "demo wallet" signs in as: the pilot account that lists the two real games. */
export const DEMO_DEVELOPER = {
  id: "dev_ownd_pilot",
  name: "Ownd pilot",
  address: "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqfq7hj0jw5e2ytfs8dfx2xq0ul7lxq3fkqqnp4xv",
};


export const MOCK_HUB = {
  pubkey: "02" + "7a".repeat(32),
  peerAddress: "/dns4/hub.ownd.localhost/tcp/443/wss/p2p/QmOwndMockHub",
};

/** The mock games origin for a slug: a *.games.localhost host on the dev server's own port. */
export function mockGamesBase(): string {
  if (typeof window === "undefined") return "http://games.localhost:43080";
  const port = window.location.port ? `:${window.location.port}` : "";
  return `${window.location.protocol}//games.localhost${port}`;
}

export function mockGameOrigin(slug: string, gamesBase: string): string {
  const u = new URL(gamesBase);
  return `${u.protocol}//${slug}.${u.host}`;
}

export function seedToPublic(s: SeedGame, gamesBase: string, id = `g_${s.slug}`): GamePublic {
  const plan = planPrice({ priceShannons: ckb(s.priceCkb), medianMinutes: s.medianMinutes, freeMinutes: s.freeMinutes });
  const origin = mockGameOrigin(s.slug, gamesBase);
  return {
    id,
    slug: s.slug,
    title: s.title,
    developerName: s.developerName,
    authorCredit: s.authorCredit,
    licenceSpdx: s.licenceSpdx,
    sourceUrl: s.sourceUrl,
    permission: s.permission,
    coverUrl: `/covers/${s.slug}.svg`,
    blurb: s.blurb,
    priceShannons: toDecimal(plan.priceShannons),
    medianMinutes: plan.medianMinutes,
    freeMinutes: plan.freeMinutes,
    minutesToOwn: plan.minutesToOwn,
    paidMinutes: plan.paidMinutes,
    rateShannons: toDecimal(averageRate(plan)),
    idleTimeoutS: s.idleTimeoutS,
    priceVersion: 1,
    gameUrl: `${origin}/mock-game/${s.slug}`,
    gameOrigin: origin,
    viewport: s.viewport,
    status: "live",
  };
}

/** Mock invoices carry their amount so FakeWallet can debit the channel: fibt<shannons>n1<hash>. */
export function mockInvoice(amount: bigint, paymentHash: string): string {
  return `fibt${amount.toString()}n1${paymentHash.slice(2, 42)}`;
}

export function parseMockInvoice(invoice: string): bigint | null {
  const m = /^fibt(\d+)n1/.exec(invoice);
  return m?.[1] ? BigInt(m[1]) : null;
}

export function randomHash(): string {
  const a = new Uint8Array(32);
  crypto.getRandomValues(a);
  return "0x" + Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

export { seeded } from "../random";
