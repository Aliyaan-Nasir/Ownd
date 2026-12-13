import { afterEach, describe, expect, it, vi } from "vitest";
import { FRAME_INTERVAL_MS, INPUT_THROTTLE_MS, SHIM_PROTOCOL } from "@ownd/core";
import { MockAudioContext, PLAY_ORIGIN, createHarness, msg, type Harness } from "./harness";
import { SHIM_VERSION } from "../src/version";
import type { OwndSdk } from "../src/runtime";

let h: Harness;
afterEach(async () => {
  // Every message the shim ever posts goes to the baked parent origin, never "*".
  for (const p of h.posted) expect(p.targetOrigin).toBe(PLAY_ORIGIN);
  await h.close();
});

const load = () => h.win.dispatchEvent(new h.win.Event("load"));
const key = (type: string, code = "ArrowRight", target?: EventTarget) => {
  const e = new h.win.KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true });
  (target ?? h.win.document.body).dispatchEvent(e);
  return e;
};
const mouse = (type: string, button = 0) => {
  const e = new h.win.MouseEvent(type, { button, bubbles: true, cancelable: true });
  h.win.document.body.dispatchEvent(e);
  return e;
};
const sdk = () => (h.win as unknown as { ownd: OwndSdk }).ownd;

describe("ready and hello", () => {
  it("posts ready once the document has loaded, and again on hello", () => {
    h = createHarness();
    expect(h.sent("ready")).toEqual([]);
    h.receive(msg.hello());
    expect(h.sent("ready")).toEqual([]); // not loaded yet
    load();
    expect(h.sent("ready")).toEqual([{ proto: SHIM_PROTOCOL, type: "ready", shim: SHIM_VERSION }]);
    h.receive(msg.hello());
    expect(h.sent("ready")).toHaveLength(2);
  });

  it("posts ready at once when installed into an already loaded document", () => {
    h = createHarness({ install: false });
    Object.defineProperty(h.win.document, "readyState", { value: "complete", configurable: true });
    h.install();
    expect(h.sent("ready")).toHaveLength(1);
  });

  it("does not post anything when not framed", () => {
    h = createHarness({ install: false });
    Object.defineProperty(h.win, "parent", { value: h.win, configurable: true });
    h.install();
    load();
    h.clock.run(5_000);
    expect(h.posted).toEqual([]);
  });

  it("installs once even if the script is included twice", () => {
    h = createHarness();
    expect(h.install()).toBe(h.shim);
  });
});

describe("origin checks", () => {
  it("ignores pause from another origin, another window, or with a malformed body", () => {
    h = createHarness();
    h.receive(msg.pause(), "http://evil.localhost:43000");
    h.receive(msg.pause(), "http://snake.games.localhost:43002"); // the game posting to itself
    h.receive(msg.pause(), PLAY_ORIGIN, { postMessage() {} });
    h.receive({ ...msg.pause(), proto: "ownd/2" });
    h.receive({ ...msg.pause(), reason: "x".repeat(65) });
    h.receive({ ...msg.pause(), reason: 5 });
    h.receive([msg.pause()]);
    h.receive("pause");
    h.receive(null);
    expect(h.shim?.paused).toBe(false);
    h.receive(msg.pause("x".repeat(64)));
    expect(h.shim?.paused).toBe(true);
  });

  it("ignores resume from another origin", () => {
    h = createHarness();
    h.receive(msg.pause());
    h.receive(msg.resume(), "http://localhost:43001");
    expect(h.shim?.paused).toBe(true);
    h.receive(msg.resume());
    expect(h.shim?.paused).toBe(false);
  });
});

