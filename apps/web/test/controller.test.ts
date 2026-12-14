import { SHIM_PROTOCOL } from "@ownd/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OwndApiError } from "../lib/api/errors";
import { MockApi } from "../lib/api/mock";
import { retryDelay } from "../lib/play/controller";
import { PaymentStore } from "../lib/play/payment-store";
import { TabHub } from "../lib/play/tabs";
import { MemoryKeyValue } from "../lib/storage";
import { FakeWallet } from "../lib/wallet/fake";
import { GAMES_BASE, MIN, ORIGIN, ready, rig, useClock, type Rig } from "./helpers";

beforeEach(() => useClock());
afterEach(() => {
  vi.useRealTimers();
});

/** Awaits a promise that needs fake time to pass (passkey dialogs, wallet calls). */
async function settle<T>(r: Rig, p: Promise<T>, ms = 600): Promise<T> {
  await r.wait(ms);
  return p;
}

/** Plays the free minutes and approves paying, leaving minute 10 paid and the game running. */
async function paying(r: Rig): Promise<void> {
  await r.play(10 * MIN);
  expect(r.c.getSnapshot().reason).toBe("consent");
  await settle(r, r.c.approve());
  await r.wait(1_000);
  expect(r.c.getSnapshot().running).toBe(true);
}

function paysFor(r: Rig, hash: string): number {
  return r.wallet.payCalls.filter((p) => p.paymentHash === hash).length;
}

describe("free minutes and consent", () => {
  it("plays the free minutes, pauses exactly at minute 10 for consent and fills nothing until paid", async () => {
    const r = await ready();
    expect(r.c.getSnapshot().statusLine).toMatch(/Wallet ready|setting up your wallet/);
    await r.play(10 * MIN + 30_000);
    const v = r.c.getSnapshot();
    expect(v.activeMs).toBe(10 * MIN);
    expect(v.reason).toBe("consent");
    expect(v.prompt.open).toBe(true);
    expect(v.ownership?.percent).toBe(9); // 10 of 110 minutes
    expect(v.ownership?.paidFraction).toBe(0);
    expect(r.wallet.payCalls).toHaveLength(0);
    expect(r.frame.last()).toMatchObject({ type: "pause", reason: "consent" });
  });

  it("one passkey approval starts paying; the ring fills only on the page's own Success", async () => {
    const r = await ready();
    await r.play(10 * MIN);
    r.wallet.holdPayments(true);
    await settle(r, r.c.approve());
    expect(r.wallet.status().passkey).toBe("registered");
    await r.wait(2_000);
    expect(r.wallet.payCalls).toHaveLength(1);
    expect(r.c.getSnapshot().ownership?.paidFraction).toBe(0); // in flight: nothing filled yet
    expect(r.c.getSnapshot().reason).toBe("awaiting-payment");
    r.wallet.holdPayments(false);
    await r.wait(1_500);
    const v = r.c.getSnapshot();
    expect(v.paidMinutes).toBe(1);
    expect(v.ownership?.paidFraction).toBeCloseTo(1 / 110);
    expect(v.running).toBe(true);
    expect(r.frame.last()).toMatchObject({ type: "resume" });
    expect(v.receipts.map((x) => x.minute)).toEqual([10]);
  });

  it("'Not now' keeps the game paused without paying", async () => {
    const r = await ready();
    await r.play(10 * MIN);
    r.c.declineConsent();
    await r.play(30_000);
    expect(r.c.getSnapshot().prompt.open).toBe(false);
    expect(r.c.getSnapshot().reason).toBe("consent");
    expect(r.wallet.payCalls).toHaveLength(0);
  });

  it("signs evidence for every minute and sends it in custom record 0x1", async () => {
    const r = await ready();
    await paying(r);
    const sent = r.wallet.payCalls[0];
    expect(sent?.customRecords["0x1"]).toMatch(/^0x[0-9a-f]+$/);
    const json = new TextDecoder().decode(Uint8Array.from((sent?.customRecords["0x1"] ?? "").slice(2).match(/../g) ?? [], (h) => parseInt(h, 16)));
    expect(JSON.parse(json).e).toMatchObject({ v: 1, game: "elevator-saga", minute: 10, active_s: 600 });
  });
});

