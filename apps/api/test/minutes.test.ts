import { randomBytes } from "node:crypto";
import { ccc } from "@ckb-ccc/core";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  canonicalEvidence,
  ckb,
  evidenceHash,
  invoiceDescription,
  minuteResponse,
  minuteResultResponse,
  receiptsResponse,
  splitCharge,
  toDecimal,
} from "@ownd/core";
import * as s from "../src/db/schema";
import { call, client, evidence, invoiceFor, minuteReq, newPlayer, openSession, pay, payMinutes, randomKey, seedGame, setup, type T } from "./helpers";

let t: T;
beforeEach(async () => {
  t = await setup();
});
afterEach(async () => t.close());

const THREE = ckb(3);

async function ready() {
  const g = await seedGame(t);
  const p = await newPlayer(t);
  const ses = await openSession(t, p, g.slug);
  return { g, p, ses, base: { sessionId: ses.sessionId, slug: g.slug } };
}

async function progressRow(playerId: string, gameId: string) {
  const [row] = await t.db
    .select()
    .from(s.progress)
    .where(and(eq(s.progress.playerId, playerId), eq(s.progress.gameId, gameId)));
  return row!;
}

describe("POST /api/minutes", () => {
  it("answers covered for free minutes and not_due past the next minute", async () => {
    const { p, base } = await ready();
    const free = await minuteReq(t, p, { ...base, minute: 3, prev: null });
    expect(free.statusCode).toBe(200);
    expect(minuteResponse.parse(free.json())).toEqual({ kind: "covered", minute: 3, paymentHash: null });
    const ahead = await minuteReq(t, p, { ...base, minute: 11, prev: null });
    expect(ahead.statusCode).toBe(409);
    expect(ahead.json().code).toBe("not_due");
  });

  it("invoices the developer node for the split, with the hub hop hint and the trampoline flag", async () => {
    const { p, ses, base } = await ready();
    const { evidence: ev, signature } = await evidence(t, p, { ...base, minute: 10, prev: null });
    const res = await call(t, { method: "POST", url: "/api/minutes", token: p.token, payload: { sessionId: ses.sessionId, minute: 10, evidence: ev, signature } });
    expect(res.statusCode).toBe(200);
    const inv = minuteResponse.parse(res.json());
    if (inv.kind !== "invoice") throw new Error("expected invoice");
    const split = splitCharge(THREE, 111_111n);
    expect(inv.invoiceAmount).toBe(toDecimal(split.invoiceAmount));
    expect(inv.expectedFee).toBe(toDecimal(split.fee));
    expect(inv.total).toBe(toDecimal(split.total));
    expect(BigInt(inv.total)).toBeLessThanOrEqual(THREE);
    expect(inv.paidIndex).toBe(1);
    expect(inv.maxFeeRate).toBe("0x70");
    expect(inv.hopHints).toEqual([
      { pubkey: t.hub.pubkey, channel_outpoint: t.hub.channels[0]!.channel_outpoint, fee_rate: "0x1b207", tlc_expiry_delta: "0xdbba00" },
    ]);
    expect(t.net.holderOf(inv.paymentHash)).toBe(t.dev1);
    const sent = t.dev1.calls.find((c) => c.method === "new_invoice")!.params;
    expect(sent.allow_trampoline_routing).toBe(true);
    expect(sent.hash_algorithm).toBe("ckb_hash");
    expect(sent.expiry).toBe("0x12c");
    expect(sent.currency).toBe("Fibt");
    expect(sent.description).toBe(invoiceDescription(base.slug, ses.sessionId, 10, evidenceHash(canonicalEvidence(ev))));
    // The node's payment hash is the CKB hash of the preimage the backend chose.
    expect(ccc.hashCkb(String(sent.payment_preimage))).toBe(inv.paymentHash);
    expect(t.dev1.invoices.get(inv.paymentHash)!.amount).toBe(split.invoiceAmount);
  });

  it("on mainnet, invoices are Fibb and pass the same contract the play page parses", async () => {
    await t.close();
    t = await setup({ invoiceCurrency: "Fibb" });
    const { p, base } = await ready();
    const inv = await invoiceFor(t, p, { ...base, minute: 10, prev: null }); // parsed with core's minuteResponse
    expect(inv.invoice.startsWith("fibb")).toBe(true);
    expect(t.dev1.calls.find((c) => c.method === "new_invoice")!.params.currency).toBe("Fibb");
  });

  it("returns the same invoice for the same minute instead of a second one", async () => {
    const { p, base } = await ready();
    const a = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    const b = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    expect(b.paymentHash).toBe(a.paymentHash);
    expect(t.dev1.count("new_invoice")).toBe(1);
  });

  it("serves concurrent requests for one minute with a single invoice", async () => {
    const { p, base } = await ready();
    const results = await Promise.all(Array.from({ length: 6 }, () => invoiceFor(t, p, { ...base, minute: 10, prev: null })));
    expect(new Set(results.map((r) => r.paymentHash)).size).toBe(1);
    expect(t.dev1.count("new_invoice")).toBe(1);
    const live = await t.db.select().from(s.invoices);
    expect(live).toHaveLength(1);
  });

  it("refuses a second live invoice for a minute at the database level", async () => {
    const { p, g, base } = await ready();
    const inv = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    const [row] = await t.db.select().from(s.invoices).where(eq(s.invoices.paymentHash, inv.paymentHash));
    await expect(t.db.insert(s.invoices).values({ ...row!, paymentHash: "0x" + "ee".repeat(32), gameId: g.gameId })).rejects.toThrow();
  });

  it("validates the signed evidence", async () => {
    const { p, base } = await ready();
    const other = new ccc.SignerCkbPrivateKey(client, randomKey());
    const wrongSigner = await minuteReq(t, p, { ...base, minute: 10, prev: null, signer: other });
    expect(wrongSigner.statusCode).toBe(400);
    expect(wrongSigner.json().message).toMatch(/not signed by this player/);

    const { evidence: ev, signature } = await evidence(t, p, { ...base, minute: 10, prev: null });
    const tampered = await call(t, { method: "POST", url: "/api/minutes", token: p.token, payload: { sessionId: base.sessionId, minute: 10, evidence: { ...ev, active_s: ev.active_s + 1 }, signature } });
    expect(tampered.statusCode).toBe(400);
    expect(tampered.json().message).toMatch(/does not verify/);

    const prev = await minuteReq(t, p, { ...base, minute: 10, prev: "0x" + "ab".repeat(32) });
    expect(prev.json().message).toMatch(/prev_payment_hash/);

    const early = await minuteReq(t, p, { ...base, minute: 10, prev: null, activeS: 120 });
    expect(early.json().message).toMatch(/active_s/);
    const late = await minuteReq(t, p, { ...base, minute: 10, prev: null, activeS: 700 });
    expect(late.json().message).toMatch(/active_s/);

    const { evidence: e2, signature: s2 } = await evidence(t, p, { ...base, sessionId: "se_other", minute: 10, prev: null });
    const wrongSession = await call(t, { method: "POST", url: "/api/minutes", token: p.token, payload: { sessionId: base.sessionId, minute: 10, evidence: e2, signature: s2 } });
    expect(wrongSession.statusCode).toBe(400);
    expect(t.dev1.count("new_invoice")).toBe(0);
  });

  it("honours a small MINUTE_MS in the plausibility check", async () => {
    await t.close();
    t = await setup({ env: { MINUTE_MS: "200" } });
    const { p, ses, base } = await ready();
    expect(ses.meter.minuteMs).toBe(200);
    const ok = await minuteReq(t, p, { ...base, minute: 10, prev: null, activeS: 2 });
    expect(ok.statusCode).toBe(200);
  });

  it("requires a live session of the caller", async () => {
    const { base } = await ready();
    const stranger = await newPlayer(t);
    const res = await minuteReq(t, stranger, { ...base, minute: 10, prev: null });
    expect(res.statusCode).toBe(404);
    const anon = await call(t, { method: "POST", url: "/api/minutes", payload: {} });
    expect(anon.statusCode).toBe(401);
    expect(anon.json()).toEqual({ code: "unauthorized", message: expect.any(String) });
  });

  it("stops billing at 402 when the daily budget would be exceeded", async () => {
    const { p, base } = await ready();
    await call(t, { method: "PUT", url: "/api/me/budget", token: p.token, payload: { dailyLimit: (2n * THREE).toString() } });
    const last = await payMinutes(t, p, base.sessionId, base.slug, 10, 12);
    const third = await minuteReq(t, p, { ...base, minute: 12, prev: last });
    expect(third.statusCode).toBe(402);
    expect(third.json().code).toBe("budget_exhausted");
    // A new UTC day resets the budget.
    t.clock.advance(24 * 3600_000);
    const res = await openSession(t, p, base.slug);
    const next = await minuteReq(t, p, { sessionId: res.sessionId, slug: base.slug, minute: 12, prev: last });
    expect(next.statusCode).toBe(200);
  });

  it("reserves budget for open invoices in other games", async () => {
    const { p, base } = await ready();
    const g2 = await seedGame(t, { devUrl: null });
    await call(t, { method: "PUT", url: "/api/me/budget", token: p.token, payload: { dailyLimit: (THREE + THREE / 2n).toString() } });
    await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    const ses2 = await openSession(t, p, g2.slug);
    const other = await minuteReq(t, p, { sessionId: ses2.sessionId, slug: g2.slug, minute: 10, prev: null });
    expect(other.statusCode).toBe(402);
  });

  it("raises budget notices at 50%, 90% and 100% once per day", async () => {
    const { p, base } = await ready();
    await call(t, { method: "PUT", url: "/api/me/budget", token: p.token, payload: { dailyLimit: (2n * THREE).toString() } });
    const hb = async () =>
      (await call(t, { method: "POST", url: `/api/sessions/${base.sessionId}/heartbeat`, token: p.token, payload: { activeMs: 600_000, minute: 10, lastInputAt: t.clock.now(), level: null, paused: [] } })).json()
        .notices as Array<{ kind: string }>;
    const first = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    await pay(t, p, first);
    expect((await hb()).map((n) => n.kind)).toEqual(["budget50"]);
    const second = await invoiceFor(t, p, { ...base, minute: 11, prev: first.paymentHash });
    await pay(t, p, second);
    expect((await hb()).map((n) => n.kind)).toEqual(["budget90", "budget100"]);
    await t.jobs.run("budgetNotices");
    expect(await hb()).toEqual([]);
    const me = (await call(t, { method: "GET", url: "/api/me", token: p.token })).json();
    expect(me.budget).toMatchObject({ spentToday: (2n * THREE).toString(), alerted50: true, alerted90: true });
  });
});

