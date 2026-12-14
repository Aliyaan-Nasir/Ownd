/**
 * Regression tests for the independent review of apps/api. Each scenario reproduced a defect; these
 * assert the fixed behaviour.
 */
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { ckb } from "@ownd/core";
import * as s from "../src/db/schema";
import { updatePrice } from "../src/services/games";
import { call, credits, invoiceFor, minuteReq, newPlayer, openSession, pay, payMinutes, seedGame, setup, type T } from "./helpers";

let t: T;
afterEach(async () => t?.close());

async function progressRow(playerId: string, gameId: string) {
  const [row] = await t.db
    .select()
    .from(s.progress)
    .where(and(eq(s.progress.playerId, playerId), eq(s.progress.gameId, gameId)));
  return row!;
}

async function invoiceRow(hash: string) {
  const [row] = await t.db.select().from(s.invoices).where(eq(s.invoices.paymentHash, hash));
  return row!;
}

describe("review regressions", () => {
  it("A: throwaway keys that never paid cannot take a game off the store", async () => {
    t = await setup();
    const g = await seedGame(t);
    const payer = await newPlayer(t);
    const ses = await openSession(t, payer, g.slug);
    for (let i = 0; i < 3; i++) {
      const x = await newPlayer(t);
      const r = await call(t, { method: "POST", url: "/api/reports", token: x.token, payload: { slug: g.slug, sessionId: null, reason: "spam spam" } });
      expect(r.json()).toEqual({ ok: true, creditGranted: false, review: false });
    }
    const [game] = await t.db.select().from(s.games).where(eq(s.games.id, g.gameId));
    expect(game!.status).toBe("live");
    const res = await minuteReq(t, payer, { sessionId: ses.sessionId, slug: g.slug, minute: 10, prev: null });
    expect(res.json().kind).toBe("invoice");
  });

  it("B: an invoice unreadable past expiry is never assumed expired; when it turns out paid after a replacement, the player gets a free minute", async () => {
    t = await setup();
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    const base = { sessionId: ses.sessionId, slug: g.slug };
    const inv1 = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    t.dev1.pay(inv1.paymentHash); // paid at the developer node; the page dies before reporting
    t.dev1.offline = true;
    t.clock.advance(300_000 + 61_000);
    await t.jobs.run("minuteConfirmer");
    expect((await invoiceRow(inv1.paymentHash)).status).toBe("unknown");

    const inv2 = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    expect(inv2.paymentHash).not.toBe(inv1.paymentHash);
    await pay(t, p, inv2);

    // Still unreachable: polled again with backoff, never given up.
    t.clock.advance(5_000);
    await t.jobs.run("minuteConfirmer");
    const backedOff = await invoiceRow(inv1.paymentHash);
    expect(backedOff.status).toBe("unknown");
    expect(backedOff.pollFailures).toBeGreaterThanOrEqual(2);

    t.dev1.offline = false;
    t.clock.advance(10 * 60_000);
    await t.jobs.run("minuteConfirmer");
    expect((await invoiceRow(inv1.paymentHash)).status).toBe("paid");
    const prog = await progressRow(p.playerId, g.gameId);
    expect(prog.paidMinutes).toBe(1);
    expect(prog.paidShannons).toBe(ckb(3));
    expect(await credits(t, p.playerId, g.gameId)).toBe(1);
    const refund = await t.db.select().from(s.creditGrants);
    expect(refund).toMatchObject([{ kind: "refund", minute: 10, expiresAt: null }]);
    // The refund covers the next minute.
    const next = await minuteReq(t, p, { ...base, sessionId: (await openSession(t, p, g.slug)).sessionId, minute: 11, prev: inv2.paymentHash });
    expect(next.json()).toEqual({ kind: "credit", minute: 11 });
  });

  it("B2: once a minute is paid, any other live invoice for it is cancelled", async () => {
    t = await setup();
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    const base = { sessionId: ses.sessionId, slug: g.slug };
    const inv1 = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    t.dev1.pay(inv1.paymentHash); // paid, but nobody hears about it yet
    t.dev1.offline = true;
    t.clock.advance(300_000 + 61_000);
    await t.jobs.run("minuteConfirmer");
    const inv2 = await invoiceFor(t, p, { ...base, minute: 10, prev: null }); // a replacement, not paid yet
    t.dev1.offline = false;
    t.clock.advance(3_000); // past the first 2 s backoff, while the replacement is still open
    await t.jobs.run("minuteConfirmer");
    expect((await invoiceRow(inv1.paymentHash)).status).toBe("paid");
    expect(t.hub.invoiceStatus(inv2.paymentHash)).toBe("Cancelled");
    expect((await invoiceRow(inv2.paymentHash)).status).toBe("cancelled");
  });

  it("C: an invoice handed to a reloaded session moves to it and is not cancelled by the confirmer", async () => {
    t = await setup();
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses1 = await openSession(t, p, g.slug);
    const inv = await invoiceFor(t, p, { sessionId: ses1.sessionId, slug: g.slug, minute: 10, prev: null });
    const ses2 = await openSession(t, p, g.slug);
    const again = await invoiceFor(t, p, { sessionId: ses2.sessionId, slug: g.slug, minute: 10, prev: null });
    expect(again.paymentHash).toBe(inv.paymentHash);
    expect((await invoiceRow(inv.paymentHash)).sessionId).toBe(ses2.sessionId);
    const [minute] = await t.db.select().from(s.minutes).where(eq(s.minutes.paymentHash, inv.paymentHash));
    expect(minute!.sessionId).toBe(ses2.sessionId);
    t.clock.advance(31_000);
    await call(t, { method: "POST", url: `/api/sessions/${ses2.sessionId}/heartbeat`, token: p.token, payload: { activeMs: 600_000, minute: 9, lastInputAt: t.clock.now(), level: null, paused: [] } });
    await t.jobs.run("minuteConfirmer");
    expect(t.dev1.invoiceStatus(inv.paymentHash)).toBe("Open");
    expect(() => t.dev1.pay(inv.paymentHash)).not.toThrow();
  });

  it("D: after a price drop, an open invoice priced past the new cap is never handed out again", async () => {
    t = await setup();
    // 5 paid minutes of 60 CKB (300 CKB), seeded directly.
    const g = await seedGame(t, { priceShannons: ckb(300), medianMinutes: 20, freeMinutes: 10 });
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    const base = { sessionId: ses.sessionId, slug: g.slug };
    await call(t, { method: "PUT", url: "/api/me/budget", token: p.token, payload: { dailyLimit: ckb(1000).toString() } });
    const prev = await payMinutes(t, p, ses.sessionId, g.slug, 10, 11); // paid 60
    const stale = await invoiceFor(t, p, { ...base, minute: 11, prev }); // charge 60, paid ahead
    t.dev1.offline = true; // cancel_invoice cannot reach the node
    const [dev] = await t.db.select().from(s.developers).where(eq(s.developers.id, g.developerId));
    await updatePrice(t.ctx, dev!, g.gameId, { priceCents: 100, medianMinutes: 40 }); // cap -> 100 CKB
    const refused = await minuteReq(t, p, { ...base, minute: 11, prev });
    expect(refused.statusCode).toBe(503);
    expect(refused.json().message).toMatch(/price dropped/);

    t.dev1.offline = false;
    const fixed = await invoiceFor(t, p, { ...base, minute: 11, prev });
    expect(fixed.paymentHash).not.toBe(stale.paymentHash);
    expect(t.dev1.invoiceStatus(stale.paymentHash)).toBe("Cancelled");
    await pay(t, p, fixed);
    const prog = await progressRow(p.playerId, g.gameId);
    expect(prog.capShannons).toBe(ckb(100));
    expect(prog.paidShannons).toBe(ckb(100));
    expect(prog.ownedAt).not.toBeNull();
  });

  it("E: made-up bearer values do not get their own rate-limit bucket", async () => {
    t = await setup({ env: { RATE_LIMIT: "true" } });
    let limited = 0;
    for (let i = 0; i < 35; i++) {
      const r = await call(t, { method: "POST", url: "/api/auth/nonce", headers: { authorization: `Bearer junk-${i}` } });
      if (r.statusCode === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);
  });

  it("F: a sponsor transfer that errors after broadcast is never deleted or sent again", async () => {
    t = await setup();
    const p = await newPlayer(t);
    const real = t.chain.sendCkb.bind(t.chain);
    let first = true;
    t.chain.sendCkb = async (to, amount, onPrepared) => {
      const hash = await real(to, amount, onPrepared); // broadcast happened
      if (first) {
        first = false;
        throw new Error("getTransaction: fetch failed");
      }
      return hash;
    };
    const r1 = await call(t, { method: "POST", url: "/api/sponsor", token: p.token });
    expect(r1.statusCode).toBe(503);
    const r2 = await call(t, { method: "POST", url: "/api/sponsor", token: p.token });
    expect(r2.statusCode).toBe(200);
    expect(r2.json().status).toBe("already");
    expect(t.chain.sent.filter((x) => x.to === p.address)).toHaveLength(1);
    const grants = await t.db.select().from(s.sponsorGrants);
    expect(grants).toMatchObject([{ status: "unknown", txHash: r2.json().txHash }]);
    t.chain.statuses.set(r2.json().txHash, "committed");
    await t.jobs.run("sponsorConfirmer");
    expect((await t.db.select().from(s.sponsorGrants))[0]!.status).toBe("confirmed");
  });

  it("G: crash credits cannot be self-granted or banked across days", async () => {
    t = await setup();
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    await payMinutes(t, p, ses.sessionId, g.slug, 10, 11);
    await call(t, { method: "POST", url: `/api/sessions/${ses.sessionId}/end`, token: p.token, payload: { reason: "quit", activeMs: 0 } });
    for (let day = 0; day < 3; day++) {
      for (let i = 0; i < 3; i++) {
        const x = await openSession(t, p, g.slug);
        await call(t, { method: "POST", url: `/api/sessions/${x.sessionId}/heartbeat`, token: p.token, payload: { activeMs: 0, minute: 10, lastInputAt: t.clock.now(), level: null, paused: [] } });
        const e = await call(t, { method: "POST", url: `/api/sessions/${x.sessionId}/end`, token: p.token, payload: { reason: "crash", activeMs: 0 } });
        expect(e.statusCode).toBe(200);
      }
      t.clock.advance(24 * 3600_000);
    }
    expect(await credits(t, p.playerId, g.gameId)).toBe(0);
    expect(await t.db.select().from(s.creditGrants)).toHaveLength(0);
  });

  it("H: out-of-range heartbeat numbers are a 400, not a 500", async () => {
    t = await setup();
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    const hb = (body: Record<string, unknown>) =>
      call(t, { method: "POST", url: `/api/sessions/${ses.sessionId}/heartbeat`, token: p.token, payload: { activeMs: 0, minute: 0, lastInputAt: 0, level: null, paused: [], ...body } });
    for (const body of [{ level: 3_000_000_000 }, { minute: 3_000_000_000 }, { activeMs: 2 ** 60 }]) {
      const r = await hb(body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
      expect(r.json().code).toBe("invalid_request");
    }
    const m = await minuteReq(t, p, { sessionId: ses.sessionId, slug: g.slug, minute: 1, prev: null });
    expect(m.statusCode).toBe(200);
    const huge = await call(t, { method: "POST", url: "/api/minutes", token: p.token, payload: { sessionId: ses.sessionId, minute: 3_000_000_000, evidence: {}, signature: {} } });
    expect(huge.statusCode).toBe(400);
  });

  it("re-checks that the session is still open once the minute lock is held", async () => {
    t = await setup();
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const a = await openSession(t, p, g.slug, { deviceId: "laptop-0001" });
    // Hold the minute lock while another device takes over, then let the request through.
    let release!: () => void;
    const held = t.ctx.locks.run(`minute:${p.playerId}:${g.gameId}`, () => new Promise<void>((r) => (release = r)));
    const pending = minuteReq(t, p, { sessionId: a.sessionId, slug: g.slug, minute: 10, prev: null });
    await new Promise((r) => setTimeout(r, 30));
    await openSession(t, p, g.slug, { deviceId: "phone-00001", takeover: true });
    release();
    await held;
    const res = await pending;
    expect(res.json().code).toBe("device_conflict");
    expect(t.dev1.count("new_invoice")).toBe(0);
  });
});