describe("paying ahead", () => {
  it("pays the next minute at second 45 without ever pausing", async () => {
    const r = await ready();
    await paying(r);
    let pausedAtAnyPoint = false;
    for (let i = 0; i < 45; i++) {
      await r.play(2_000);
      if (!r.c.getSnapshot().running) pausedAtAnyPoint = true;
    }
    const v = r.c.getSnapshot();
    expect(pausedAtAnyPoint).toBe(false);
    expect(v.paidMinutes).toBe(2);
    expect(r.wallet.payCalls).toHaveLength(2);
    expect(v.activeMs).toBeGreaterThan(11 * MIN);
  });

  it("a slow payment pauses exactly at the boundary, then resumes on Success", async () => {
    const r = await ready();
    await paying(r);
    r.wallet.holdPayments(true);
    await r.play(MIN);
    let v = r.c.getSnapshot();
    expect(v.activeMs).toBe(11 * MIN);
    expect(v.reason).toBe("awaiting-payment");
    expect(r.frame.last()).toMatchObject({ type: "pause", reason: "awaiting-payment" });
    r.wallet.holdPayments(false);
    await r.play(2_000);
    v = r.c.getSnapshot();
    expect(v.running).toBe(true);
    expect(v.paidMinutes).toBe(2);
  });

  it("marks the arrived-at-developer tick from the event stream", async () => {
    const r = await ready();
    await paying(r);
    await r.wait(1_000);
    const row = r.c.getSnapshot().receipts[0];
    expect(row?.arrivedAt).not.toBeNull();
  });
});