describe("POST /api/minutes/:hash/result", () => {
  it("marks the minute paid exactly once on Success with a matching preimage", async () => {
    const { p, g, base } = await ready();
    const inv = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    const preimage = await pay(t, p, inv, { report: false });
    const report = () => call(t, { method: "POST", url: `/api/minutes/${inv.paymentHash}/result`, token: p.token, payload: { status: "Success", fee: "0", preimage, error: null } });
    const [a, b] = await Promise.all([report(), report()]);
    expect(minuteResultResponse.parse(a.json()).status).toBe("paid");
    expect(minuteResultResponse.parse(b.json()).status).toBe("paid");
    expect((await report()).json().status).toBe("paid");
    const prog = await progressRow(p.playerId, g.gameId);
    expect(prog.paidMinutes).toBe(1);
    expect(prog.paidShannons).toBe(THREE);
    const me = (await call(t, { method: "GET", url: "/api/me", token: p.token })).json();
    expect(me.budget.spentToday).toBe(THREE.toString());
    const again = minuteResponse.parse((await minuteReq(t, p, { ...base, minute: 10, prev: null })).json());
    expect(again).toEqual({ kind: "covered", minute: 10, paymentHash: inv.paymentHash });
  });

  it("rejects a forged preimage", async () => {
    const { p, g, base } = await ready();
    const inv = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    const res = await call(t, {
      method: "POST",
      url: `/api/minutes/${inv.paymentHash}/result`,
      token: p.token,
      payload: { status: "Success", fee: "0", preimage: "0x" + randomBytes(32).toString("hex"), error: null },
    });
    expect(res.statusCode).toBe(400);
    expect((await progressRow(p.playerId, g.gameId)).paidMinutes).toBe(0);
    const noPreimage = await call(t, { method: "POST", url: `/api/minutes/${inv.paymentHash}/result`, token: p.token, payload: { status: "Success", fee: "0", preimage: null, error: null } });
    expect(noPreimage.statusCode).toBe(400);
  });

  it("hides another player's invoice", async () => {
    const { p, base } = await ready();
    const inv = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    const preimage = t.dev1.invoices.get(inv.paymentHash)!.preimage;
    const other = await newPlayer(t);
    const res = await call(t, { method: "POST", url: `/api/minutes/${inv.paymentHash}/result`, token: other.token, payload: { status: "Success", fee: "0", preimage, error: null } });
    expect(res.statusCode).toBe(404);
  });

  it("replaces a failed invoice only after cancel_invoice succeeded", async () => {
    const { p, base } = await ready();
    const inv = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    const inflight = await call(t, { method: "POST", url: `/api/minutes/${inv.paymentHash}/result`, token: p.token, payload: { status: "Inflight", fee: null, preimage: null, error: null } });
    expect(inflight.json().status).toBe("inflight");
    const failed = await call(t, { method: "POST", url: `/api/minutes/${inv.paymentHash}/result`, token: p.token, payload: { status: "Failed", fee: null, preimage: null, error: "no path found" } });
    expect(failed.json().status).toBe("failed");

    // Node unreachable and the old invoice not yet expired: no replacement.
    t.dev1.offline = true;
    const blocked = await minuteReq(t, p, { ...base, minute: 10, prev: null });
    expect(blocked.statusCode).toBe(503);
    expect(blocked.json().code).toBe("developer_node_offline");
    expect(await t.db.select().from(s.invoices)).toHaveLength(1);

    t.dev1.offline = false;
    const replacement = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    expect(replacement.paymentHash).not.toBe(inv.paymentHash);
    expect(t.dev1.invoiceStatus(inv.paymentHash)).toBe("Cancelled");
    const cancelIdx = t.dev1.calls.findIndex((c) => c.method === "cancel_invoice");
    const newIdx = t.dev1.calls.findLastIndex((c) => c.method === "new_invoice");
    expect(cancelIdx).toBeGreaterThan(-1);
    expect(cancelIdx).toBeLessThan(newIdx);
  });

  it("settles instead of replacing when the 'failed' invoice was in fact paid at the node", async () => {
    const { p, g, base } = await ready();
    const inv = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    await call(t, { method: "POST", url: `/api/minutes/${inv.paymentHash}/result`, token: p.token, payload: { status: "Failed", fee: null, preimage: null, error: "timeout" } });
    t.dev1.pay(inv.paymentHash);
    const res = minuteResponse.parse((await minuteReq(t, p, { ...base, minute: 10, prev: null })).json());
    expect(res).toEqual({ kind: "covered", minute: 10, paymentHash: inv.paymentHash });
    expect(t.dev1.count("new_invoice")).toBe(1);
    expect((await progressRow(p.playerId, g.gameId)).paidMinutes).toBe(1);
  });

  it("replaces an expiring invoice after cancelling it", async () => {
    const { p, base } = await ready();
    const inv = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    t.clock.advance(250_000);
    const next = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    expect(next.paymentHash).not.toBe(inv.paymentHash);
    expect(t.dev1.invoiceStatus(inv.paymentHash)).toBe("Cancelled");
  });
});

