/**
 * Test harness: a fresh happy-dom window per test with a manual clock installed as its natives,
 * a fake parent that records postMessage calls, and mock AudioContext and gamepads.
 */
import { Window as HappyWindow } from "happy-dom";
import { FRAME_INTERVAL_MS, INPUT_THROTTLE_MS, SHIM_PROTOCOL, parseGameMessage, type GameToParent } from "@ownd/core";
import { installShim, type ShimConfig, type ShimHandle } from "../src/runtime";
import { SHIM_VERSION } from "../src/version";

export const PLAY_ORIGIN = "http://localhost:43000";
export const GAME_URL = "http://snake.games.localhost:43002/";

export const CONFIG: ShimConfig = {
  parentOrigins: [PLAY_ORIGIN],
  proto: SHIM_PROTOCOL,
  version: SHIM_VERSION,
  frameIntervalMs: FRAME_INTERVAL_MS,
  inputThrottleMs: INPUT_THROTTLE_MS,
};

/**
 * Deterministic stand-in for setTimeout, requestAnimationFrame, performance.now and Date.now.
 * Like browsers it truncates timer delays to whole milliseconds; set `drift` to make time move
 * a little on every performance.now() read, as a real clock does between two calls.
 */
export class FakeClock {
  now = 1_000;
  drift = 0;
  readonly epoch = 1_700_000_000_000;
  private nextId = 1;
  private seq = 0;
  private timers = new Map<number, { due: number; seq: number; fn: () => void }>();
  private frames = new Map<number, (ts: number) => void>();

  read = (): number => {
    this.now += this.drift;
    return this.now;
  };
  setTimeout = (fn: (...a: unknown[]) => void, ms = 0, ...args: unknown[]): number => {
    const id = this.nextId++;
    const delay = Math.max(0, Math.trunc(Number(ms) || 0));
    this.timers.set(id, { due: this.now + delay, seq: this.seq++, fn: () => fn(...args) });
    return id;
  };
  clearTimeout = (id: number): void => {
    this.timers.delete(id);
  };
  requestAnimationFrame = (cb: (ts: number) => void): number => {
    const id = this.nextId++;
    this.frames.set(id, cb);
    return id;
  };
  cancelAnimationFrame = (id: number): void => {
    this.frames.delete(id);
  };
  dateNow = (): number => this.epoch + Math.floor(this.now);

  /** Moves time forward, firing due timers in (due, creation) order. */
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      let next: [number, { due: number; seq: number; fn: () => void }] | undefined;
      for (const entry of this.timers) {
        const t = entry[1];
        if (t.due > end) continue;
        if (!next || t.due < next[1].due || (t.due === next[1].due && t.seq < next[1].seq)) next = entry;
      }
      if (!next) break;
      this.timers.delete(next[0]);
      this.now = Math.max(this.now, next[1].due);
      next[1].fn();
    }
    this.now = end;
  }

  /** Runs one animation frame: every callback requested before it starts, with the current time. */
  frame(): void {
    const due = [...this.frames];
    this.frames.clear();
    for (const [, cb] of due) cb(this.now);
  }

  /** Advances by `ms`, running a frame every 16 ms of it. */
  run(ms: number): void {
    let left = ms;
    while (left > 0) {
      const step = Math.min(16, left);
      this.advance(step);
      this.frame();
      left -= step;
    }
  }

  get pendingTimers(): number {
    return this.timers.size;
  }
}

export class MockAudioContext {
  static instances: MockAudioContext[] = [];
  state: "running" | "suspended" | "closed" = "running";
  suspendCalls = 0;
  resumeCalls = 0;
  constructor() {
    MockAudioContext.instances.push(this);
  }
  suspend(): Promise<void> {
    this.suspendCalls++;
    this.state = "suspended";
    return Promise.resolve();
  }
  resume(): Promise<void> {
    this.resumeCalls++;
    this.state = "running";
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.state = "closed";
    return Promise.resolve();
  }
}

export type TestWindow = Window & typeof globalThis;

export interface Posted {
  msg: GameToParent;
  targetOrigin: string;
}