describe("animation frames", () => {
  it("holds frames while paused and releases them in order with offset timestamps", () => {
    h = createHarness();
    const seen: Array<[string, number]> = [];
    let ticks = 0;
    const loop = (ts: number) => {
      ticks++;
      seen.push(["loop", ts]);
      h.win.requestAnimationFrame(loop);
    };
    h.win.requestAnimationFrame(loop);
    h.clock.run(160);
    expect(ticks).toBe(10);

    h.receive(msg.pause());
    const pausedAt = h.win.performance.now();
    h.win.requestAnimationFrame((ts) => seen.push(["during-pause", ts]));
    h.clock.run(5_000);
    expect(ticks).toBe(10);
    expect(seen.at(-1)?.[0]).toBe("loop");

    h.receive(msg.resume());
    seen.length = 0;
    h.clock.frame();
    expect(seen.map((s) => s[0])).toEqual(["loop", "during-pause"]);
    // The frame timestamp is on the game clock: the 5 s pause does not exist.
    expect(seen[0]?.[1]).toBe(pausedAt);
    expect(seen[0]?.[1]).toBe(h.win.performance.now());
  });

  it("cancels a held frame", () => {
    h = createHarness();
    const cb = vi.fn();
    h.receive(msg.pause());
    const id = h.win.requestAnimationFrame(cb);
    h.win.cancelAnimationFrame(id);
    h.receive(msg.resume());
    h.clock.run(100);
    expect(cb).not.toHaveBeenCalled();
  });
});