describe("routes and fallback", () => {
  it("retries through HTTP 429 bursts from the developer node and the hub", async () => {
    const { p, g, base } = await ready();
    t.hub.burst429 = 3;
    t.dev1.burst429 = 4;
    const inv = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    expect(t.net.holderOf(inv.paymentHash)).toBe(t.dev1);
    await pay(t, p, inv, { report: false });
    t.dev1.burst429 = 3;
    await t.jobs.run("minuteConfirmer");
    expect((await progressRow(p.playerId, g.gameId)).paidMinutes).toBe(1);
  });

  it("falls back to the hub when the developer node is offline, and pays the share out later", async () => {
    const g = await seedGame(t, { devPubkey: t.dev1.pubkey });
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    t.dev1.offline = true;
    const inv = await invoiceFor(t, p, { sessionId: ses.sessionId, slug: g.slug, minute: 10, prev: null });
    expect(t.net.holderOf(inv.paymentHash)).toBe(t.hub);
    expect(inv.invoiceAmount).toBe(THREE.toString());
    expect(inv.expectedFee).toBe("0");
    expect(inv.hopHints).toEqual([]);
    const share = splitCharge(THREE, 111_111n).invoiceAmount;
    const [payout] = await t.db.select().from(s.payouts);
    expect(payout).toMatchObject({ status: "pending", amount: share });

    await pay(t, p, inv);
    // The next minute goes straight to the hub without waiting on the dead node.
    const callsBefore = t.dev1.calls.length;
    const inv2 = await invoiceFor(t, p, { sessionId: ses.sessionId, slug: g.slug, minute: 11, prev: inv.paymentHash });
    expect(t.net.holderOf(inv2.paymentHash)).toBe(t.hub);
    expect(t.dev1.calls.length).toBe(callsBefore);

    const dev = await devToken(g.developerId);
    let dash = (await call(t, { method: "GET", url: `/api/dev/games/${g.gameId}/dashboard`, token: dev })).json();
    expect(dash.totals.owed).toBe(share.toString());
    expect(dash.totals.revenue).toBe(share.toString());
    expect(dash.totals.owndFee).toBe((THREE - share).toString());

    t.dev1.offline = false;
    await t.jobs.run("payouts");
    expect(t.hub.payments.size).toBe(1);
    const [keysend] = [...t.hub.payments.values()];
    expect(keysend).toMatchObject({ target: t.dev1.pubkey, amount: share });
    for (const v of t.hub.payments.values()) v.status = "Success";
    await t.jobs.run("payouts");
    dash = (await call(t, { method: "GET", url: `/api/dev/games/${g.gameId}/dashboard`, token: dev })).json();
    expect(dash.totals.owed).toBe("0");
  });

  it("parks a keysend with an unknown outcome and never resends it", async () => {
    const g = await seedGame(t, { devPubkey: t.dev1.pubkey, devUrl: null });
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    const inv = await invoiceFor(t, p, { sessionId: ses.sessionId, slug: g.slug, minute: 10, prev: null });
    expect(t.net.holderOf(inv.paymentHash)).toBe(t.hub);
    await pay(t, p, inv);
    let sends = 0;
    const original = t.hub.handle.bind(t.hub);
    t.hub.handle = (method, params) => {
      if (method === "send_payment") {
        sends++;
        original(method, params);
        throw new TypeError("socket hang up");
      }
      return original(method, params);
    };
    await t.jobs.run("payouts");
    await t.jobs.run("payouts");
    const [payout] = await t.db.select().from(s.payouts);
    expect(sends).toBe(1);
    expect(payout!.status).toBe("unknown");
  });

  it("uses the hub when the hub has no ready channel to the developer", async () => {
    t.hub.channels.splice(0);
    const { p, base } = await ready();
    const inv = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    expect(t.net.holderOf(inv.paymentHash)).toBe(t.hub);
  });

  it("answers developer_node_offline when no node can invoice", async () => {
    const { p, base } = await ready();
    t.dev1.offline = true;
    t.hub.offline = true;
    const res = await minuteReq(t, p, { ...base, minute: 10, prev: null });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("developer_node_offline");
    const rows = await t.db.select().from(s.invoices);
    expect(rows.every((r) => r.status === "abandoned")).toBe(true);
  });

  async function devToken(developerId: string): Promise<string> {
    const { newSecret, sha256Hex } = await import("../src/lib/util");
    const token = newSecret();
    await t.db.insert(s.developerTokens).values({ tokenHash: sha256Hex(token), developerId, createdAt: new Date(t.clock.now()), expiresAt: new Date(t.clock.now() + 3600_000) });
    return `od_${token}`;
  }
});

