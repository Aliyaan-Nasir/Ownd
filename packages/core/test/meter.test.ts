import { describe, expect, it } from "vitest";
import {
  coveredMinutes,
  initMeter,
  isRunning,
  meterConfig,
  primaryReason,
  step,
  type MeterEffect,
  type MeterEvent,
  type MeterState,
} from "../src";

const MIN = 60_000;
const cfg = meterConfig({ freeMinutes: 10, paidMinutesToOwn: 100 });

/** Small driver: a fake clock plus a log of effects. */
class Harness {
  now = 1_000_000;
  effects: MeterEffect[] = [];
  s: MeterState;
  constructor(init: Partial<Parameters<typeof initMeter>[1]> = {}, c = cfg) {
    this.s = initMeter(c, { now: this.now, ...init });
    this.send({ type: "tick", now: this.now });
  }
  send(ev: MeterEvent): MeterEffect[] {
    const r = step(this.s, ev);
    this.s = r.state;
    this.effects.push(...r.effects);
    return r.effects;
  }
  /** Advances the clock in 250 ms ticks, sending input every second so the player is never idle. */
  play(ms: number, opts: { input?: boolean } = {}): void {
    const end = this.now + ms;
    while (this.now < end) {
      this.now = Math.min(this.now + 250, end);
      if (opts.input !== false && this.now % 1000 === 0) this.send({ type: "input", now: this.now });
      this.send({ type: "tick", now: this.now });
    }
  }
  pays(): Extract<MeterEffect, { type: "pay" }>[] {
    return this.effects.filter((e): e is Extract<MeterEffect, { type: "pay" }> => e.type === "pay");
  }
  ready(): this {
    this.send({ type: "game-ready", now: this.now });
    return this;
  }
  walletUp(): this {
    this.send({ type: "wallet", ready: true, now: this.now });
    this.send({ type: "link", up: true, now: this.now });
    return this;
  }
}

describe("free minutes", () => {
  it("does not count time before the game is ready", () => {
    const h = new Harness();
    h.play(5_000);
    expect(h.s.activeMs).toBe(0);
    expect(primaryReason(h.s)).toBe("not-ready");
  });

  it("plays 10 free minutes then pauses exactly at the boundary for consent", () => {
    const h = new Harness().ready().walletUp();
    h.play(11 * MIN);
    expect(h.s.activeMs).toBe(10 * MIN);
    expect(primaryReason(h.s)).toBe("consent");
    expect(h.pays()).toHaveLength(0);
  });

  it("starts paying after consent and resumes when the minute is covered", () => {
    const h = new Harness().ready().walletUp();
    h.play(10 * MIN);
    h.send({ type: "consent", now: h.now });
    expect(h.pays()).toEqual([{ type: "pay", minute: 10, attempt: 1 }]);
    expect(primaryReason(h.s)).toBe("awaiting-payment");
    h.send({ type: "minute-covered", minute: 10, kind: "paid", now: h.now });
    expect(isRunning(h.s)).toBe(true);
    h.play(30_000);
    expect(h.s.activeMs).toBe(10 * MIN + 30_000);
  });
});