describe("timers", () => {
  it("loses no callback and keeps their order across a pause", () => {
    h = createHarness();
    const fired: Array<[string, number]> = [];
    const at = (name: string) => () => fired.push([name, h.win.performance.now()]);
    const t0 = h.win.performance.now();
    h.win.setTimeout(at("A"), 100);
    h.win.setTimeout(at("B"), 200);
    h.win.setTimeout(at("C"), 300);
    h.clock.advance(150);
    expect(fired.map((f) => f[0])).toEqual(["A"]);

    h.receive(msg.pause());
    h.win.setTimeout(at("D"), 50); // due at the same game time as B, created later
    h.win.setTimeout(at("E"), 0);
    h.clock.advance(60_000);
    expect(fired.map((f) => f[0])).toEqual(["A"]);

    h.receive(msg.resume());
    h.clock.advance(49);
    expect(fired.map((f) => f[0])).toEqual(["A", "E"]);
    h.clock.advance(1_000);
    expect(fired.map((f) => f[0])).toEqual(["A", "E", "B", "D", "C"]);
    // Each callback ran at the game time it was due.
    expect(fired.map((f) => f[1] - t0)).toEqual([100, 150, 200, 200, 300]);
  });

  it("never fires a timer early when the clock moves between reads", () => {
    h = createHarness();
    h.clock.drift = 0.3;
    const elapsed: Record<string, number[]> = { once: [], every: [] };
    const t0 = h.win.performance.now();
    h.win.setTimeout(() => elapsed.once?.push(h.win.performance.now() - t0), 100);
    const t1 = h.win.performance.now();
    let last = t1;
    h.win.setInterval(() => {
      const now = h.win.performance.now();
      elapsed.every?.push(now - last);
      last = now;
    }, 100);
    h.clock.advance(1_000);
    expect(elapsed.once).toHaveLength(1);
    expect(elapsed.once?.[0]).toBeGreaterThanOrEqual(100);
    expect(elapsed.every?.length).toBeGreaterThanOrEqual(8);
    for (const gap of elapsed.every ?? []) expect(gap).toBeGreaterThanOrEqual(100);
  });

  it("keeps creation order for timers due together, whatever the clock does during resume", () => {
    // Shift the phase so that, for some runs, re-reading the clock per timer would straddle a millisecond.
    for (let phase = 0; phase < 10; phase++) {
      const local = createHarness();
      local.clock.now += phase / 10;
      const order: string[] = [];
      local.receive(msg.pause());
      for (const name of ["a", "b", "c", "d", "e"]) local.win.setTimeout(() => order.push(name), 50);
      local.clock.drift = 0.3;
      local.receive(msg.resume());
      local.clock.drift = 0;
      local.clock.advance(100);
      expect(order, `phase ${phase}`).toEqual(["a", "b", "c", "d", "e"]);
      void local.close();
    }
    h = createHarness();
  });

  it("does not stack interval ticks during a pause", () => {
    h = createHarness();
    const tick = vi.fn();
    h.win.setInterval(tick, 100);
    h.clock.advance(350);
    expect(tick).toHaveBeenCalledTimes(3);
    h.receive(msg.pause());
    h.clock.advance(10_000);
    h.receive(msg.resume());
    expect(tick).toHaveBeenCalledTimes(3);
    h.clock.advance(50);
    expect(tick).toHaveBeenCalledTimes(4);
    h.clock.advance(100);
    expect(tick).toHaveBeenCalledTimes(5);
  });

  it("clears held timers and intervals, from either clear function", () => {
    h = createHarness();
    const a = vi.fn();
    const b = vi.fn();
    h.receive(msg.pause());
    const ta = h.win.setTimeout(a, 10);
    const tb = h.win.setInterval(b, 10);
    h.win.clearInterval(ta);
    h.win.clearTimeout(tb);
    h.receive(msg.resume());
    h.clock.advance(1_000);
    expect(a).not.toHaveBeenCalled();
    expect(b).not.toHaveBeenCalled();
    expect(h.clock.pendingTimers).toBe(0);
  });

  it("clears an interval from inside its own callback", () => {
    h = createHarness();
    let n = 0;
    const id = h.win.setInterval(() => {
      n++;
      if (n === 2) h.win.clearInterval(id);
    }, 10);
    h.clock.advance(100);
    expect(n).toBe(2);
  });

  it("passes extra arguments, binds this to window and accepts string handlers", () => {
    h = createHarness();
    let self: unknown;
    let args: unknown[] = [];
    h.win.setTimeout(function (this: unknown, ...a: unknown[]) {
      self = this;
      args = a;
    }, 5, 1, "two");
    h.win.setTimeout("globalThis.__owndStringTimer = 7", 5);
    h.clock.advance(5);
    expect(self).toBe(h.win);
    expect(args).toEqual([1, "two"]);
    const g = globalThis as Record<string, unknown>;
    expect(g.__owndStringTimer ?? (h.win as unknown as Record<string, unknown>).__owndStringTimer).toBe(7);
    delete g.__owndStringTimer;
  });

  it("coerces ids passed to the clear and cancel functions like browsers do", () => {
    h = createHarness();
    const a = vi.fn();
    const b = vi.fn();
    const c = vi.fn();
    const f = vi.fn();
    const ta = h.win.setTimeout(a, 10);
    const tb = h.win.setInterval(b, 10);
    const tc = h.win.setTimeout(c, 10);
    const rf = h.win.requestAnimationFrame(f);
    // Cleared while paused, so a stale entry would be re-armed on resume.
    h.receive(msg.pause());
    h.win.clearTimeout(String(ta) as never);
    h.win.clearInterval({ valueOf: () => tb } as never);
    h.win.clearTimeout((tc + 0.7) as never);
    h.win.cancelAnimationFrame(String(rf) as never);
    h.receive(msg.resume());
    h.clock.run(100);
    expect(a).not.toHaveBeenCalled();
    expect(b).not.toHaveBeenCalled();
    expect(c).not.toHaveBeenCalled();
    expect(f).not.toHaveBeenCalled();
    // WebIDL `long` conversion throws for a Symbol, as in browsers; nothing else ever throws.
    expect(() => h.win.clearTimeout(Symbol("id") as never)).toThrow(TypeError);
    expect(() => h.win.clearTimeout(undefined)).not.toThrow();
    expect(() => h.win.cancelAnimationFrame("nope" as never)).not.toThrow();
  });

  it("compiles string handlers when they fire, as global code", () => {
    h = createHarness();
    const w = h.win as unknown as Record<string, unknown>;
    // A syntax error surfaces when the timer runs (as a window error in browsers), not from setTimeout.
    expect(() => h.win.setTimeout("this is not javascript (", 5)).not.toThrow();
    h.win.setTimeout("var __owndTimerVar = 3; function __owndTimerFn() { return 4 }", 1);
    let calls = 0;
    // The handler is converted to a string once, when setTimeout is called.
    h.win.setTimeout({ toString: () => `__owndToString = ${++calls}` } as never, 1);
    h.clock.advance(1);
    expect(w.__owndTimerVar).toBe(3);
    expect(typeof w.__owndTimerFn).toBe("function");
    expect(w.__owndToString).toBe(1);
    expect(calls).toBe(1);
    let thrown: unknown;
    try {
      h.clock.advance(4);
    } catch (err) {
      thrown = err;
    }
    expect((thrown as Error | undefined)?.name).toBe("SyntaxError");
  });

  it("returns distinct positive ids and treats bad delays like browsers do", () => {
    h = createHarness();
    const order: string[] = [];
    const set = (fn: () => void, ms: number) => h.win.setTimeout(fn, ms) as unknown as number;
    const a = set(() => order.push("nan"), Number.NaN);
    const b = set(() => order.push("neg"), -50);
    const c = set(() => order.push("inf"), Number.POSITIVE_INFINITY);
    expect(new Set([a, b, c]).size).toBe(3);
    expect(Math.min(a, b, c)).toBeGreaterThan(0);
    h.clock.advance(0);
    expect(order).toEqual(["nan", "neg", "inf"]);
  });
});