describe("minute confirmer", () => {
  it("settles Paid invoices once and records arrival", async () => {
    const { p, g, base } = await ready();
    const inv = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    await pay(t, p, inv, { report: false });
    await t.jobs.run("minuteConfirmer");
    await t.jobs.run("minuteConfirmer");
    const prog = await progressRow(p.playerId, g.gameId);
    expect(prog.paidMinutes).toBe(1);
    const [row] = await t.db.select().from(s.invoices).where(eq(s.invoices.paymentHash, inv.paymentHash));
    expect(row!.paidSource).toBe("node");
    expect(row!.arrivedAt).not.toBeNull();
  });

  it("records arrival after the page's Success without paying twice", async () => {
    const { p, g, base } = await ready();
    const inv = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    await pay(t, p, inv);
    let [row] = await t.db.select().from(s.invoices).where(eq(s.invoices.paymentHash, inv.paymentHash));
    expect(row!.arrivedAt).toBeNull();
    await t.jobs.run("minuteConfirmer");
    [row] = await t.db.select().from(s.invoices).where(eq(s.invoices.paymentHash, inv.paymentHash));
    expect(row!.arrivedAt).not.toBeNull();
    expect((await progressRow(p.playerId, g.gameId)).paidMinutes).toBe(1);
  });

  it("marks expired invoices and cancels open ones of ended sessions after the grace period", async () => {
    const { p, base } = await ready();
    const a = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    t.clock.advance(301_000);
    await t.jobs.run("minuteConfirmer");
    let [row] = await t.db.select().from(s.invoices).where(eq(s.invoices.paymentHash, a.paymentHash));
    expect(row!.status).toBe("expired");

    const ses2 = await openSession(t, p, base.slug);
    const b = await invoiceFor(t, p, { sessionId: ses2.sessionId, slug: base.slug, minute: 10, prev: null });
    await call(t, { method: "POST", url: `/api/sessions/${ses2.sessionId}/end`, token: p.token, payload: { reason: "quit", activeMs: 600_000 } });
    await t.jobs.run("minuteConfirmer");
    expect(t.dev1.invoiceStatus(b.paymentHash)).toBe("Open");
    t.clock.advance(31_000);
    await t.jobs.run("minuteConfirmer");
    expect(t.dev1.invoiceStatus(b.paymentHash)).toBe("Cancelled");
    [row] = await t.db.select().from(s.invoices).where(eq(s.invoices.paymentHash, b.paymentHash));
    expect(row!.status).toBe("cancelled");
  });

  it("marks invoices cancelled at the node", async () => {
    const { p, base } = await ready();
    const inv = await invoiceFor(t, p, { ...base, minute: 10, prev: null });
    t.dev1.invoices.get(inv.paymentHash)!.status = "Cancelled";
    await t.jobs.run("minuteConfirmer");
    const [row] = await t.db.select().from(s.invoices).where(eq(s.invoices.paymentHash, inv.paymentHash));
    expect(row!.status).toBe("cancelled");
  });
});

