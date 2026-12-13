import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gameResponse, gamesResponse } from "@ownd/core";
import * as s from "../src/db/schema";
import { armFor } from "../src/services/funnel";
import { approveGame } from "../src/services/games";
import { call, minuteReq, newPlayer, openSession, payMinutes, seedGame, setup, startSession, type T, type TestPlayer } from "./helpers";

let t: T;
beforeEach(async () => {
  t = await setup();
});
afterEach(async () => t.close());

describe("store", () => {
  it("lists live games only, with game origins and plan numbers", async () => {
    const live = await seedGame(t, { slug: "game-one" });
    await seedGame(t, { slug: "game-draft", status: "draft" });
    await seedGame(t, { slug: "game-gone", status: "delisted" });
    const body = gamesResponse.parse((await call(t, { method: "GET", url: "/api/games" })).json());
    expect(body.games.map((g) => g.slug)).toEqual([live.slug]);
    expect(body.games[0]).toMatchObject({
      gameOrigin: "http://game-one.games.localhost:43002",
      gameUrl: "http://game-one.games.localhost:43002/",
      minutesToOwn: 110,
      paidMinutes: 100,
      rateShannons: "300000000",
      developerName: "Pilot Dev",
    });
  });

  it("assigns the store-copy arm deterministically from the visitor id", async () => {
    const g = await seedGame(t);
    const a = await call(t, { method: "GET", url: `/api/games/${g.slug}`, headers: { "x-visitor-id": "visitor-0000001" } });
    const b = await call(t, { method: "GET", url: `/api/games/${g.slug}`, headers: { cookie: "ownd_vid=visitor-0000001" } });
    expect(gameResponse.parse(a.json()).arm).toBe(armFor("visitor-0000001"));
    expect(b.json().arm).toBe(a.json().arm);
    // The cookie is HttpOnly, so a returning visitor learns its id from the header.
    expect(b.headers["x-visitor-id"]).toBe("visitor-0000001");
    expect(b.headers["set-cookie"]).toBeUndefined();
    const fresh = await call(t, { method: "GET", url: `/api/games/${g.slug}` });
    const minted = fresh.headers["x-visitor-id"] as string;
    expect(fresh.headers["set-cookie"]).toContain(`ownd_vid=${minted}`);
    expect(fresh.json().arm).toBe(armFor(minted));
    const arms = new Set(Array.from({ length: 40 }, (_, i) => armFor(`visitor-${i.toString().padStart(6, "0")}`)));
    expect(arms).toEqual(new Set(["A", "B"]));
  });

  it("hides drafts and shows delisted games as delisted", async () => {
    const draft = await seedGame(t, { status: "draft" });
    expect((await call(t, { method: "GET", url: `/api/games/${draft.slug}` })).statusCode).toBe(404);
    const gone = await seedGame(t, { status: "delisted" });
    expect((await call(t, { method: "GET", url: `/api/games/${gone.slug}` })).json().game.status).toBe("delisted");
  });

  it("records each funnel stage once per visitor and game", async () => {
    const g = await seedGame(t);
    const ev = { visitorId: "visitor-0000002", slug: g.slug, arm: "B", stage: "opened" };
    expect((await call(t, { method: "POST", url: "/api/funnel", payload: ev })).json()).toEqual({ ok: true, recorded: true });
    expect((await call(t, { method: "POST", url: "/api/funnel", payload: ev })).json()).toEqual({ ok: true, recorded: false });
    expect(await t.db.select().from(s.funnelEvents)).toHaveLength(1);
    expect((await call(t, { method: "POST", url: "/api/funnel", payload: { ...ev, stage: "bought" } })).statusCode).toBe(400);
    // Later stages are recorded by the server only.
    for (const stage of ["channel_ready", "first_paid_minute", "paid_minutes", "second_session", "reached_cap"]) {
      const res = await call(t, { method: "POST", url: "/api/funnel", payload: { ...ev, stage } });
      expect(res.statusCode).toBe(400);
    }
    expect((await call(t, { method: "POST", url: "/api/funnel", payload: { ...ev, stage: "pressed_play" } })).json().recorded).toBe(true);
    expect((await call(t, { method: "POST", url: "/api/funnel", payload: { ...ev, slug: "nope" } })).statusCode).toBe(404);
  });
});

