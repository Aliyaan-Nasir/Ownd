import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ckb, endSessionResponse, heartbeatResponse, startSessionResponse } from "@ownd/core";
import * as s from "../src/db/schema";
import { call, credits, invoiceFor, minuteReq, newPlayer, openSession, pay, payMinutes, seedGame, startSession, setup, type T, type TestPlayer } from "./helpers";

let t: T;
beforeEach(async () => {
  t = await setup();
});
afterEach(async () => t.close());

const beat = (p: TestPlayer, sessionId: string, b: Partial<{ activeMs: number; minute: number; lastInputAt: number; level: number | null; paused: string[] }> = {}) =>
  call(t, {
    method: "POST",
    url: `/api/sessions/${sessionId}/heartbeat`,
    token: p.token,
    payload: { activeMs: 0, minute: 0, lastInputAt: t.clock.now(), level: null, paused: [], ...b },
  });

async function sessionRow(id: string) {
  const [row] = await t.db.select().from(s.sessions).where(eq(s.sessions.id, id));
  return row!;
}

async function progress(playerId: string, gameId: string) {
  const [row] = await t.db
    .select()
    .from(s.progress)
    .where(and(eq(s.progress.playerId, playerId), eq(s.progress.gameId, gameId)));
  return row!;
}

describe("POST /api/sessions", () => {
  it("starts a session with meter settings, hub details and a stream ticket", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const res = await startSession(t, p, g.slug);
    expect(res.statusCode).toBe(200);
    const body = startSessionResponse.parse(res.json());
    expect(body.meter).toEqual({ minuteMs: 60_000, freeMinutes: 10, minutesToOwn: 110, paidMinutesToOwn: 100, idleTimeoutMs: 60_000 });
    expect(body.hub).toEqual({ pubkey: t.hub.pubkey, peerAddress: "/ip4/127.0.0.1/tcp/43010/ws/p2p/QmTestHub" });
    expect(body.crashNotice).toBeNull();
    expect(body.priceDropNotice).toBe(false);
    expect(body.streamTicket.length).toBeGreaterThan(20);
    expect(body.progress).toMatchObject({ slug: g.slug, paidMinutes: 0, lockedPriceShannons: null });
  });

  it("refuses unknown and unlisted games", async () => {
    const p = await newPlayer(t);
    expect((await startSession(t, p, "no-such-game")).statusCode).toBe(404);
    const draft = await seedGame(t, { status: "draft" });
    const res = await startSession(t, p, draft.slug);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("game_unavailable");
  });

  it("keeps one metered session per player: a second device conflicts unless it takes over", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const first = await openSession(t, p, g.slug, { deviceId: "laptop-0001" });
    const conflict = await startSession(t, p, g.slug, { deviceId: "phone-00001" });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().code).toBe("device_conflict");

    const second = await openSession(t, p, g.slug, { deviceId: "phone-00001", takeover: true });
    expect((await sessionRow(first.sessionId)).endReason).toBe("takeover");
    const stale = await beat(p, first.sessionId);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe("device_conflict");
    const staleMinute = await minuteReq(t, p, { sessionId: first.sessionId, slug: g.slug, minute: 10, prev: null });
    expect(staleMinute.json().code).toBe("device_conflict");
    expect((await beat(p, second.sessionId)).statusCode).toBe(200);
  });

  it("replaces the session on the same device without a conflict", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const a = await openSession(t, p, g.slug);
    const b = await openSession(t, p, g.slug);
    expect((await sessionRow(a.sessionId)).endReason).toBe("replaced");
    expect((await beat(p, a.sessionId)).statusCode).toBe(400);
    expect((await beat(p, b.sessionId)).statusCode).toBe(200);
  });

  it("does not hold a lease for games the player owns", async () => {
    const owned = await seedGame(t);
    const other = await seedGame(t);
    const p = await newPlayer(t);
    await openSession(t, p, owned.slug, { deviceId: "laptop-0001" });
    await t.db.update(s.progress).set({ ownedAt: new Date(t.clock.now()) }).where(eq(s.progress.playerId, p.playerId));
    const metered = await openSession(t, p, other.slug, { deviceId: "laptop-0001" });
    const free = await startSession(t, p, owned.slug, { deviceId: "phone-00001" });
    expect(free.statusCode).toBe(200);
    expect((await sessionRow(metered.sessionId)).endedAt).toBeNull();
  });

  it("records the second session in the funnel", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const headers = { "x-visitor-id": "visitor-abcdef12" };
    await openSession(t, p, g.slug, { headers });
    await openSession(t, p, g.slug, { headers });
    const rows = await t.db.select().from(s.funnelEvents);
    // A session also records opened and pressed_play (deduplicated), so every later stage is a subset of "opened".
    expect(rows.map((r) => r.stage)).toEqual(["opened", "pressed_play", "second_session"]);
    expect(rows[0]!.visitorId).toBe("visitor-abcdef12");
  });
});