describe("paying ahead", () => {
  function paying(): Harness {
    const h = new Harness({ consent: true }).ready().walletUp();
    h.play(10 * MIN);
    h.send({ type: "minute-covered", minute: 10, kind: "paid", now: h.now });
    h.effects = [];
    return h;
  }

  it("pays the next minute at second 45 without pausing", () => {
    const h = paying();
    h.play(44_000);
    expect(h.pays()).toHaveLength(0);
    h.play(1_000);
    expect(h.pays()).toEqual([{ type: "pay", minute: 11, attempt: 1 }]);
    expect(isRunning(h.s)).toBe(true);
    h.send({ type: "minute-covered", minute: 11, kind: "paid", now: h.now });
    h.play(30_000);
    expect(isRunning(h.s)).toBe(true);
    expect(h.s.activeMs).toBe(11 * MIN + 15_000);
  });

  it("pauses exactly at the boundary while the payment is in flight, never playing an unpaid second", () => {
    const h = paying();
    h.play(45_000);
    h.send({ type: "payment-started", minute: 11, now: h.now });
    h.play(60_000);
    expect(h.s.activeMs).toBe(11 * MIN);
    expect(primaryReason(h.s)).toBe("awaiting-payment");
    h.send({ type: "minute-covered", minute: 11, kind: "paid", now: h.now });
    expect(isRunning(h.s)).toBe(true);
  });

  it("never asks for the same minute twice while one is pending", () => {
    const h = paying();
    h.play(3 * MIN);
    expect(h.pays()).toHaveLength(1);
  });

  it("ignores duplicate and out-of-order coverage", () => {
    const h = paying();
    h.send({ type: "minute-covered", minute: 10, kind: "paid", now: h.now });
    h.send({ type: "minute-covered", minute: 13, kind: "paid", now: h.now });
    expect(h.s.paidMinutes).toBe(1);
    expect(coveredMinutes(h.s)).toBe(11);
  });
});

describe("pauses", () => {
  it("stops counting while hidden and resumes when visible", () => {
    const h = new Harness().ready();
    h.play(10_000);
    h.send({ type: "visibility", hidden: true, now: h.now });
    h.play(20_000);
    expect(h.s.activeMs).toBe(10_000);
    expect(primaryReason(h.s)).toBe("hidden");
    h.send({ type: "visibility", hidden: false, now: h.now });
    h.play(5_000);
    expect(h.s.activeMs).toBe(15_000);
  });

  it("goes idle after the timeout without input and resumes on input", () => {
    const h = new Harness().ready();
    h.play(61_000, { input: false });
    expect(primaryReason(h.s)).toBe("idle");
    expect(h.s.activeMs).toBe(60_000);
    h.send({ type: "input", now: h.now });
    h.play(1_000);
    expect(isRunning(h.s)).toBe(true);
  });

  it("does not count a long gap between ticks (laptop sleep)", () => {
    const h = new Harness().ready();
    h.play(1_000);
    h.now += 3_600_000;
    h.send({ type: "input", now: h.now });
    h.send({ type: "tick", now: h.now });
    expect(h.s.activeMs).toBeLessThanOrEqual(1_000 + cfg.maxTickGapMs);
  });

  it("user pause and resume", () => {
    const h = new Harness().ready();
    h.send({ type: "user-pause", now: h.now });
    h.play(5_000);
    expect(h.s.activeMs).toBe(0);
    h.send({ type: "user-resume", now: h.now });
    h.play(5_000);
    expect(h.s.activeMs).toBe(5_000);
  });

  it("pauses for another tab and an unresponsive game", () => {
    const h = new Harness().ready();
    h.send({ type: "other-tab", active: true, now: h.now });
    h.send({ type: "game-unresponsive", unresponsive: true, now: h.now });
    expect(primaryReason(h.s)).toBe("other-tab");
    h.send({ type: "other-tab", active: false, now: h.now });
    expect(primaryReason(h.s)).toBe("unresponsive");
  });
});

describe("network and wallet", () => {
  it("waits for the wallet at the boundary", () => {
    const h = new Harness({ consent: true }).ready();
    h.play(10 * MIN);
    expect(primaryReason(h.s)).toBe("wallet-setup");
    h.walletUp();
    expect(h.pays()).toHaveLength(0); // link not yet stable
    h.play(5_000);
    expect(h.pays()).toEqual([{ type: "pay", minute: 10, attempt: 1 }]);
  });

  it("keeps the prepaid minute running through a cut and pays only after a stable link", () => {
    const h = new Harness({ consent: true }).ready().walletUp();
    h.play(10 * MIN);
    h.send({ type: "minute-covered", minute: 10, kind: "paid", now: h.now });
    h.play(20_000);
    h.send({ type: "link", up: false, now: h.now });
    h.effects = [];
    h.play(40_000);
    expect(h.s.activeMs).toBe(11 * MIN);
    expect(primaryReason(h.s)).toBe("connection");
    expect(h.pays()).toHaveLength(0);
    h.send({ type: "link", up: true, now: h.now });
    h.play(4_000);
    expect(h.pays()).toHaveLength(0);
    h.play(1_500);
    expect(h.pays()).toEqual([{ type: "pay", minute: 11, attempt: 1 }]);
  });
});