describe("network cuts and reloads never double charge", () => {
  it("a cut mid-minute pauses at the boundary as a lost connection and recovers without re-paying", async () => {
    const r = await ready();
    await paying(r);
    r.wallet.holdPayments(true);
    await r.play(47_000); // minute 11 is in flight
    expect(r.wallet.payCalls).toHaveLength(2);
    const inflight = r.wallet.payCalls[1]?.paymentHash as string;
    r.wallet.setLink(false);
    r.host.setOnline(false);
    await r.play(30_000);
    let v = r.c.getSnapshot();
    expect(v.activeMs).toBe(11 * MIN);
    expect(v.reason).toBe("connection");
    r.host.setOnline(true);
    r.wallet.holdPayments(false);
    r.wallet.setLink(true);
    await r.play(4_000);
    v = r.c.getSnapshot();
    expect(v.running).toBe(true);
    expect(v.paidMinutes).toBe(2);
    expect(paysFor(r, inflight)).toBe(1);
  });

  it("waits for a steady link before paying after a cut between payments", async () => {
    const r = await ready();
    await paying(r);
    await r.play(20_000);
    r.wallet.setLink(false);
    await r.play(40_000);
    expect(r.c.getSnapshot().reason).toBe("connection");
    expect(r.wallet.payCalls).toHaveLength(1);
    r.wallet.setLink(true);
    await r.play(2_000);
    expect(r.wallet.payCalls).toHaveLength(1); // link not yet steady for 5 s
    await r.play(6_000);
    expect(r.wallet.payCalls).toHaveLength(2);
  });

  it("after a reload with an Inflight hash it asks the node first and never pays again", async () => {
    const kv = new MemoryKeyValue();
    const api = new MockApi(kv, { minuteMs: MIN, idleTimeoutMs: 30 * MIN }, { gamesBase: GAMES_BASE });
    const r1 = await ready({ kv, api, persistWallet: true });
    await paying(r1);
    r1.wallet.holdPayments(true);
    await r1.play(47_000);
    const hash = r1.wallet.payCalls[1]?.paymentHash as string;
    expect(new PaymentStore(kv).get(hash)?.state).toBe("inflight");
    r1.c.stop(); // reload: the page goes away with minute 11 in flight
    await r1.wallet.stop();

    const r2 = await ready({ kv, api, persistWallet: true, wallet: { holdPayments: true } });
    await r2.play(8_000);
    expect(r2.wallet.payCalls).toHaveLength(0); // reconciled, not re-paid
    expect(r2.c.getSnapshot().payment?.phase).toBe("confirming");
    r2.wallet.holdPayments(false);
    await r2.play(4_000);
    const v = r2.c.getSnapshot();
    expect(v.paidMinutes).toBe(2);
    expect(r2.wallet.payCalls).toHaveLength(0);
    expect(new PaymentStore(kv).get(hash)?.state).toBe("success");
  });

  it("treats a send that threw as unsent only after the node confirms it has no such payment", async () => {
    const r = await ready();
    await r.play(10 * MIN);
    r.wallet.throwOnNextPay();
    await settle(r, r.c.approve());
    await r.wait(500);
    expect(r.c.getSnapshot().paidMinutes).toBe(0);
    await r.play(4_000); // retry after 2 s
    expect(r.c.getSnapshot().paidMinutes).toBe(1);
    expect(r.wallet.payCalls).toHaveLength(2);
  });

  it("a minute the server already counts as paid shows as paid in the receipts at once", async () => {
    const kv = new MemoryKeyValue();
    const api = new MockApi(kv, { minuteMs: MIN, idleTimeoutMs: 30 * MIN }, { gamesBase: GAMES_BASE });
    const r1 = await ready({ kv, api, persistWallet: true });
    await paying(r1);
    r1.wallet.holdPayments(true);
    await r1.play(47_000);
    const hash = r1.wallet.payCalls[1]?.paymentHash as string;
    r1.c.stop(); // the page goes away; the node settles the payment after it is gone
    r1.wallet.settle(hash, "Success");
    await r1.wallet.stop();

    const requests = vi.spyOn(api, "requestMinute");
    const r2 = await ready({ kv, api, persistWallet: true });
    await r2.play(10_000); // a steady link first, then minute 11 is asked for
    expect(await requests.mock.results.find((x) => x.type === "return")?.value).toMatchObject({ kind: "covered", minute: 11 });
    expect(r2.wallet.payCalls).toHaveLength(0);
    const v = r2.c.getSnapshot();
    expect(v.paidMinutes).toBe(2);
    expect(v.receipts.find((x) => x.minute === 11)).toMatchObject({ paymentHash: hash, status: "paid" });
  });

  it("a receipt row's total is the invoice amount plus the fee the node actually paid", async () => {
    const r = await ready();
    await r.play(10 * MIN);
    const pay = r.wallet.pay.bind(r.wallet);
    vi.spyOn(r.wallet, "pay").mockImplementation(async (req) => {
      const o = await pay(req);
      return { ...o, fee: o.fee === null ? null : o.fee - 1n }; // the route was cheaper than expected
    });
    vi.spyOn(r.wallet, "getPayment").mockImplementation(async (h) => {
      const o = await FakeWallet.prototype.getPayment.call(r.wallet, h);
      return o && { ...o, fee: o.fee === null ? null : o.fee - 1n };
    });
    vi.spyOn(r.api, "receipts").mockRejectedValue(new Error("offline")); // keep the page's own rows
    await settle(r, r.c.approve());
    await r.wait(1_000);
    const row = r.c.getSnapshot().receipts.find((x) => x.minute === 10);
    expect(row).toBeDefined();
    expect(BigInt(row!.total)).toBe(BigInt(row!.invoiceAmount) + BigInt(row!.fee));
  });

  /** Leaves minute 11 admitted by the node (held Inflight) but stored as "sending" with the server still at "invoiced": the tab died in between. */
  async function diedWhileSending(o: { passkeyLocks?: boolean } = {}) {
    const kv = new MemoryKeyValue();
    const api = new MockApi(kv, { minuteMs: MIN, idleTimeoutMs: 30 * MIN }, { gamesBase: GAMES_BASE });
    const r1 = await ready({ kv, api, persistWallet: true, wallet: { passkeyLocks: o.passkeyLocks } });
    await paying(r1);
    r1.wallet.holdPayments(true);
    await r1.play(47_000);
    const hash = r1.wallet.payCalls[1]?.paymentHash as string;
    const store = new PaymentStore(kv);
    store.put({ ...store.get(hash)!, state: "sending" });
    const db = api.inspect() as unknown as { minutes: Array<{ paymentHash: string; status: string }> };
    db.minutes.find((m) => m.paymentHash === hash)!.status = "invoiced";
    r1.c.stop();
    await r1.wallet.stop();
    return { kv, api, hash };
  }

  it("keeps a stored 'sending' hash while a passkey-locked wallet cannot answer, and never pays it again after unlock", async () => {
    const { kv, api, hash } = await diedWhileSending({ passkeyLocks: true });
    const r2 = await ready({ kv, api, persistWallet: true, wallet: { passkeyLocks: true, holdPayments: true } });
    expect(r2.c.getSnapshot().needsUnlock).toBe(true);
    expect(new PaymentStore(kv).get(hash)?.state).toBe("sending"); // a lookup that threw says nothing
    await settle(r2, r2.c.unlockWallet(), 1_500);
    await r2.play(8_000);
    expect(paysFor(r2, hash)).toBe(0);
    expect(new PaymentStore(kv).get(hash)?.state).toBe("inflight"); // reconciled once the node runs
    r2.wallet.holdPayments(false);
    await r2.play(4_000);
    expect(paysFor(r2, hash)).toBe(0);
    expect(r2.c.getSnapshot().paidMinutes).toBe(2);
    expect(new PaymentStore(kv).get(hash)?.state).toBe("success");
  });

  it("never pays a stored 'sending' hash while the node's lookup fails, only retries the lookup", async () => {
    const { kv, api, hash } = await diedWhileSending();
    const r2 = await rig({ kv, api, persistWallet: true, wallet: { holdPayments: true } });
    const real = r2.wallet.getPayment.bind(r2.wallet);
    let failing = true;
    vi.spyOn(r2.wallet, "getPayment").mockImplementation(async (h) => {
      if (failing) throw new Error("Worker did not answer");
      return real(h);
    });
    r2.game("ready");
    await r2.play(12_000);
    expect(paysFor(r2, hash)).toBe(0);
    expect(new PaymentStore(kv).get(hash)?.state).toBe("sending");
    expect(r2.c.meterState()?.blocker).toBeNull(); // not a failed payment: the node just could not answer yet
    failing = false;
    r2.wallet.holdPayments(false);
    await r2.play(12_000);
    expect(paysFor(r2, hash)).toBe(0);
    expect(r2.c.getSnapshot().paidMinutes).toBe(2);
    expect(new PaymentStore(kv).get(hash)?.state).toBe("success");
  });
});