describe("time offset", () => {
  it("freezes performance.now and Date.now while paused and removes the paused time after", () => {
    h = createHarness();
    const p0 = h.win.performance.now();
    const d0 = h.win.Date.now();
    h.clock.advance(1_000);
    expect(h.win.performance.now() - p0).toBe(1_000);
    expect(h.win.Date.now() - d0).toBe(1_000);

    h.receive(msg.pause());
    h.clock.advance(30_000);
    expect(h.win.performance.now() - p0).toBe(1_000);
    expect(h.win.Date.now() - d0).toBe(1_000);
    expect(new h.win.Date().getTime() - d0).toBe(1_000);

    h.receive(msg.resume());
    h.clock.advance(500);
    expect(h.win.performance.now() - p0).toBe(1_500);
    expect(h.win.Date.now() - d0).toBe(1_500);
    expect(new h.win.Date().getTime() - d0).toBe(1_500);
    expect(Number.isInteger(h.win.Date.now())).toBe(true);
  });

  it("keeps Date behaving like Date", () => {
    h = createHarness();
    h.receive(msg.pause());
    h.clock.advance(10_000);
    h.receive(msg.resume());
    const D = h.win.Date;
    expect(new D(0).getTime()).toBe(0);
    expect(new D(2020, 0, 2).getFullYear()).toBe(2020);
    expect(D.UTC(2020, 0, 1)).toBe(Date.UTC(2020, 0, 1));
    expect(D.parse("2020-01-01T00:00:00Z")).toBe(Date.UTC(2020, 0, 1));
    const d = new D();
    expect(d instanceof D).toBe(true);
    expect(d.constructor).toBe(D);
    expect(Object.prototype.toString.call(d)).toBe("[object Date]");
    expect(typeof (D as unknown as () => string)()).toBe("string");
    expect(D.name).toBe("Date");
    expect(D.length).toBe(7);
    class Sub extends D {}
    expect(new Sub().getTime()).toBe(D.now());
  });
});

describe("audio", () => {
  it("suspends running contexts and resumes only those it suspended", () => {
    h = createHarness();
    const Ctx = h.win.AudioContext as unknown as new () => MockAudioContext;
    const music = new Ctx();
    const muted = new Ctx();
    void muted.suspend(); // the game's own choice
    const legacy = new ((h.win as unknown as Record<string, unknown>).webkitAudioContext as new () => MockAudioContext)();
    expect(music).toBeInstanceOf(MockAudioContext);

    h.receive(msg.pause());
    expect(music.state).toBe("suspended");
    expect(legacy.state).toBe("suspended");
    // A context created, or resumed by the game, while paused stays silent until resume.
    const late = new Ctx();
    expect(late.state).toBe("suspended");
    void (music as unknown as AudioContext).resume();
    expect(music.state).toBe("suspended");

    h.receive(msg.resume());
    expect(music.state).toBe("running");
    expect(legacy.state).toBe("running");
    expect(late.state).toBe("running");
    expect(muted.state).toBe("suspended");
    expect(muted.resumeCalls).toBe(0);
  });

  it("skips closed contexts", () => {
    h = createHarness();
    const ctx = new (h.win.AudioContext as unknown as new () => MockAudioContext)();
    void ctx.close();
    h.receive(msg.pause());
    h.receive(msg.resume());
    expect(ctx.suspendCalls).toBe(0);
    expect(ctx.resumeCalls).toBe(0);
  });
});

