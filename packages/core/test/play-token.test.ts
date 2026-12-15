import { describe, expect, it } from "vitest";
import { base64urlEncode, parseClaims, utf8 } from "@ownd/play-token/web";
import {
  coveredMinutes,
  initMeter,
  isRunning,
  meterConfig,
  parseGameMessage,
  parseParentMessage,
  playTokenClaimsSchema,
  playTokenResponse,
  step,
  SHIM_PROTOCOL,
  PLAY_TOKEN_MAX_CHARS,
  type MeterEvent,
  type MeterState,
} from "../src";

const MIN = 60_000;
const P = SHIM_PROTOCOL;

const claims = {
  v: 1,
  iss: "ownd",
  kid: "0123456789abcdef",
  net: "testnet",
  game: "dot-board",
  sub: "q2l4Zk1hS0p2bXJ0cGxh",
  sid: "se_abcDEF123-_x",
  state: "paid",
  paidUntil: 1_800_000_050_000,
  iat: 1_800_000_000_000,
  exp: 1_800_000_030_000,
};

describe("play token claims: the verifier's hand-written check agrees with the zod schema", () => {
  const cases: unknown[] = [
    claims,
    { ...claims, state: "owned", paidUntil: null },
    { ...claims, state: "free" },
    { ...claims, extra: 1 },
    { ...claims, v: 2 },
    { ...claims, v: "1" },
    { ...claims, iss: "x".repeat(33) },
    { ...claims, kid: "0123456789ABCDEF" },
    { ...claims, kid: "0123" },
    { ...claims, net: "" },
    { ...claims, net: "Main Net" },
    { ...claims, game: "Bad" },
    { ...claims, game: "a".repeat(41) },
    { ...claims, sub: "" },
    { ...claims, sub: "a".repeat(65) },
    { ...claims, sub: "a+b" },
    { ...claims, sid: "se.1" },
    { ...claims, state: "trial" },
    { ...claims, paidUntil: -1 },
    { ...claims, paidUntil: 1.5 },
    { ...claims, paidUntil: undefined },
    { ...claims, iat: Number.MAX_SAFE_INTEGER + 2 },
    { ...claims, exp: claims.iat - 1 },
    { ...claims, exp: claims.iat },
    { ...claims, exp: "soon" },
    [],
    null,
    "claims",
  ];
  it.each(cases.map((c, i) => [i, c]))("case %i", (_i, input) => {
    const ours = parseClaims(input);
    const zod = playTokenClaimsSchema.safeParse(input);
    expect(ours !== null && ours !== "unsupported_version").toBe(zod.success);
    if (zod.success) expect(ours).toEqual(zod.data);
  });
});

describe("play token messages", () => {
  const token = `${base64urlEncode(utf8(JSON.stringify(claims)))}.${"A".repeat(86)}`;

  it("carries a token or null from the page to the game", () => {
    expect(parseParentMessage({ proto: P, type: "play-token", token })).toEqual({ proto: P, type: "play-token", token });
    expect(parseParentMessage({ proto: P, type: "play-token", token: null })).toEqual({ proto: P, type: "play-token", token: null });
    expect(parseParentMessage({ proto: P, type: "play-token" })).toBeNull();
    expect(parseParentMessage({ proto: P, type: "play-token", token: "not a token" })).toBeNull();
    expect(parseParentMessage({ proto: P, type: "play-token", token: `a.${"b".repeat(PLAY_TOKEN_MAX_CHARS)}` })).toBeNull();
  });

  it("lets the game ask for tokens", () => {
    expect(parseGameMessage({ proto: P, type: "play-token-request" })).toEqual({ proto: P, type: "play-token-request" });
    expect(parseGameMessage({ proto: "ownd/2", type: "play-token-request" })).toBeNull();
  });

  it("describes both answers of the token route", () => {
    expect(playTokenResponse.safeParse({ ok: true, token, claims, activeMs: 5 }).success).toBe(true);
    expect(playTokenResponse.safeParse({ ok: false, reason: "not_covered", activeMs: 5 }).success).toBe(true);
    expect(playTokenResponse.safeParse({ ok: false, reason: "because", activeMs: 5 }).success).toBe(false);
  });
});

describe("meter: catching up with the server's count", () => {
  const cfg = meterConfig({ freeMinutes: 10, paidMinutesToOwn: 100 });
  const send = (s: MeterState, ev: MeterEvent) => step(s, ev);

  it("raises active time to the server's count and lets billing see it", () => {
    let s = initMeter(cfg, { now: 0, activeMs: 9 * MIN, walletReady: true, linkUp: true, consent: true });
    s = send(s, { type: "game-ready", now: 10_000 }).state;
    const r = send(s, { type: "server-active", activeMs: 9 * MIN + 50_000, now: 10_000 });
    expect(r.state.activeMs).toBe(9 * MIN + 50_000);
    // Past second 45 of the last covered minute: the next minute is paid at once.
    expect(r.effects).toEqual([{ type: "pay", minute: 10, attempt: 1 }]);
  });

  it("never lowers active time and never passes the covered boundary", () => {
    let s = initMeter(cfg, { now: 0, activeMs: 5 * MIN });
    s = send(s, { type: "server-active", activeMs: 4 * MIN, now: 1 }).state;
    expect(s.activeMs).toBe(5 * MIN);
    s = send(s, { type: "server-active", activeMs: 25 * MIN, now: 2 }).state;
    expect(s.activeMs).toBe(coveredMinutes(s) * MIN);
    expect(isRunning(s)).toBe(false);
  });

  it("keeps the meter invariants when server counts arrive among random events", () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let run = 0; run < 20; run++) {
      let now = 1_000_000;
      let s = initMeter(cfg, { now, consent: true, walletReady: true, linkUp: true });
      s = step(s, { type: "game-ready", now }).state;
      for (let i = 0; i < 2000; i++) {
        now += Math.floor(rand() * 2000);
        const r = rand();
        let ev: MeterEvent;
        if (r < 0.55) ev = { type: "tick", now };
        else if (r < 0.7) ev = { type: "input", now };
        else if (r < 0.8) ev = { type: "server-active", activeMs: Math.floor(s.activeMs + (rand() - 0.3) * 3 * MIN), now };
        else if (r < 0.9 && s.pending) ev = { type: "minute-covered", minute: s.pending.minute, kind: "paid", now };
        else if (r < 0.95) ev = { type: "visibility", hidden: rand() < 0.3, now };
        else ev = { type: "user-resume", now };
        const before = s.activeMs;
        const res = step(s, ev);
        s = res.state;
        if (!s.owned) expect(s.activeMs).toBeLessThanOrEqual(coveredMinutes(s) * MIN);
        if (ev.type === "server-active") expect(s.activeMs).toBeGreaterThanOrEqual(before);
        const pays = res.effects.filter((e) => e.type === "pay");
        expect(pays.length).toBeLessThanOrEqual(1);
        for (const p of pays) if (p.type === "pay") expect(p.minute).toBe(coveredMinutes(s));
      }
    }
  });

  it("lets an owner's count follow the server", () => {
    const s = initMeter(cfg, { now: 0, activeMs: 200 * MIN, paidMinutes: 100 });
    expect(send(s, { type: "server-active", activeMs: 250 * MIN, now: 1 }).state.activeMs).toBe(250 * MIN);
  });
});