describe("failures", () => {
  it("retries after 2 s and 4 s, then pauses with 'Payment didn't go through' until the player tries again", async () => {
    expect([retryDelay(1), retryDelay(2), retryDelay(3)]).toEqual([0, 2_000, 4_000]);
    const r = await ready();
    await r.play(10 * MIN);
    r.wallet.failNext(3);
    await settle(r, r.c.approve()); // attempt 1 at ~0.5 s fails at once
    expect(r.wallet.payCalls).toHaveLength(1);
    await r.wait(1_800); // 2.4 s: still waiting out the 2 s backoff
    expect(r.wallet.payCalls).toHaveLength(1);
    await r.wait(400); // 2.8 s: attempt 2
    expect(r.wallet.payCalls).toHaveLength(2);
    await r.wait(3_500); // 6.3 s: still waiting out the 4 s backoff
    expect(r.wallet.payCalls).toHaveLength(2);
    await r.wait(500); // 6.8 s: attempt 3
    expect(r.wallet.payCalls).toHaveLength(3);
    expect(r.c.getSnapshot().reason).toBe("payment-failed");
    r.c.resume();
    await r.wait(1_500);
    expect(r.c.getSnapshot().running).toBe(true);
    expect(r.c.getSnapshot().paidMinutes).toBe(1);
  });

  it("a dropped watchtower link restarts the node and the minute is paid on the retry", async () => {
    const r = await ready();
    await r.play(10 * MIN);
    vi.spyOn(r.api, "requestMinute").mockRejectedValueOnce(new OwndApiError("watchtower_offline", "Reconnecting your wallet's watchtower before the next minute.", 503));
    await settle(r, r.c.approve());
    expect(r.wallet.watchtowerReconnects).toBe(1);
    expect(r.wallet.payCalls).toHaveLength(0); // nothing paid over the dead link
    await r.wait(4_000);
    expect(r.wallet.payCalls).toHaveLength(1);
    expect(r.c.getSnapshot().paidMinutes).toBe(1);
    expect(r.c.getSnapshot().reason).not.toBe("payment-failed");
  });

  it("a low channel balance pauses with 'Your wallet is low'", async () => {
    const r = await ready();
    await r.play(10 * MIN);
    r.wallet.setLocalBalance(101n * 100_000_000n);
    await settle(r, r.c.approve());
    await r.wait(1_000);
    expect(r.c.getSnapshot().reason).toBe("wallet-low");
  });

  it("pauses at the daily budget, notifies at 50%, and continues once the budget is raised", async () => {
    const r = await ready({ mock: { dailyBudgetCents: 5 } });
    await paying(r); // 3 of 5 CKB used
    expect(r.c.getSnapshot().notices.map((n) => n.kind)).toContain("budget50");
    await r.play(MIN);
    let v = r.c.getSnapshot();
    expect(v.reason).toBe("budget");
    expect(v.activeMs).toBe(11 * MIN);
    await r.c.setBudget(300);
    await r.play(2_000);
    v = r.c.getSnapshot();
    expect(v.running).toBe(true);
    expect(v.paidMinutes).toBe(2);
    expect(v.budget?.dailyLimit).toBe(String(300n * 100_000_000n));
  });
});