describe("media elements", () => {
  it("pauses playing media, including detached Audio, and resumes only what it paused", async () => {
    h = createHarness();
    const doc = h.win.document;
    const inDom = doc.createElement("video");
    doc.body.appendChild(inDom);
    await inDom.play();
    const detached = new h.win.Audio();
    await detached.play();
    const stopped = doc.createElement("audio");
    doc.body.appendChild(stopped);

    h.receive(msg.pause());
    expect(inDom.paused).toBe(true);
    expect(detached.paused).toBe(true);
    await stopped.play(); // deferred while paused
    expect(stopped.paused).toBe(true);

    h.receive(msg.resume());
    expect(inDom.paused).toBe(false);
    expect(detached.paused).toBe(false);
    expect(stopped.paused).toBe(false);
  });
});

describe("input", () => {
  it("blocks input before any game listener while paused and lets it through after", () => {
    h = createHarness();
    const got: string[] = [];
    h.win.addEventListener("keydown", () => got.push("window-capture"), true);
    h.win.document.addEventListener("keydown", () => got.push("document"));
    h.win.document.body.addEventListener("mousedown", () => got.push("body-mousedown"));
    h.win.addEventListener("wheel", () => got.push("wheel"));
    h.win.addEventListener("pointerdown", () => got.push("pointerdown"));
    h.win.addEventListener("touchstart", () => got.push("touchstart"));

    h.receive(msg.pause());
    const blocked = key("keydown");
    mouse("mousedown");
    for (const type of ["wheel", "pointerdown", "touchstart"]) {
      h.win.document.body.dispatchEvent(new h.win.Event(type, { bubbles: true, cancelable: true }));
    }
    expect(got).toEqual([]);
    expect(blocked.defaultPrevented).toBe(true);

    h.receive(msg.resume());
    key("keydown");
    mouse("mousedown");
    expect(got).toEqual(["window-capture", "document", "body-mousedown"]);
  });

  it("lets a release through during a pause only if the game saw the press", () => {
    h = createHarness();
    const ups: string[] = [];
    h.win.addEventListener("keyup", (e) => ups.push((e as KeyboardEvent).code));
    h.win.addEventListener("mouseup", () => ups.push("mouse"));
    key("keydown", "ArrowLeft"); // held when the pause lands
    mouse("mousedown");
    h.receive(msg.pause());
    key("keydown", "Space"); // blocked press
    key("keyup", "Space");
    key("keyup", "ArrowLeft");
    mouse("mouseup");
    key("keyup", "ArrowLeft"); // already released: blocked
    expect(ups).toEqual(["ArrowLeft", "mouse"]);
  });

  it("posts input at most every INPUT_THROTTLE_MS while the player is active", () => {
    h = createHarness();
    key("keydown");
    mouse("mousemove");
    h.clock.advance(INPUT_THROTTLE_MS - 1);
    key("keydown");
    expect(h.sent("input")).toHaveLength(1);
    h.clock.advance(1);
    mouse("mousemove");
    expect(h.sent("input")).toHaveLength(2);
    h.clock.advance(60_000);
    expect(h.sent("input")).toHaveLength(2); // idle: nothing
    key("keyup"); // a release alone is not activity
    expect(h.sent("input")).toHaveLength(2);
  });

  it("treats gamepad buttons as activity once a pad is connected", () => {
    h = createHarness();
    let pressed = false;
    Object.defineProperty(h.win.navigator, "getGamepads", {
      configurable: true,
      value: () => [null, { buttons: [{ pressed }], axes: [0, 0.1] }],
    });
    h.clock.run(100);
    h.win.dispatchEvent(new h.win.Event("gamepadconnected"));
    h.clock.run(100);
    expect(h.sent("input")).toHaveLength(0);
    pressed = true;
    h.clock.run(100);
    expect(h.sent("input")).toHaveLength(1);
  });
});

describe("liveness", () => {
  it("posts frame every FRAME_INTERVAL_MS from its own heartbeat, also while paused", () => {
    h = createHarness();
    h.clock.run(FRAME_INTERVAL_MS * 3);
    const before = h.sent("frame").length;
    expect(before).toBeGreaterThanOrEqual(3);
    expect(before).toBeLessThanOrEqual(4);
    h.receive(msg.pause());
    h.clock.run(FRAME_INTERVAL_MS * 2);
    expect(h.sent("frame").length).toBeGreaterThanOrEqual(before + 2);
  });

  it("stops posting frame when the main thread stops producing frames", () => {
    h = createHarness();
    h.clock.run(100);
    const n = h.sent("frame").length;
    h.clock.advance(FRAME_INTERVAL_MS * 10); // timers only: no rendering
    expect(h.sent("frame").length).toBe(n);
  });
});