describe("failures", () => {
  function atBoundary(): Harness {
    const h = new Harness({ consent: true }).ready().walletUp();
    h.play(10 * MIN);
    h.effects = [];
    return h;
  }

  it("retries a retryable failure up to three attempts, then pauses with a clear reason", () => {
    const h = new Harness({ consent: true }).ready().walletUp();
    h.play(9 * MIN + 45_000);
    expect(h.pays()).toEqual([{ type: "pay", minute: 10, attempt: 1 }]);
    h.send({ type: "payment-failed", minute: 10, failure: "retryable", now: h.now });
    h.send({ type: "payment-failed", minute: 10, failure: "retryable", now: h.now });
    h.send({ type: "payment-failed", minute: 10, failure: "retryable", now: h.now });
    expect(h.pays().map((p) => p.attempt)).toEqual([1, 2, 3]);
    expect(h.s.blocker).toBe("payment-failed");
    expect(isRunning(h.s)).toBe(true); // the free minute still runs
    h.play(MIN);
    expect(primaryReason(h.s)).toBe("payment-failed");
    h.send({ type: "user-resume", now: h.now });
    expect(h.pays().at(-1)).toEqual({ type: "pay", minute: 10, attempt: 1 });
  });

  it("pauses for the daily budget and continues once raised", () => {
    const h = atBoundary();
    h.send({ type: "payment-failed", minute: 10, failure: "budget", now: h.now });
    expect(primaryReason(h.s)).toBe("budget");
    h.send({ type: "unblock", blocker: "budget", now: h.now });
    expect(h.pays().at(-1)).toEqual({ type: "pay", minute: 10, attempt: 1 });
  });

  it("pauses when the wallet is low", () => {
    const h = atBoundary();
    h.send({ type: "payment-failed", minute: 10, failure: "wallet-low", now: h.now });
    expect(primaryReason(h.s)).toBe("wallet-low");
  });

  it("ignores failures for a minute that is not pending", () => {
    const h = atBoundary();
    h.send({ type: "payment-failed", minute: 42, failure: "fatal", now: h.now });
    expect(h.s.blocker).toBeNull();
  });
});

describe("credits and ownership", () => {
  it("covers a minute with a crash credit without counting it toward ownership", () => {
    const h = new Harness({ consent: true, paidMinutes: 5 }).ready().walletUp();
    h.play(15 * MIN);
    h.send({ type: "minute-covered", minute: 15, kind: "credit", now: h.now });
    expect(h.s.paidMinutes).toBe(5);
    expect(h.s.creditsUsed).toBe(1);
    expect(coveredMinutes(h.s)).toBe(16);
  });

  it("stops billing at the cap and emits owned once", () => {
    const h = new Harness({ consent: true, paidMinutes: 99, activeMs: 109 * MIN }).ready().walletUp();
    h.play(50_000);
    expect(h.pays()).toEqual([{ type: "pay", minute: 109, attempt: 1 }]);
    h.send({ type: "minute-covered", minute: 109, kind: "paid", now: h.now });
    expect(h.effects.filter((e) => e.type === "owned")).toHaveLength(1);
    expect(h.s.owned).toBe(true);
    h.send({ type: "visibility", hidden: true, now: h.now });
    h.play(5 * MIN, { input: false });
    expect(isRunning(h.s)).toBe(true);
    expect(h.pays()).toHaveLength(1);
  });

  it("a returning owner plays with no meter at all", () => {
    const h = new Harness({ paidMinutes: 100 });
    expect(h.s.owned).toBe(true);
    expect(isRunning(h.s)).toBe(true);
    h.play(3 * MIN);
    expect(h.pays()).toHaveLength(0);
  });
});