describe("pauses and the game frame", () => {
  it("pauses while the tab is hidden and tells the game, with the game origin as targetOrigin", async () => {
    const r = await ready();
    await r.play(5_000);
    r.host.setHidden(true);
    const before = r.c.getSnapshot().activeMs;
    await r.play(10_000);
    expect(r.c.getSnapshot().activeMs).toBe(before);
    expect(r.c.getSnapshot().reason).toBe("hidden");
    expect(r.frame.sent.at(-1)).toEqual({ msg: { proto: SHIM_PROTOCOL, type: "pause", reason: "hidden" }, origin: ORIGIN });
    r.host.setHidden(false);
    await r.play(2_000);
    expect(r.frame.sent.at(-1)?.msg).toEqual({ proto: SHIM_PROTOCOL, type: "resume" });
  });

  it("flags a game that stops sending frames, and recovers when frames return", async () => {
    const r = await ready();
    await r.play(4_000);
    await r.play(12_000, { frames: false });
    expect(r.c.getSnapshot().reason).toBe("unresponsive");
    r.game("frame");
    await r.wait(300);
    expect(r.c.getSnapshot().running).toBe(true);
  });

  it("ignores messages from a wrong origin, a wrong frame or with a malformed body", async () => {
    const r = await rig();
    r.host.message("https://evil.example", r.frame, { proto: SHIM_PROTOCOL, type: "ready", shim: "x" });
    r.host.message(ORIGIN, {}, { proto: SHIM_PROTOCOL, type: "ready", shim: "x" });
    r.host.message(ORIGIN, r.frame, { proto: "other/1", type: "ready", shim: "x" });
    r.host.message(ORIGIN, r.frame, "ready");
    await r.wait(2_000);
    expect(r.c.getSnapshot().reason).toBe("not-ready");
    expect(r.c.getSnapshot().activeMs).toBe(0);
    r.game("ready");
    await r.wait(1_000);
    expect(r.c.getSnapshot().running).toBe(true);
  });

  it("user pause and resume", async () => {
    const r = await ready();
    r.c.pause();
    await r.play(5_000);
    expect(r.c.getSnapshot().reason).toBe("user");
    expect(r.c.getSnapshot().activeMs).toBeLessThan(1_500);
    r.c.resume();
    await r.play(2_000);
    expect(r.c.getSnapshot().running).toBe(true);
  });
});