describe("errors", () => {
  it("reports window errors with their location, trimmed to 500 characters", () => {
    h = createHarness();
    h.win.dispatchEvent(
      new h.win.ErrorEvent("error", {
        message: "Uncaught TypeError: x is undefined",
        filename: "http://snake.games.localhost:43002/js/game.js",
        lineno: 12,
        colno: 3,
      }),
    );
    expect(h.sent("error")).toEqual([
      { proto: SHIM_PROTOCOL, type: "error", message: "Uncaught TypeError: x is undefined (/js/game.js:12:3)" },
    ]);
    h.clock.advance(2_000);
    h.win.dispatchEvent(new h.win.ErrorEvent("error", { message: "y".repeat(2_000) }));
    const last = h.sent("error").at(-1);
    expect(last?.type === "error" && last.message.length).toBe(500);
  });

  it("reports unhandled rejections", () => {
    h = createHarness();
    const e = new h.win.Event("unhandledrejection");
    Object.assign(e, { reason: new Error("load failed") });
    h.win.dispatchEvent(e);
    const plain = new h.win.Event("unhandledrejection");
    Object.assign(plain, { reason: Object.create(null) });
    h.win.dispatchEvent(plain);
    expect(h.sent("error").map((m) => m.type === "error" && m.message)).toEqual([
      "Unhandled rejection: Error: load failed",
      "Unhandled rejection: Unprintable value",
    ]);
  });

  it("caps a burst of errors so a broken loop cannot flood the page", () => {
    h = createHarness();
    for (let i = 0; i < 50; i++) h.win.dispatchEvent(new h.win.ErrorEvent("error", { message: `e${i}` }));
    expect(h.sent("error")).toHaveLength(5);
    h.clock.advance(1_000);
    h.win.dispatchEvent(new h.win.ErrorEvent("error", { message: "later" }));
    expect(h.sent("error")).toHaveLength(6);
  });
});

describe("SDK", () => {
  it("posts level and finished", () => {
    h = createHarness();
    sdk().level(3);
    sdk().level(100_000);
    sdk().finished();
    expect(h.posted.map((p) => p.msg)).toEqual([
      { proto: SHIM_PROTOCOL, type: "level", n: 3 },
      { proto: SHIM_PROTOCOL, type: "level", n: 100_000 },
      { proto: SHIM_PROTOCOL, type: "finished" },
    ]);
    expect(sdk().version).toBe(SHIM_VERSION);
  });

  it("ignores levels the protocol would reject", () => {
    h = createHarness();
    const warn = vi.spyOn(h.win.console, "warn").mockImplementation(() => {});
    for (const n of [-1, 1.5, 100_001, Number.NaN, "3"]) sdk().level(n as number);
    expect(h.sent("level")).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(5);
  });

  it("calls onPause with the reason after freezing, and onResume after releasing", () => {
    h = createHarness();
    const events: string[] = [];
    sdk().onPause((reason) => {
      events.push(`pause:${reason}:${String(h.shim?.paused)}`);
      h.win.setTimeout(() => events.push("timer-from-onPause"), 0);
    });
    const off = sdk().onResume(() => events.push(`resume:${String(h.shim?.paused)}`));
    h.receive(msg.pause("idle"));
    h.clock.advance(1_000);
    expect(events).toEqual(["pause:idle:true"]);
    h.receive(msg.resume());
    h.clock.advance(0);
    expect(events).toEqual(["pause:idle:true", "resume:false", "timer-from-onPause"]);
    off();
    h.receive(msg.pause());
    h.receive(msg.resume());
    expect(events.filter((e) => e.startsWith("resume"))).toHaveLength(1);
  });

  it("reports a throwing callback without breaking the others", () => {
    h = createHarness();
    const second = vi.fn();
    sdk().onPause(() => {
      throw new Error("save failed");
    });
    sdk().onPause(second);
    h.receive(msg.pause());
    expect(second).toHaveBeenCalledWith("payment");
    expect(h.sent("error")).toEqual([{ proto: SHIM_PROTOCOL, type: "error", message: "Error: save failed" }]);
  });

  it("rejects non-function callbacks", () => {
    h = createHarness();
    expect(() => sdk().onPause(42 as never)).toThrow(TypeError);
    expect(() => sdk().onResume(undefined as never)).toThrow(TypeError);
  });
});