describe("credits, ownership and receipts", () => {
  it("uses a report credit before invoicing", async () => {
    const { p, base } = await ready();
    const rep = await call(t, { method: "POST", url: "/api/reports", token: p.token, payload: { slug: base.slug, sessionId: base.sessionId, reason: "black screen" } });
    expect(rep.json()).toEqual({ ok: true, creditGranted: true, review: false });
    const credit = minuteResponse.parse((await minuteReq(t, p, { ...base, minute: 10, prev: null })).json());
    expect(credit).toEqual({ kind: "credit", minute: 10 });
    expect(t.dev1.count("new_invoice")).toBe(0);
    const next = await invoiceFor(t, p, { ...base, minute: 11, prev: null });
    expect(next.paidIndex).toBe(1);
  });

  it("stops billing at the price and grants ownership", async () => {
    const g = await seedGame(t, { priceShannons: ckb(10), medianMinutes: 4, freeMinutes: 1 });
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    expect(ses.meter).toMatchObject({ freeMinutes: 1, paidMinutesToOwn: 2, minutesToOwn: 3 });
    await payMinutes(t, p, ses.sessionId, g.slug, 1, 3);
    const prog = await progressRow(p.playerId, g.gameId);
    expect(prog.paidShannons).toBe(ckb(10));
    expect(prog.ownedAt).not.toBeNull();
    const after = await minuteReq(t, p, { sessionId: ses.sessionId, slug: g.slug, minute: 3, prev: null });
    expect(after.statusCode).toBe(409);
    expect(after.json().code).toBe("owned");
    const hb = await call(t, { method: "POST", url: `/api/sessions/${ses.sessionId}/heartbeat`, token: p.token, payload: { activeMs: 150_000, minute: 2, lastInputAt: t.clock.now(), level: null, paused: [] } });
    // Ownership is announced per game over SSE and progress, never as a player-wide notice that could reach another game's page.
    expect(hb.json().notices.map((n: { kind: string }) => n.kind)).not.toContain("owned");
  });

  it("lists receipt rows for the drawer", async () => {
    const { p, base } = await ready();
    await call(t, { method: "POST", url: "/api/reports", token: p.token, payload: { slug: base.slug, sessionId: base.sessionId, reason: "it froze" } });
    await minuteReq(t, p, { ...base, minute: 10, prev: null });
    const inv = await invoiceFor(t, p, { ...base, minute: 11, prev: null });
    await pay(t, p, inv);
    await t.jobs.run("minuteConfirmer");
    const res = await call(t, { method: "GET", url: `/api/minutes?slug=${base.slug}`, token: p.token });
    const body = receiptsResponse.parse(res.json());
    expect(body.priceShannons).toBe(ckb(300).toString());
    expect(body.rows.map((r) => [r.minute, r.kind, r.status])).toEqual([
      [10, "credit", "paid"],
      [11, "paid", "paid"],
    ]);
    expect(body.rows[1]).toMatchObject({ paymentHash: inv.paymentHash, total: inv.total, route: "Hub -> developer node" });
    expect(body.rows[1]!.arrivedAt).not.toBeNull();
    const missing = await call(t, { method: "GET", url: `/api/minutes?slug=nope`, token: p.token });
    expect(missing.statusCode).toBe(404);
  });

  it("refuses minutes for a delisted game", async () => {
    const { p, g, base } = await ready();
    await t.db.update(s.games).set({ status: "delisted" }).where(eq(s.games.id, g.gameId));
    const res = await minuteReq(t, p, { ...base, minute: 10, prev: null });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("game_unavailable");
  });
});