describe("heartbeat and end", () => {
  it("keeps progress monotonic and never past the covered minutes", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    const ok = await beat(p, ses.sessionId, { activeMs: 120_000, minute: 2, level: 3 });
    expect(heartbeatResponse.parse(ok.json())).toEqual({ ok: true, notices: [] });
    await beat(p, ses.sessionId, { activeMs: 60_000, minute: 1 });
    expect((await progress(p.playerId, g.gameId)).activeMs).toBe(120_000);
    await beat(p, ses.sessionId, { activeMs: 50 * 60_000, minute: 49 });
    const prog = await progress(p.playerId, g.gameId);
    expect(prog.activeMs).toBe(10 * 60_000 + 1000);
    expect(prog.maxLevel).toBe(3);
    const bad = await call(t, { method: "POST", url: `/api/sessions/${ses.sessionId}/heartbeat`, token: p.token, payload: { activeMs: -1 } });
    expect(bad.statusCode).toBe(400);
  });

  it("ends with a receipt, also from a sendBeacon text/plain body carrying the token", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    await payMinutes(t, p, ses.sessionId, g.slug, 10, 12);
    const res = await t.app.inject({
      method: "POST",
      url: `/api/sessions/${ses.sessionId}/end`,
      headers: { "content-type": "text/plain;charset=UTF-8" },
      payload: JSON.stringify({ reason: "quit", activeMs: 12 * 60_000, token: p.token }),
    });
    expect(res.statusCode).toBe(200);
    const { receipt } = endSessionResponse.parse(res.json());
    expect(receipt).toMatchObject({ sessionId: ses.sessionId, slug: g.slug, minutesPlayed: 12, paidMinutes: 2, priceShannons: ckb(300).toString() });
    expect(BigInt(receipt.paidShannons)).toBeLessThanOrEqual(ckb(6));
    expect(BigInt(receipt.paidShannons)).toBeGreaterThan(ckb(6) - 100n);
    expect(receipt.percentOwned).toBe(10);
    expect((await sessionRow(ses.sessionId)).endReason).toBe("quit");
    const again = await call(t, { method: "POST", url: `/api/sessions/${ses.sessionId}/end`, token: p.token, payload: { reason: "quit", activeMs: 0 } });
    expect(again.statusCode).toBe(200);
    const anon = await t.app.inject({ method: "POST", url: `/api/sessions/${ses.sessionId}/end`, headers: { "content-type": "text/plain" }, payload: JSON.stringify({ reason: "quit", activeMs: 0 }) });
    expect(anon.statusCode).toBe(401);
  });
});