describe("cookies", () => {
  interface StoredCookie {
    name: string;
    value: string;
    domain: string | null;
  }
  const stored = async () => (await (h.win as unknown as { cookieStore: { getAll(): Promise<StoredCookie[]> } }).cookieStore.getAll());

  it("rewrites cookies that name a Domain to host-only, so they never reach sibling games", async () => {
    h = createHarness();
    const doc = h.win.document;
    doc.cookie = "wide=1; Domain=games.localhost; Path=/";
    doc.cookie = "wide2=2;domain=.GAMES.LOCALHOST ; path=/";
    doc.cookie = "self=3; Domain=snake.games.localhost";
    doc.cookie = "domain=a-cookie-named-domain; Path=/";
    doc.cookie = "plain=4";
    await (h.win as unknown as { cookieStore: { set(o: object): Promise<void> } }).cookieStore.set({ name: "store", value: "5", domain: "games.localhost" });
    const cookies = await stored();
    expect(cookies.map((c) => `${c.name}=${c.value}`).sort()).toEqual(["domain=a-cookie-named-domain", "plain=4", "self=3", "store=5", "wide2=2", "wide=1"]);
    for (const c of cookies) expect([null, "", "snake.games.localhost"], c.name).toContain(c.domain);
    expect(doc.cookie).toContain("wide=1");
    expect(doc.cookie).toContain("plain=4");
  });
});

describe("engines and page state", () => {
  it("pauses and resumes an Emscripten main loop", () => {
    h = createHarness();
    const Module = { pauseMainLoop: vi.fn(), resumeMainLoop: vi.fn() };
    Object.assign(h.win, { Module });
    h.receive(msg.pause());
    h.receive(msg.pause()); // idempotent
    expect(Module.pauseMainLoop).toHaveBeenCalledTimes(1);
    h.receive(msg.resume());
    h.receive(msg.resume());
    expect(Module.resumeMainLoop).toHaveBeenCalledTimes(1);
  });

  it("does not report an Emscripten Module that throws from its main loop hooks", () => {
    h = createHarness();
    // Emscripten throws "MainLoop.scheduler is not a function" when no main loop was ever set.
    const Module = {
      pauseMainLoop: vi.fn(() => {
        throw new TypeError("MainLoop.scheduler is not a function");
      }),
      get resumeMainLoop(): () => void {
        throw new Error("getter throws");
      },
    };
    Object.assign(h.win, { Module });
    let ran = false;
    h.win.requestAnimationFrame(() => (ran = true));
    for (let i = 0; i < 3; i++) {
      h.receive(msg.pause());
      expect(h.shim?.paused).toBe(true);
      h.receive(msg.resume());
      expect(h.shim?.paused).toBe(false);
    }
    expect(Module.pauseMainLoop).toHaveBeenCalledTimes(3);
    expect(h.sent("error")).toEqual([]);
    h.clock.run(16);
    expect(ran).toBe(true);
  });

  it("leaves fullscreen and pointer lock so the page's pause overlay is reachable", () => {
    h = createHarness();
    const doc = h.win.document;
    const exitFullscreen = vi.fn(() => Promise.resolve());
    const exitPointerLock = vi.fn();
    Object.defineProperty(doc, "fullscreenElement", { configurable: true, value: doc.body });
    Object.defineProperty(doc, "exitFullscreen", { configurable: true, value: exitFullscreen });
    Object.defineProperty(doc, "pointerLockElement", { configurable: true, value: doc.body });
    Object.defineProperty(doc, "exitPointerLock", { configurable: true, value: exitPointerLock });
    h.receive(msg.pause());
    expect(exitFullscreen).toHaveBeenCalledTimes(1);
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
  });
});