describe("crash make-good", () => {
  it("shows the crash notice and covers the next minute with a free credit", async () => {
    const kv = new MemoryKeyValue();
    const api = new MockApi(kv, { minuteMs: MIN, idleTimeoutMs: 30 * MIN }, { gamesBase: GAMES_BASE });
    const r1 = await ready({ kv, api });
    await paying(r1);
    await r1.play(30_000);
    // The tab is killed: no end, no beacon.
    (r1.c as unknown as { stopSession(): void }).stopSession();
    await r1.c.getSnapshot();

    const r2 = await ready({ kv, api });
    const crash = r2.c.getSnapshot().notices.find((n) => n.kind === "crash");
    expect(crash?.title).toBe("Crashed at minute 11 - your next minute is free");
    await r2.play(MIN);
    const v = r2.c.getSnapshot();
    expect(v.paidMinutes).toBe(1);
    expect(v.receipts.some((x) => x.kind === "credit" && x.minute === 11)).toBe(true);
    expect(v.running).toBe(true);
  });
});

describe("ownership", () => {
  it("stops billing at the price, celebrates once and mints the licence with the player's wallet", async () => {
    const r = await ready({ mock: { progress: { "elevator-saga": { paidMinutes: 99, activeMinutes: 109 } } } });
    expect(r.c.getSnapshot().consent).toBe(true);
    await r.play(50_000);
    let v = r.c.getSnapshot();
    expect(v.owned).toBe(true);
    expect(v.celebration).toBe(true);
    expect(v.ownership?.percent).toBe(100);
    expect(v.statusLine).toMatch(/^Owned/);
    const pays = r.wallet.payCalls.length;
    r.host.setHidden(true);
    await r.play(3 * MIN, { input: false });
    expect(r.wallet.payCalls).toHaveLength(pays);
    expect(r.c.getSnapshot().running).toBe(true);

    const minting = r.c.mintLicence();
    await r.wait(2_000);
    await minting;
    v = r.c.getSnapshot();
    expect(v.mint.step).toBe("done");
    expect(v.licence?.sporeId).toMatch(/^0x[0-9a-f]{64}$/);
    r.c.dismissCelebration();

    // A returning owner plays with no meter and no second celebration.
    r.c.stop();
    const again = await ready({ kv: r.kv, api: r.api });
    expect(again.c.getSnapshot().owned).toBe(true);
    expect(again.c.getSnapshot().celebration).toBe(false);
    expect(again.c.getSnapshot().licence?.sporeId).toBe(v.licence?.sporeId);
  });
});

describe("two tabs", () => {
  it("the second tab shows 'Open in another tab' and can take over", async () => {
    const hub = new TabHub();
    const kv = new MemoryKeyValue();
    const api = new MockApi(kv, { minuteMs: MIN, idleTimeoutMs: 30 * MIN }, { gamesBase: GAMES_BASE });
    const first = await ready({ hub, kv, api });
    const second = await rig({ hub, kv, api });
    expect(second.c.getSnapshot().stage).toBe("other-tab");
    expect(second.c.getSnapshot().otherTab).toBe("blocked");
    const taking = second.c.takeOver();
    await second.wait(2_000);
    await taking;
    expect(first.c.getSnapshot().otherTab).toBe("moved");
    expect(first.c.getSnapshot().stage).toBe("other-tab");
    expect(second.c.getSnapshot().stage).toBe("playing");
  });

  it("a heartbeat that comes back after the hand-over never takes the session back", async () => {
    const hub = new TabHub();
    const kv = new MemoryKeyValue();
    const api = new MockApi(kv, { minuteMs: MIN, idleTimeoutMs: 30 * MIN }, { gamesBase: GAMES_BASE });
    const first = await ready({ hub, kv, api });
    const firstSession = first.c.getSnapshot().sessionId as string;
    const realHeartbeat = api.heartbeat.bind(api);
    vi.spyOn(api, "heartbeat").mockImplementation(async (id, req) => {
      if (id === firstSession) await new Promise((r) => setTimeout(r, 5_000)); // a slow network
      return realHeartbeat(id, req);
    });
    const starts = vi.spyOn(api, "startSession");
    const second = await rig({ hub, kv, api });
    await first.play(15_000); // the heartbeat is on its way
    const taking = second.c.takeOver();
    await second.wait(2_000);
    await taking;
    second.game("ready");
    await second.play(20_000); // the late heartbeat answers "this session has ended"
    expect(first.c.getSnapshot().stage).toBe("other-tab");
    expect(first.c.getSnapshot().otherTab).toBe("moved");
    expect(second.c.getSnapshot().stage).toBe("playing");
    expect(second.c.getSnapshot().running).toBe(true);
    expect(api.inspect().sessions[second.c.getSnapshot().sessionId as string]?.endedAt).toBeNull();
    expect(starts.mock.calls.map(([req]) => req.takeover)).toEqual([true]); // only "Play here instead"
  });
});