describe("session meter and crash make-good", () => {
  async function crashInPaidMinute(p: TestPlayer, slug: string, sessionId: string, prev: string | null, minute: number, paused: string[] = []) {
    const inv = await invoiceFor(t, p, { sessionId, slug, minute, prev });
    await pay(t, p, inv);
    await beat(p, sessionId, { activeMs: minute * 60_000 + 20_000, minute, paused });
    t.clock.advance(46_000);
    await t.jobs.run("sessionMeter");
    return inv.paymentHash;
  }

  it("treats silence after a hidden, idle or other paused heartbeat in a paid minute as idle, never a crash", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    let prev: string | null = null;
    let minute = 10;
    for (const paused of [["hidden"], ["idle"], ["user"], ["connection"], ["awaiting-payment"], ["unresponsive", "hidden"]]) {
      const ses = await openSession(t, p, g.slug);
      prev = await crashInPaidMinute(p, g.slug, ses.sessionId, prev, minute++, paused);
      expect((await sessionRow(ses.sessionId)).endReason).toBe("idle");
    }
    expect(await t.db.select().from(s.creditGrants)).toHaveLength(0);
    expect(await credits(t, p.playerId, g.gameId)).toBe(0);
  });

  it("grants the make-good when the same device reloads after a crash, before the meter notices", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    const inv = await invoiceFor(t, p, { sessionId: ses.sessionId, slug: g.slug, minute: 10, prev: null });
    await pay(t, p, inv);
    await beat(p, ses.sessionId, { activeMs: 620_000, minute: 10 });
    t.clock.advance(25_000);
    const reloaded = await openSession(t, p, g.slug);
    expect((await sessionRow(ses.sessionId)).endReason).toBe("crash");
    expect(reloaded.crashNotice).toEqual({ minute: 10 });
    expect(reloaded.progress.creditsAvailable).toBe(1);
  });

  it("does not treat a reload with a fresh heartbeat, or a takeover from another device, as a crash", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const a = await openSession(t, p, g.slug, { deviceId: "laptop-0001" });
    const inv = await invoiceFor(t, p, { sessionId: a.sessionId, slug: g.slug, minute: 10, prev: null });
    await pay(t, p, inv);
    await beat(p, a.sessionId, { activeMs: 620_000, minute: 10 });
    t.clock.advance(10_000);
    const b = await openSession(t, p, g.slug, { deviceId: "laptop-0001" });
    expect((await sessionRow(a.sessionId)).endReason).toBe("replaced");
    await beat(p, b.sessionId, { activeMs: 625_000, minute: 10 });
    t.clock.advance(40_000);
    const c = await openSession(t, p, g.slug, { deviceId: "phone-00001", takeover: true });
    expect((await sessionRow(b.sessionId)).endReason).toBe("takeover");
    expect(c.crashNotice).toBeNull();
    expect(await t.db.select().from(s.creditGrants)).toHaveLength(0);
  });

  it("treats silence after an unresponsive game in a paid minute as a crash", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    const inv = await invoiceFor(t, p, { sessionId: ses.sessionId, slug: g.slug, minute: 10, prev: null });
    await pay(t, p, inv);
    // The frozen game also stops input, so the input age must not turn this into idle.
    await beat(p, ses.sessionId, { activeMs: 620_000, minute: 10, paused: ["unresponsive"], lastInputAt: t.clock.now() - 120_000 });
    t.clock.advance(46_000);
    await t.jobs.run("sessionMeter");
    expect((await sessionRow(ses.sessionId)).endReason).toBe("crash");
    expect(await credits(t, p.playerId, g.gameId)).toBe(1);
  });

  it("closes a session silent for 45 s in a paid minute as a crash and frees the next minute", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    await crashInPaidMinute(p, g.slug, ses.sessionId, null, 10);
    expect((await sessionRow(ses.sessionId)).endReason).toBe("crash");
    const next = await openSession(t, p, g.slug);
    expect(next.crashNotice).toEqual({ minute: 10 });
    expect(next.progress.creditsAvailable).toBe(1);
    const credit = await minuteReq(t, p, { sessionId: next.sessionId, slug: g.slug, minute: 11, prev: null });
    expect(credit.json()).toEqual({ kind: "credit", minute: 11 });
    expect((await openSession(t, p, g.slug)).crashNotice).toBeNull();
  });

  it("grants at most 3 crash credits per player per game per UTC day", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    let prev: string | null = null;
    let minute = 10;
    for (let i = 0; i < 4; i++) {
      const ses = await openSession(t, p, g.slug);
      // Credits granted earlier would cover the next minute; spend them first.
      while ((await credits(t, p.playerId, g.gameId)) > 0) {
        await minuteReq(t, p, { sessionId: ses.sessionId, slug: g.slug, minute, prev });
        minute++;
      }
      prev = await crashInPaidMinute(p, g.slug, ses.sessionId, prev, minute);
      minute++;
    }
    const grants = await t.db.select().from(s.creditGrants);
    expect(grants).toHaveLength(3);
    const sessions = await t.db.select().from(s.sessions);
    expect(sessions.filter((x) => x.endReason === "crash")).toHaveLength(4);
  });

  it("classifies paused and free-minute silences as idle and quit, without credits", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const a = await openSession(t, p, g.slug);
    await beat(p, a.sessionId, { activeMs: 180_000, minute: 3, paused: ["hidden"] });
    t.clock.advance(46_000);
    await t.jobs.run("sessionMeter");
    expect((await sessionRow(a.sessionId)).endReason).toBe("idle");

    const b = await openSession(t, p, g.slug);
    await beat(p, b.sessionId, { activeMs: 200_000, minute: 3 });
    t.clock.advance(46_000);
    await t.jobs.run("sessionMeter");
    expect((await sessionRow(b.sessionId)).endReason).toBe("quit");

    const c = await openSession(t, p, g.slug);
    await beat(p, c.sessionId, { activeMs: 220_000, minute: 3, lastInputAt: t.clock.now() - 70_000 });
    t.clock.advance(46_000);
    await t.jobs.run("sessionMeter");
    expect((await sessionRow(c.sessionId)).endReason).toBe("idle");
    expect(await t.db.select().from(s.creditGrants)).toHaveLength(0);
  });

  it("leaves sessions with recent heartbeats open", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    t.clock.advance(30_000);
    await beat(p, ses.sessionId, { activeMs: 30_000 });
    t.clock.advance(30_000);
    await t.jobs.run("sessionMeter");
    expect((await sessionRow(ses.sessionId)).endedAt).toBeNull();
  });

  it("ignores a crash declared by the page: it is recorded as an error end with no credit", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    const inv = await invoiceFor(t, p, { sessionId: ses.sessionId, slug: g.slug, minute: 10, prev: null });
    await pay(t, p, inv);
    await beat(p, ses.sessionId, { activeMs: 620_000, minute: 10 });
    await call(t, { method: "POST", url: `/api/sessions/${ses.sessionId}/end`, token: p.token, payload: { reason: "crash", activeMs: 625_000 } });
    expect((await sessionRow(ses.sessionId)).endReason).toBe("error");
    expect(await credits(t, p.playerId, g.gameId)).toBe(0);
  });

  it("only credits a crash in the latest paid minute, once per minute", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const a = await openSession(t, p, g.slug);
    const last = await payMinutes(t, p, a.sessionId, g.slug, 10, 12);
    // Claims to be in minute 10, an older paid minute: not a crash the player can bank.
    await beat(p, a.sessionId, { activeMs: 10 * 60_000 + 20_000, minute: 10 });
    t.clock.advance(46_000);
    await t.jobs.run("sessionMeter");
    expect((await sessionRow(a.sessionId)).endReason).toBe("quit");
    // In the latest paid minute (11) with matching play time: a crash, credited once.
    const b = await openSession(t, p, g.slug);
    await beat(p, b.sessionId, { activeMs: 11 * 60_000 + 20_000, minute: 11 });
    t.clock.advance(46_000);
    await t.jobs.run("sessionMeter");
    expect((await sessionRow(b.sessionId)).endReason).toBe("crash");
    const c = await openSession(t, p, g.slug);
    await beat(p, c.sessionId, { activeMs: 11 * 60_000 + 30_000, minute: 11 });
    t.clock.advance(46_000);
    await t.jobs.run("sessionMeter");
    expect(await credits(t, p.playerId, g.gameId)).toBe(1);
    expect(last).not.toBeNull();
  });

  it("expires crash credits at the end of the UTC day (no minutes bank)", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    const prev = await crashInPaidMinute(p, g.slug, ses.sessionId, null, 10);
    expect(await credits(t, p.playerId, g.gameId)).toBe(1);
    t.clock.advance(24 * 3600_000);
    expect(await credits(t, p.playerId, g.gameId)).toBe(0);
    const next = await openSession(t, p, g.slug);
    const res = await minuteReq(t, p, { sessionId: next.sessionId, slug: g.slug, minute: 11, prev });
    expect(res.json().kind).toBe("invoice");
  });
});