describe("feedback", () => {
  it("stores exit answers without a player", async () => {
    const g = await seedGame(t);
    const res = await call(t, { method: "POST", url: "/api/exit", payload: { slug: g.slug, arm: "A", sessionId: null, stress: 4, fairCentsPerMinute: 1.5, comment: "fine" } });
    expect(res.json()).toEqual({ ok: true });
    const [row] = await t.db.select().from(s.exitAnswers);
    expect(row).toMatchObject({ stress: 4, fairCentsPerMinute: "1.5", comment: "fine", arm: "A" });
    const bad = await call(t, { method: "POST", url: "/api/exit", payload: { slug: g.slug, arm: "A", sessionId: null, stress: 6, fairCentsPerMinute: null, comment: null } });
    expect(bad.statusCode).toBe(400);
  });

  it("sends a game to review after reports from 3 paying players in 24 h; others' reports do not count", async () => {
    const g = await seedGame(t);
    const report = (token: string) => call(t, { method: "POST", url: "/api/reports", token, payload: { slug: g.slug, sessionId: null, reason: "crashes on load" } });
    // Throwaway keys that never played, and a player who only used free minutes: no effect on the listing.
    for (let i = 0; i < 3; i++) expect((await report((await newPlayer(t)).token)).json()).toEqual({ ok: true, creditGranted: false, review: false });
    const freeOnly = await newPlayer(t);
    await openSession(t, freeOnly, g.slug, { deviceId: "free-device" });
    expect((await report(freeOnly.token)).json()).toEqual({ ok: true, creditGranted: true, review: false });

    const payers: TestPlayer[] = [];
    for (let i = 0; i < 5; i++) {
      const p = await newPlayer(t);
      const ses = await openSession(t, p, g.slug, { deviceId: `payer-device-${i}` });
      await payMinutes(t, p, ses.sessionId, g.slug, 10, 11);
      payers.push(p);
    }
    const [a, b, c, d, e] = payers as [TestPlayer, TestPlayer, TestPlayer, TestPlayer, TestPlayer];
    expect((await report(a.token)).json()).toEqual({ ok: true, creditGranted: true, review: false });
    // The same player again: no second credit today, and still one reporter.
    expect((await report(a.token)).json()).toEqual({ ok: true, creditGranted: false, review: false });
    expect((await report(b.token)).json().review).toBe(false);
    // 25 hours later a's and b's reports no longer count.
    t.clock.advance(25 * 3600_000);
    expect((await report(c.token)).json().review).toBe(false);
    expect((await report(d.token)).json().review).toBe(false);
    const [still] = await t.db.select().from(s.games).where(eq(s.games.id, g.gameId));
    expect(still!.status).toBe("live");
    expect((await report(e.token)).json().review).toBe(true);

    // Hidden from the store and from new players; players who started can carry on.
    expect(gamesResponse.parse((await call(t, { method: "GET", url: "/api/games" })).json()).games).toHaveLength(0);
    expect((await call(t, { method: "GET", url: `/api/games/${g.slug}` })).json().game.status).toBe("review");
    const newcomer = await newPlayer(t);
    expect((await startSession(t, newcomer, g.slug)).json().code).toBe("game_unavailable");
    const back = await openSession(t, a, g.slug, { deviceId: "payer-device-0" });
    const lastPaid = (await t.db.select().from(s.minutes).where(eq(s.minutes.playerId, a.playerId)))[0]!.paymentHash;
    expect((await minuteReq(t, a, { sessionId: back.sessionId, slug: g.slug, minute: 11, prev: lastPaid })).statusCode).toBe(200);

    expect(await approveGame(t.ctx, g.gameId)).toBe(false); // seeded without a build
  });

  it("requires sign-in to report", async () => {
    const g = await seedGame(t);
    expect((await call(t, { method: "POST", url: "/api/reports", payload: { slug: g.slug, sessionId: null, reason: "bad" } })).statusCode).toBe(401);
  });
});

describe("public pilot dashboards", () => {
  it("shows a pilot game's dashboard without a developer account", async () => {
    const g = await seedGame(t, { slug: "pilot-game" });
    const r = await call(t, { method: "GET", url: "/api/games/pilot-game/dashboard" });
    expect(r.statusCode).toBe(200);
    expect(r.json().game.slug).toBe("pilot-game");
    expect(r.json().totals).toHaveProperty("revenue");
    void g;
  });

  it("keeps a developer's own-node game private", async () => {
    const g = await seedGame(t, { slug: "private-game" });
    await t.db.update(s.developers).set({ payoutMode: "own_node" }).where(eq(s.developers.id, g.developerId));
    const r = await call(t, { method: "GET", url: "/api/games/private-game/dashboard" });
    expect(r.statusCode).toBe(404);
  });

  it("404s for drafts and unknown games", async () => {
    await seedGame(t, { slug: "draft-game", status: "draft" });
    expect((await call(t, { method: "GET", url: "/api/games/draft-game/dashboard" })).statusCode).toBe(404);
    expect((await call(t, { method: "GET", url: "/api/games/nope/dashboard" })).statusCode).toBe(404);
  });
});