describe("session end", () => {
  it("quitting returns the session receipt", async () => {
    const r = await ready();
    await paying(r);
    await r.play(2 * MIN);
    await r.c.quit();
    const v = r.c.getSnapshot();
    expect(v.stage).toBe("ended");
    expect(v.receipt).toMatchObject({ paidMinutes: 3, percentOwned: 11 });
    expect(Math.round(v.receipt?.minutesPlayed ?? 0)).toBe(12);
    expect(r.frame.last()).toMatchObject({ type: "pause" });
  });

  it("a payment that succeeds after quitting never resumes the game behind the receipt", async () => {
    const r = await ready();
    await paying(r);
    r.wallet.holdPayments(true);
    await r.play(47_000); // minute 11 is in flight
    const hash = r.wallet.payCalls[1]?.paymentHash as string;
    await r.c.quit();
    const after = r.frame.sent.length;
    r.wallet.settle(hash, "Success");
    await r.wait(3_000);
    expect(r.frame.sent.slice(after).map((s) => s.msg.type)).not.toContain("resume");
    expect(r.c.getSnapshot().running).toBe(false);
    expect(r.c.getSnapshot().stage).toBe("ended");
  });

  it("ends the session with a beacon on pagehide", async () => {
    const r = await ready();
    await r.play(10_000);
    r.host.pageHide();
    const s = Object.values(r.api.inspect().sessions)[0];
    expect(s?.endedAt).not.toBeNull();
  });
});

describe("wallet setup", () => {
  it("hands the session's hub to the wallet, which is sponsored through the API and opens its channel", async () => {
    const r = await ready();
    expect(r.hubs).toEqual([{ pubkey: expect.stringMatching(/^0[23]/), peerAddress: expect.any(String) }]);
    const player = Object.values(r.api.inspect().players)[0];
    expect(player?.sponsor.status).toBe("sent");
    expect(r.wallet.status().phase).toBe("ready");
    expect(r.c.getSnapshot().statusLine).toMatch(/^Wallet ready - 10 free minutes left/);
  });

  it("records the passkey (credential id and PRF salt) after the approval", async () => {
    const r = await ready();
    await r.play(10 * MIN);
    await settle(r, r.c.approve());
    expect(Object.values(r.api.inspect().players)[0]?.passkey?.credentialId).toMatch(/^fake-cred-/);
  });
});

describe("hidden tabs", () => {
  it("sends a heartbeat at once on every visibility change", async () => {
    const r = await ready();
    const beat = vi.spyOn(r.api, "heartbeat");
    r.host.setHidden(true);
    expect(beat).toHaveBeenCalledTimes(1);
    expect(beat.mock.calls[0]?.[1].paused).toContain("hidden");
    r.host.setHidden(false);
    expect(beat).toHaveBeenCalledTimes(2);
  });

  it("never flags an owner's hidden tab as unresponsive (the shim sends no frames while hidden)", async () => {
    const r = await ready({ mock: { progress: { "elevator-saga": { paidMinutes: 100, activeMinutes: 110 } } } });
    expect(r.c.getSnapshot().owned).toBe(true);
    r.host.setHidden(true);
    await r.play(30_000, { frames: false });
    expect(r.c.getSnapshot().reasons).not.toContain("unresponsive");
    r.host.setHidden(false);
    await r.play(4_000, { frames: false });
    expect(r.c.getSnapshot().reasons).not.toContain("unresponsive");
  });
});