export interface Harness {
  win: TestWindow;
  clock: FakeClock;
  parent: { postMessage: (msg: unknown, targetOrigin: string) => void };
  posted: Posted[];
  shim: ShimHandle | undefined;
  /** Messages of one type posted so far. */
  sent(type: GameToParent["type"]): GameToParent[];
  /** Dispatches a message event as if posted by `source` from `origin`. */
  receive(data: unknown, origin?: string, source?: unknown): void;
  install(config?: ShimConfig): ShimHandle;
  close(): Promise<void>;
}

/** Builds the window and fakes; call `install()` to run the shim (or run the bundle yourself). */
export function createHarness(opts: { install?: boolean } = {}): Harness {
  const happy = new HappyWindow({ url: GAME_URL });
  const win = happy as unknown as TestWindow;
  const clock = new FakeClock();
  const posted: Posted[] = [];
  const parent = {
    postMessage(msg: unknown, targetOrigin: string) {
      // Every message the shim sends must satisfy core's schema exactly.
      const parsed = parseGameMessage(msg);
      if (!parsed) throw new Error(`shim posted an invalid message: ${JSON.stringify(msg)}`);
      posted.push({ msg: parsed, targetOrigin });
    },
  };
  const define = (name: string, value: unknown) => Object.defineProperty(win, name, { value, configurable: true, writable: true });
  define("parent", parent);
  define("setTimeout", clock.setTimeout);
  define("clearTimeout", clock.clearTimeout);
  define("requestAnimationFrame", clock.requestAnimationFrame);
  define("cancelAnimationFrame", clock.cancelAnimationFrame);
  // Never let the shim touch Node's process-wide performance object.
  define("performance", { now: clock.read, timeOrigin: 0 });
  const BaseDate = globalThis.Date;
  class ClockDate extends BaseDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(clock.dateNow());
      else super(...(args as [number]));
    }
    static override now() {
      return clock.dateNow();
    }
  }
  Object.defineProperty(ClockDate, "length", { value: 7 });
  define("Date", ClockDate);
  MockAudioContext.instances = [];
  define("AudioContext", MockAudioContext);
  define("webkitAudioContext", MockAudioContext);
  // happy-dom shares prototypes between windows, so undo the shim's play(), cookie and cookieStore wrappers on close.
  const restore: Array<[object, string, PropertyDescriptor | undefined]> = [];
  const keep = (owner: object | undefined, name: string) => {
    if (owner) restore.push([owner, name, Object.getOwnPropertyDescriptor(owner, name)]);
  };
  keep(win.HTMLMediaElement.prototype, "play");
  let cookieOwner = Object.getPrototypeOf(win.document) as object | null;
  while (cookieOwner && !Object.prototype.hasOwnProperty.call(cookieOwner, "cookie")) cookieOwner = Object.getPrototypeOf(cookieOwner) as object | null;
  keep(cookieOwner ?? undefined, "cookie");
  keep((win as unknown as { CookieStore?: { prototype: object } }).CookieStore?.prototype, "set");

  const h: Harness = {
    win,
    clock,
    parent,
    posted,
    shim: undefined,
    sent: (type) => posted.filter((p) => p.msg.type === type).map((p) => p.msg),
    receive(data, origin = PLAY_ORIGIN, source = parent) {
      const MessageEventCtor = win.MessageEvent as unknown as new (type: string, init: object) => Event;
      win.dispatchEvent(new MessageEventCtor("message", { data, origin, source }));
    },
    install(config = CONFIG) {
      h.shim = installShim(win, config);
      return h.shim;
    },
    async close() {
      for (const [owner, name, descriptor] of restore) if (descriptor) Object.defineProperty(owner, name, descriptor);
      await happy.happyDOM.close();
    },
  };
  if (opts.install !== false) h.install();
  return h;
}

export const msg = {
  pause: (reason = "payment") => ({ proto: SHIM_PROTOCOL, type: "pause", reason }),
  resume: () => ({ proto: SHIM_PROTOCOL, type: "resume" }),
  hello: () => ({ proto: SHIM_PROTOCOL, type: "hello", parentOrigin: PLAY_ORIGIN }),
};