describe("invariants under random events", () => {
  it("never plays past the covered boundary, never has two payments, pays only the next minute", () => {
    let seed = 42;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let run = 0; run < 40; run++) {
      const h = new Harness({ consent: rand() < 0.5 }).ready();
      for (let i = 0; i < 3000; i++) {
        h.now += Math.floor(rand() * 2000);
        const r = rand();
        const before = h.effects.length;
        if (r < 0.6) h.send({ type: "tick", now: h.now });
        else if (r < 0.75) h.send({ type: "input", now: h.now });
        else if (r < 0.78) h.send({ type: "visibility", hidden: rand() < 0.5, now: h.now });
        else if (r < 0.81) h.send({ type: "link", up: rand() < 0.8, now: h.now });
        else if (r < 0.83) h.send({ type: "wallet", ready: rand() < 0.9, now: h.now });
        else if (r < 0.84) h.send({ type: "consent", now: h.now });
        else if (r < 0.92 && h.s.pending) h.send({ type: "minute-covered", minute: h.s.pending.minute, kind: rand() < 0.95 ? "paid" : "credit", now: h.now });
        else if (r < 0.96 && h.s.pending) h.send({ type: "payment-failed", minute: h.s.pending.minute, failure: rand() < 0.7 ? "retryable" : "budget", now: h.now });
        else if (r < 0.98) h.send({ type: "unblock", blocker: "budget", now: h.now });
        else h.send({ type: "user-resume", now: h.now });

        if (!h.s.owned) expect(h.s.activeMs).toBeLessThanOrEqual(coveredMinutes(h.s) * MIN);
        const newPays = h.effects.slice(before).filter((e) => e.type === "pay");
        expect(newPays.length).toBeLessThanOrEqual(1);
        for (const p of newPays) if (p.type === "pay") expect(p.minute).toBe(coveredMinutes(h.s));
      }
    }
  }, 60_000); // 120,000 deterministic random steps: CPU-bound, slow under a parallel full run
});

describe("idle allowance after billing pauses", () => {
  it("does not declare the player idle when play resumes after a long wallet setup", () => {
    const h = new Harness({ consent: false }).ready();
    h.play(10 * MIN); // free minutes with input
    expect(primaryReason(h.s)).toBe("consent");
    h.play(30_000, { input: false }); // reading the prompt
    h.send({ type: "consent", now: h.now });
    expect(primaryReason(h.s)).toBe("wallet-setup");
    h.play(120_000, { input: false }); // two minutes of wallet setup with no input
    h.walletUp();
    h.play(5_000, { input: false });
    h.send({ type: "minute-covered", minute: 10, kind: "paid", now: h.now });
    h.play(1_000, { input: false });
    expect(isRunning(h.s)).toBe(true);
    h.play(40_000, { input: false }); // still inside a fresh 60 s idle window
    expect(isRunning(h.s)).toBe(true);
    expect(h.s.reasons).not.toContain("idle");
  });
});

describe("no billing while the game is not playable", () => {
  for (const reason of ["not-ready", "hidden", "unresponsive", "reported", "other-tab"] as const) {
    it(`starts no payment while ${reason}`, () => {
      const h = new Harness({ consent: true, activeMs: 9 * MIN + 50_000 }).walletUp();
      if (reason !== "not-ready") h.ready();
      if (reason === "hidden") h.send({ type: "visibility", hidden: true, now: h.now });
      if (reason === "unresponsive") h.send({ type: "game-unresponsive", unresponsive: true, now: h.now });
      if (reason === "reported") h.send({ type: "report", now: h.now });
      if (reason === "other-tab") h.send({ type: "other-tab", active: true, now: h.now });
      h.play(10_000, { input: false });
      expect(h.pays()).toHaveLength(0);
    });
  }
});