describe("passkey-locked wallets, server-closed sessions and the funnel", () => {
  it("a reloaded page with a passkey-protected wallet asks to unlock before paying", async () => {
    const kv = new MemoryKeyValue();
    const api = new MockApi(kv, { minuteMs: MIN, idleTimeoutMs: 30 * MIN }, { gamesBase: GAMES_BASE });
    const r1 = await ready({ kv, api, persistWallet: true, wallet: { passkeyLocks: true } });
    await paying(r1);
    r1.c.stop();
    await r1.wallet.stop();

    const r2 = await ready({ kv, api, persistWallet: true, wallet: { passkeyLocks: true } });
    expect(r2.c.getSnapshot().needsUnlock).toBe(true);
    expect(r2.c.getSnapshot().statusLine).toBe("Wallet locked - unlock it with your passkey");
    await r2.play(MIN);
    expect(r2.c.getSnapshot().reason).toBe("wallet-setup");
    expect(r2.wallet.payCalls).toHaveLength(0);
    await settle(r2, r2.c.unlockWallet(), 1_500);
    await r2.play(8_000);
    expect(r2.c.getSnapshot().needsUnlock).toBe(false);
    expect(r2.c.getSnapshot().running).toBe(true);
    expect(r2.c.getSnapshot().paidMinutes).toBe(2);
  });

  it("quietly starts a new session when the server closed the old one", async () => {
    const r = await ready();
    await r.play(20_000);
    const first = r.c.getSnapshot().sessionId as string;
    r.api.closeSession(first);
    await r.play(16_000); // the next heartbeat learns the session has ended
    const v = r.c.getSnapshot();
    expect(v.sessionId).not.toBe(first);
    expect(v.stage).toBe("playing");
    expect(v.running).toBe(true);
    expect(v.activeMs).toBeGreaterThan(20_000);
  });

  it("renewing a server-closed session or playing again never asks the server to take over", async () => {
    const r = await ready();
    const starts = vi.spyOn(r.api, "startSession");
    await r.play(20_000);
    r.api.closeSession(r.c.getSnapshot().sessionId as string);
    await r.play(16_000);
    expect(starts).toHaveBeenCalledTimes(1);
    await r.c.quit();
    const again = r.c.playAgain();
    await r.wait(1_000);
    await again;
    expect(r.c.getSnapshot().stage).toBe("playing");
    expect(starts.mock.calls.map(([req]) => req.takeover)).toEqual([false, false]);
  });

  it("posts no funnel stages itself: the server records everything after pressed Play", async () => {
    const r = await ready();
    const funnel = vi.spyOn(r.api, "funnel");
    await paying(r);
    await r.play(2 * MIN);
    expect(funnel).not.toHaveBeenCalled();
    const stages = r.api.inspect().funnel.map((f) => f.stage);
    expect(stages).toEqual(expect.arrayContaining(["channel_ready", "first_paid_minute", "paid_minutes"]));
  });
});

describe("ownership never leaks between games", () => {
  it("a player-wide 'owned' notice (for another game) does not mark this game owned", async () => {
    const r = await ready();
    await paying(r);
    const db = r.api.inspect() as unknown as { pendingNotices: Record<string, Array<{ kind: string; message: string }>>; players: Record<string, unknown> };
    const playerId = Object.keys(db.players)[0]!;
    (db.pendingNotices[playerId] ??= []).push({ kind: "owned", message: "You own Some Other Game" });
    await r.play(20_000); // at least one heartbeat delivers the notice
    expect(db.pendingNotices[playerId] ?? []).toHaveLength(0);
    expect(r.c.getSnapshot().owned).toBe(false);
  });
});
