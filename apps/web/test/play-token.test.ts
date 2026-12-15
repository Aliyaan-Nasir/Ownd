import { PLAY_TOKEN_REFRESH_MS, SHIM_PROTOCOL, playTokenResponse, type ParentToGame, type PlayTokenResponse } from "@ownd/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MIN, ORIGIN, ready, useClock, type Rig } from "./helpers";

beforeEach(() => useClock());
afterEach(() => {
  vi.useRealTimers();
});

const ask = (r: Rig) => r.host.message(ORIGIN, r.frame, { proto: SHIM_PROTOCOL, type: "play-token-request" });
const tokens = (r: Rig) =>
  r.frame.sent.map((s) => s.msg).filter((m): m is Extract<ParentToGame, { type: "play-token" }> => m.type === "play-token").map((m) => m.token);

describe("play tokens for the game's own server", () => {
  it("fetches nothing for a game that never asks", async () => {
    const r = await ready();
    await r.play(40_000);
    expect(r.api.playTokenCalls).toBe(0);
    expect(tokens(r)).toEqual([]);
  });

  it("posts a token once the game asks, to the game origin only, and refreshes it while the game runs", async () => {
    const r = await ready();
    ask(r);
    await r.wait(100);
    expect(r.api.playTokenCalls).toBe(1);
    const [first] = tokens(r);
    expect(first).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(r.frame.sent.filter((s) => s.msg.type === "play-token").every((s) => s.origin === ORIGIN)).toBe(true);
    await r.play(3 * PLAY_TOKEN_REFRESH_MS);
    expect(r.api.playTokenCalls).toBe(4);
    expect(tokens(r).length).toBe(4); // a fresh token (new iat) every time
    // Asking again re-sends the current token at once without another request.
    ask(r);
    expect(r.api.playTokenCalls).toBe(4);
    expect(tokens(r).at(-1)).toBe(tokens(r).at(-2));
  });

  it("the mock answers with the API's shape", async () => {
    const r = await ready();
    const session = r.c.getSnapshot().sessionId!;
    const res = playTokenResponse.parse(await r.api.playToken(session));
    expect(res.ok && res.claims).toMatchObject({ v: 1, iss: "ownd", game: "elevator-saga", sid: session, state: "free" });
  });

  it("fetches no tokens while paused and fetches at once on resume", async () => {
    const r = await ready();
    ask(r);
    await r.wait(100);
    r.host.setHidden(true);
    await r.wait(5 * PLAY_TOKEN_REFRESH_MS);
    expect(r.api.playTokenCalls).toBe(1);
    r.host.setHidden(false);
    await r.wait(100);
    expect(r.api.playTokenCalls).toBe(2);
  });

  it("hands the current token to a reloaded game when it is ready again", async () => {
    const r = await ready();
    ask(r);
    await r.wait(100);
    const current = tokens(r).at(-1);
    r.c.frameReloaded();
    r.frame.sent.length = 0;
    r.game("ready");
    expect(tokens(r)).toEqual([current]);
  });

  it("raises the meter to the server's count and tells the game when no token is due", async () => {
    const r = await ready();
    const before = r.c.getSnapshot().activeMs;
    const real = r.api.playToken.bind(r.api);
    const spy = vi
      .spyOn(r.api, "playToken")
      .mockResolvedValueOnce({ ok: false, reason: "not_covered", activeMs: before + 20_000 } satisfies PlayTokenResponse)
      .mockImplementation(real);
    ask(r);
    await r.wait(100);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(r.c.getSnapshot().activeMs).toBeGreaterThanOrEqual(before + 20_000);
    expect(tokens(r)).toEqual([]); // no token was ever posted, so there is nothing to clear
    await r.play(PLAY_TOKEN_REFRESH_MS);
    expect(tokens(r)).toHaveLength(1);
    spy.mockResolvedValue({ ok: false, reason: "not_covered", activeMs: 0 });
    await r.play(PLAY_TOKEN_REFRESH_MS);
    expect(tokens(r).at(-1)).toBeNull();
  });

  it("clears a token of an earlier session when the next session gets none", async () => {
    const r = await ready();
    ask(r);
    await r.wait(100);
    expect(tokens(r).at(-1)).toMatch(/\./);
    vi.spyOn(r.api, "playToken").mockResolvedValue({ ok: false, reason: "not_covered", activeMs: 0 });
    const first = r.c.getSnapshot().sessionId!;
    r.api.closeSession(first); // the server closed it (a sleeping laptop): the controller renews quietly
    await r.play(16_000);
    expect(r.c.getSnapshot().sessionId).not.toBe(first);
    expect(tokens(r).at(-1)).toBeNull();
  });

  it("keeps the old token on a network error and tries again soon", async () => {
    const r = await ready();
    ask(r);
    await r.wait(100);
    const spy = vi.spyOn(r.api, "playToken").mockRejectedValueOnce(new Error("offline"));
    await r.play(PLAY_TOKEN_REFRESH_MS);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(tokens(r)).toHaveLength(1);
    spy.mockRestore();
    await r.play(6_000);
    expect(tokens(r)).toHaveLength(2);
  });

  it("fetches a longer token as soon as a paid minute is covered", async () => {
    const r = await ready();
    ask(r);
    await r.play(10 * MIN);
    expect(r.c.getSnapshot().reason).toBe("consent");
    const calls = r.api.playTokenCalls;
    const approved = r.c.approve();
    await r.wait(600);
    await approved;
    await r.wait(3_000); // the payment completes and the minute is covered
    expect(r.c.getSnapshot().paidMinutes).toBe(1);
    expect(r.api.playTokenCalls).toBeGreaterThan(calls);
    const claims = JSON.parse(atob(tokens(r).at(-1)!.split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/"))) as { paidUntil: number; iat: number };
    expect(claims.paidUntil - claims.iat).toBeGreaterThan(50_000); // the paid minute is covered, not just the last free seconds
  });
});
