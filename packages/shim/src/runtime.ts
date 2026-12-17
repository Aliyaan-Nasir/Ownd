/**
 * The pause shim: the first script in every game's <head>.
 *
 * On `pause` from the play page it holds timers and animation frames, suspends audio, pauses media,
 * blocks input and stops the game's clocks, so paused time does not exist for the game.
 * On `resume` it reverses all of that without losing or reordering a single callback.
 * It reports `ready`, throttled `input`, `frame` liveness and `error` to the parent, and exposes `window.ownd`.
 * It also makes every cookie the game sets host-only, so no game can set cookies for its siblings.
 *
 * Everything is reached through `win` and the natives are captured before anything is wrapped,
 * so the shim keeps working however the game patches globals later.
 * This file must not import runtime code from @ownd/core: it is bundled into every game page.
 */
import type { GameToParent } from "@ownd/core";
import type { OwndSdk, ShimConfig, ShimHandle } from "./types";
import { MAX_ERROR_LENGTH, isValidLevel, parseParentMessage, truncateCodePoints } from "./validate";

export type { OwndSdk, ShimConfig, ShimHandle };

type Fn = (...args: unknown[]) => unknown;
type AudioCtor = new (...args: unknown[]) => AudioContext;
type ShimWindow = Window &
  typeof globalThis & {
    webkitAudioContext?: AudioCtor;
    webkitRequestAnimationFrame?: unknown;
    webkitCancelAnimationFrame?: unknown;
    Module?: { pauseMainLoop?: unknown; resumeMainLoop?: unknown };
    ownd?: OwndSdk;
  };

const MARK = Symbol.for("ownd.shim");

/** Events blocked while paused. Release events still pass if their press reached the game before the pause. */
const INPUT_EVENTS = [
  "keydown", "keyup", "keypress",
  "mousedown", "mouseup", "mousemove", "click", "dblclick", "auxclick", "contextmenu", "wheel",
  "pointerdown", "pointerup", "pointermove", "pointercancel",
  "touchstart", "touchend", "touchmove", "touchcancel",
] as const;
/** Events that mean the player is actively playing. */
const ACTIVITY_EVENTS = new Set(["keydown", "mousedown", "mousemove", "pointerdown", "pointermove", "touchstart", "touchmove", "wheel"]);
const ERROR_BURST = 5;
const ERROR_WINDOW_MS = 1_000;
const MEDIA_PRUNE_AT = 64;
const GAMEPAD_AXIS_ACTIVE = 0.5;

const noop = () => {};
/** WebIDL `long` (ToInt32), the type of timer ids and delays; a Symbol or BigInt throws a TypeError, as in browsers. */
const toLong = (v: unknown): number => (v as number) | 0;
/** WebIDL `unsigned long`, the type of animation frame handles. */
const toUnsignedLong = (v: unknown): number => (v as number) >>> 0;

/** The object on `target`'s prototype chain that defines accessor `name` (`Document.prototype` for `cookie`). */
function accessorOwner(target: object, name: string): object | null {
  for (let p = Object.getPrototypeOf(target) as object | null; p; p = Object.getPrototypeOf(p) as object | null) {
    if (Object.prototype.hasOwnProperty.call(p, name)) return p;
  }
  return null;
}

/**
 * Drops every `Domain` attribute from a `document.cookie` string, which makes the cookie host-only.
 * Attributes start after the first `;`, so a cookie that is itself named `domain` is kept.
 */
function hostOnlyCookie(cookie: string): string {
  const parts = cookie.split(";");
  return [parts[0], ...parts.slice(1).filter((attr) => attr.split("=", 1)[0]?.trim().toLowerCase() !== "domain")].join(";");
}

export function installShim(window: Window & typeof globalThis, config: ShimConfig): ShimHandle {
  const win = window as ShimWindow;
  const marked = (win as unknown as Record<symbol, ShimHandle | undefined>)[MARK];
  if (marked) return marked;

  const doc = win.document;

  // Natives, captured before anything is wrapped.
  const nativeSetTimeout = win.setTimeout.bind(win) as (fn: () => void, ms: number) => unknown;
  const nativeClearTimeout = win.clearTimeout.bind(win) as (handle: unknown) => void;
  const nativeRaf = win.requestAnimationFrame.bind(win);
  const nativeCaf = win.cancelAnimationFrame.bind(win);
  const perf = win.performance;
  const nativePerfNow = perf.now.bind(perf);
  const NativeDate = win.Date;
  const nativeDateNow = NativeDate.now.bind(NativeDate);
  /** Called through this reference it is an indirect eval: global scope, like a classic script. */
  const nativeEval = win.eval as (code: string) => unknown;

  // ---------------------------------------------------------------- cookies
  // Until GAMES_DOMAIN is on the Public Suffix List every game is a subdomain of one site, so a cookie with
  // `Domain=<games domain>` would reach every sibling game (and a big one breaks their requests). Cookies are
  // made host-only instead. Best effort only: a game that wants to can still reach the native setter.
  const cookieOwner = accessorOwner(doc, "cookie");
  const cookieDescriptor = cookieOwner && Object.getOwnPropertyDescriptor(cookieOwner, "cookie");
  const nativeCookieSet = cookieDescriptor?.set;
  if (cookieOwner && cookieDescriptor && nativeCookieSet) {
    Object.defineProperty(cookieOwner, "cookie", {
      configurable: true,
      enumerable: cookieDescriptor.enumerable,
      get: cookieDescriptor.get,
      set: function cookie(this: Document, value: unknown) {
        // A template literal converts like WebIDL: a Symbol throws, as the native setter would.
        nativeCookieSet.call(this, hostOnlyCookie(`${value as string}`));
      },
    });
  }
  const cookieStoreProto = (win as { CookieStore?: { prototype: { set?: unknown } } }).CookieStore?.prototype;
  const nativeCookieStoreSet = cookieStoreProto?.set;
  if (cookieStoreProto && typeof nativeCookieStoreSet === "function") {
    Object.defineProperty(cookieStoreProto, "set", {
      configurable: true,
      writable: true,
      value: function set(this: unknown, ...args: unknown[]) {
        const [init] = args;
        if (args.length === 1 && typeof init === "object" && init !== null) {
          // The same options without `domain`, which makes the cookie host-only.
          const copy: Record<string, unknown> = {};
          for (const key in init) if (key !== "domain") copy[key] = (init as Record<string, unknown>)[key];
          args[0] = copy;
        }
        return (nativeCookieStoreSet as Fn).apply(this, args);
      },
    });
  }

  // ---------------------------------------------------------------- clocks
  let paused = false;
  let perfOffset = 0;
  let dateOffset = 0;
  let pausedAtPerf = 0;
  let pausedAtDate = 0;

  /** The game's performance clock: frozen while paused, minus all paused time. */
  const gameNow = () => (paused ? pausedAtPerf : nativePerfNow()) - perfOffset;
  const gameDateNow = () => (paused ? pausedAtDate : nativeDateNow()) - dateOffset;

  Object.defineProperty(perf, "now", { value: function now() { return gameNow(); }, configurable: true, writable: true });

  // Date: same prototype and statics, but `Date.now()`, `new Date()` and `Date()` read the game clock.
  const GameDate = function Date(this: unknown, ...args: unknown[]): unknown {
    if (!new.target) return new NativeDate(gameDateNow()).toString();
    return Reflect.construct(NativeDate, args.length === 0 ? [gameDateNow()] : args, new.target);
  } as unknown as DateConstructor;
  Object.setPrototypeOf(GameDate, NativeDate);
  Object.defineProperty(GameDate, "prototype", { value: NativeDate.prototype, writable: false });
  Object.defineProperty(GameDate, "length", { value: NativeDate.length });
  Object.defineProperty(GameDate, "now", { value: function now() { return gameDateNow(); }, configurable: true, writable: true });
  Object.defineProperty(NativeDate.prototype, "constructor", { value: GameDate, configurable: true, writable: true });
  Object.defineProperty(win, "Date", { value: GameDate, configurable: true, writable: true });

  // ---------------------------------------------------------------- timers
  interface Timer {
    id: number;
    seq: number;
    fn: () => void;
    due: number;
    delay: number;
    repeat: boolean;
    handle: unknown;
  }
  const timers = new Map<number, Timer>();
  let nextTimerId = 1;
  let timerSeq = 0;

  /**
   * Arms the native timer with an explicit whole-millisecond delay. Callers never re-read the clock here:
   * browsers truncate delays, so a fresh read per timer could fire one early or swap two that are due together.
   */
  const armTimer = (t: Timer, ms: number) => {
    t.handle = nativeSetTimeout(() => fireTimer(t), ms);
  };
  const fireTimer = (t: Timer) => {
    t.handle = null;
    if (timers.get(t.id) !== t || paused) return; // cleared, or held until resume
    if (t.repeat) {
      t.due = gameNow() + t.delay;
      t.seq = timerSeq++;
      armTimer(t, t.delay);
    } else {
      timers.delete(t.id);
    }
    t.fn();
  };
  const addTimer = (handler: unknown, timeout: unknown, args: unknown[], repeat: boolean): number => {
    let fn: () => void;
    if (typeof handler === "function") {
      fn = () => void (handler as Fn).apply(win, args);
    } else {
      // Converted to a string now (WebIDL DOMString, so a Symbol throws) but compiled only when it fires,
      // as browsers do: a syntax error is reported then, and `var` declarations become globals.
      const code = `${handler as string}`;
      fn = () => void nativeEval(code);
    }
    // WebIDL `long` conversion (ToInt32), as browsers do for the timeout argument; negative means 0.
    const delay = Math.max(0, toLong(timeout));
    const t: Timer = { id: nextTimerId++, seq: timerSeq++, fn, due: gameNow() + delay, delay, repeat, handle: null };
    timers.set(t.id, t);
    if (!paused) armTimer(t, delay);
    return t.id;
  };
  const clearTimer = (id: unknown) => {
    const t = timers.get(toLong(id));
    if (!t) return;
    timers.delete(t.id);
    if (t.handle !== null) nativeClearTimeout(t.handle);
  };
  const setTimeoutShim = function setTimeout(handler: unknown, timeout?: unknown, ...args: unknown[]) {
    return addTimer(handler, timeout, args, false);
  };
  const setIntervalShim = function setInterval(handler: unknown, timeout?: unknown, ...args: unknown[]) {
    return addTimer(handler, timeout, args, true);
  };
  const clearTimerShim = function clearTimeout(id?: unknown) {
    clearTimer(id);
  };

  // ---------------------------------------------------------------- animation frames
  interface Frame {
    cb: FrameRequestCallback;
    handle: number | null;
  }
  const frames = new Map<number, Frame>();
  let nextFrameId = 1;

  const armFrame = (id: number, f: Frame) => {
    f.handle = nativeRaf((ts) => {
      f.handle = null;
      if (frames.get(id) !== f || paused) return;
      frames.delete(id);
      // The frame timestamp lives on the performance timeline, so it carries the same offset.
      f.cb.call(win, ts - perfOffset);
    });
  };
  const rafShim = function requestAnimationFrame(cb: FrameRequestCallback): number {
    if (typeof cb !== "function") throw new TypeError("requestAnimationFrame expects a function");
    const id = nextFrameId++;
    const f: Frame = { cb, handle: null };
    frames.set(id, f);
    if (!paused) armFrame(id, f);
    return id;
  };
  const cafShim = function cancelAnimationFrame(id: unknown) {
    const key = toUnsignedLong(id);
    const f = frames.get(key);
    if (!f) return;
    frames.delete(key);
    if (f.handle !== null) nativeCaf(f.handle);
  };

  const define = (name: string, value: unknown) =>
    Object.defineProperty(win, name, { value, configurable: true, writable: true, enumerable: true });
  define("setTimeout", setTimeoutShim);
  define("setInterval", setIntervalShim);
  define("clearTimeout", clearTimerShim);
  define("clearInterval", clearTimerShim);
  define("requestAnimationFrame", rafShim);
  define("cancelAnimationFrame", cafShim);
  if (typeof win.webkitRequestAnimationFrame === "function") define("webkitRequestAnimationFrame", rafShim);
  if (typeof win.webkitCancelAnimationFrame === "function") define("webkitCancelAnimationFrame", cafShim);

  // ---------------------------------------------------------------- audio contexts
  const contexts = new Set<AudioContext>();
  const suspendedByShim = new Set<AudioContext>();
  const wrapped = new Map<AudioCtor, AudioCtor>();
  const wrapAudio = (name: "AudioContext" | "webkitAudioContext") => {
    const Native = win[name] as AudioCtor | undefined;
    if (typeof Native !== "function") return;
    let Wrapped = wrapped.get(Native);
    if (!Wrapped) {
      const W = class extends Native {
        constructor(...args: unknown[]) {
          super(...args);
          contexts.add(this);
          if (paused && this.state === "running") {
            suspendedByShim.add(this);
            this.suspend().catch(noop);
          }
        }
        override resume(): Promise<void> {
          if (paused) {
            suspendedByShim.add(this);
            return Promise.resolve();
          }
          return super.resume();
        }
      };
      Object.defineProperty(W, "name", { value: name });
      Wrapped = W as unknown as AudioCtor;
      wrapped.set(Native, Wrapped);
    }
    define(name, Wrapped);
  };
  wrapAudio("AudioContext");
  wrapAudio("webkitAudioContext");

  // ---------------------------------------------------------------- media elements
  const media = new Set<HTMLMediaElement>();
  const mediaPausedByShim = new Set<HTMLMediaElement>();
  const mediaProto = win.HTMLMediaElement?.prototype;
  const nativePlay = mediaProto?.play;
  if (mediaProto && nativePlay) {
    Object.defineProperty(mediaProto, "play", {
      configurable: true,
      writable: true,
      value: function play(this: HTMLMediaElement): Promise<void> {
        if (paused) {
          mediaPausedByShim.add(this);
          return Promise.resolve();
        }
        // Detached `new Audio()` elements are only reachable through here.
        if (media.size >= MEDIA_PRUNE_AT) for (const el of media) if (el.paused) media.delete(el);
        media.add(this);
        return nativePlay.call(this);
      },
    });
  }

  // ---------------------------------------------------------------- messaging
  // The play page may be served from any of the allowed origins. Until the parent has spoken, every message is
  // posted once per allowed origin: the browser delivers only the copy whose target matches the parent's origin.
  // The parent's first accepted message locks the shim to that origin for the life of the page.
  const origins: readonly string[] = config.parentOrigins.slice();
  let lockedOrigin: string | null = null;
  const post = (msg: GameToParent) => {
    const parent = win.parent;
    if (!parent || parent === win) return; // not framed: nobody to tell
    const targets = lockedOrigin === null ? origins : [lockedOrigin];
    // Indexed loops: a game may patch Array.prototype, and that must not change where messages go.
    for (let i = 0; i < targets.length; i++) {
      try {
        parent.postMessage(msg, targets[i]!);
      } catch {
        // A detached parent must never break the game.
      }
    }
  };
  const isAllowedOrigin = (origin: string) => {
    for (let i = 0; i < origins.length; i++) if (origins[i] === origin) return true;
    return false;
  };
  const proto = config.proto as GameToParent["proto"];

  // ---------------------------------------------------------------- errors
  let errorWindowStart = -Infinity;
  let errorsInWindow = 0;
  const reportError = (message: string) => {
    const now = nativePerfNow();
    if (now - errorWindowStart >= ERROR_WINDOW_MS) {
      errorWindowStart = now;
      errorsInWindow = 0;
    }
    if (errorsInWindow >= ERROR_BURST) return;
    errorsInWindow++;
    post({ proto, type: "error", message: truncateCodePoints(message || "Unknown error", MAX_ERROR_LENGTH) });
  };
  const describe = (value: unknown): string => {
    try {
      if (typeof value === "string") return value;
      if (value && typeof value === "object" && typeof (value as Error).message === "string") {
        const e = value as Error;
        return e.name && e.message ? `${e.name}: ${e.message}` : e.message || String(e.name || "Error");
      }
      return String(value);
    } catch {
      return "Unprintable value";
    }
  };
  win.addEventListener("error", (event) => {
    const e = event as ErrorEvent;
    let message = typeof e.message === "string" && e.message ? e.message : describe(e.error);
    if (typeof e.filename === "string" && e.filename) {
      let file = e.filename;
      try {
        file = new URL(e.filename).pathname;
      } catch {
        // keep the raw name
      }
      message += ` (${file}:${e.lineno ?? 0}:${e.colno ?? 0})`;
    }
    reportError(message);
  });
  win.addEventListener("unhandledrejection", (event) => {
    reportError(`Unhandled rejection: ${describe((event as PromiseRejectionEvent).reason)}`);
  });
  const safely = (fn: () => void) => {
    try {
      fn();
    } catch (err) {
      reportError(describe(err));
    }
  };

  // ---------------------------------------------------------------- input
  let lastInputPost = -Infinity;
  const noteActivity = () => {
    const now = nativePerfNow();
    if (now - lastInputPost < config.inputThrottleMs) return;
    lastInputPost = now;
    post({ proto, type: "input" });
  };

  /** Presses the game has seen and not yet seen released, so a release during a pause can still reach it. */
  const held = new Set<string>();
  const pressKeys = (e: Event): string[] => {
    switch (e.type) {
      case "keydown":
      case "keyup":
        return [`k:${(e as KeyboardEvent).code || (e as KeyboardEvent).key}`];
      case "mousedown":
      case "mouseup":
        return [`m:${(e as MouseEvent).button}`];
      case "pointerdown":
      case "pointerup":
      case "pointercancel":
        return [`p:${(e as PointerEvent).pointerId}`];
      case "touchstart":
      case "touchend":
      case "touchcancel":
        return Array.from((e as TouchEvent).changedTouches ?? [], (t) => `t:${t.identifier}`);
      default:
        return [];
    }
  };
  const isPress = (type: string) => type === "keydown" || type === "mousedown" || type === "pointerdown" || type === "touchstart";
  const isRelease = (type: string) =>
    type === "keyup" || type === "mouseup" || type === "pointerup" || type === "pointercancel" || type === "touchend" || type === "touchcancel";

  const onInput = (e: Event) => {
    if (ACTIVITY_EVENTS.has(e.type)) noteActivity();
    if (!paused) {
      if (isPress(e.type)) for (const k of pressKeys(e)) held.add(k);
      else if (isRelease(e.type)) for (const k of pressKeys(e)) held.delete(k);
      return;
    }
    if (isRelease(e.type)) {
      const keys = pressKeys(e);
      if (keys.length > 0 && keys.every((k) => held.has(k))) {
        for (const k of keys) held.delete(k);
        return; // let the game see the release of a press it saw, so nothing stays stuck down
      }
    }
    e.stopImmediatePropagation();
    if (e.cancelable) e.preventDefault();
  };
  for (const type of INPUT_EVENTS) win.addEventListener(type, onInput, { capture: true, passive: false });

  // Gamepads are polled, not evented: once one shows up, the heartbeat checks it for activity.
  let gamepads = false;
  win.addEventListener("gamepadconnected", () => {
    gamepads = true;
  });
  const pollGamepads = () => {
    let pads: ReadonlyArray<Gamepad | null>;
    try {
      pads = win.navigator.getGamepads?.() ?? [];
    } catch {
      gamepads = false; // not allowed in this frame
      return;
    }
    for (const pad of pads) {
      if (!pad) continue;
      if (pad.buttons.some((b) => b.pressed) || pad.axes.some((a) => Math.abs(a) > GAMEPAD_AXIS_ACTIVE)) {
        noteActivity();
        return;
      }
    }
  };

  // ---------------------------------------------------------------- liveness
  // Driven by the native rAF, so a hung main thread (or a hidden tab) stops frames. It keeps beating while paused.
  let lastFramePost = -Infinity;
  const beat = () => {
    const now = nativePerfNow();
    if (now - lastFramePost >= config.frameIntervalMs) {
      lastFramePost = now;
      post({ proto, type: "frame" });
    }
    if (gamepads) pollGamepads();
    nativeRaf(beat);
  };
  nativeRaf(beat);

  // ---------------------------------------------------------------- pause and resume
  const pauseCallbacks = new Set<(reason: string) => void>();
  const resumeCallbacks = new Set<() => void>();

  /**
   * Emscripten's hooks throw in ordinary states (e.g. "MainLoop.scheduler is not a function" when the game
   * never set a main loop). The shim freezes the game anyway, so a throw here is not the game breaking:
   * it is swallowed, never reported as `error`, which the play page counts toward "game broken".
   */
  const callModule = (method: "pauseMainLoop" | "resumeMainLoop") => {
    try {
      const mod = win.Module;
      const fn = mod && typeof mod === "object" ? mod[method] : undefined;
      if (typeof fn === "function") fn.call(mod);
    } catch {
      // deliberately not reported
    }
  };

  const pause = (reason: string) => {
    if (paused) return;
    callModule("pauseMainLoop");
    pausedAtPerf = nativePerfNow();
    pausedAtDate = nativeDateNow();
    paused = true;

    for (const t of timers.values()) {
      if (t.handle !== null) nativeClearTimeout(t.handle);
      t.handle = null;
    }
    for (const f of frames.values()) {
      if (f.handle !== null) nativeCaf(f.handle);
      f.handle = null;
    }
    for (const ctx of contexts) {
      if (ctx.state === "closed") contexts.delete(ctx);
      else if (ctx.state === "running") {
        suspendedByShim.add(ctx);
        ctx.suspend().catch(noop);
      }
    }
    const playing = new Set<HTMLMediaElement>(media);
    for (const el of Array.from(doc.querySelectorAll("audio, video"))) playing.add(el as HTMLMediaElement);
    for (const el of playing) {
      if (el.paused) {
        media.delete(el);
        continue;
      }
      mediaPausedByShim.add(el);
      safely(() => el.pause());
    }
    // The play page overlays the frame; a fullscreen or pointer-locked game would hide it or trap the cursor.
    if (doc.fullscreenElement && typeof doc.exitFullscreen === "function") safely(() => void doc.exitFullscreen()?.catch?.(noop));
    if (doc.pointerLockElement && typeof doc.exitPointerLock === "function") safely(() => doc.exitPointerLock());

    for (const cb of Array.from(pauseCallbacks)) safely(() => cb(reason));
  };

  const resume = () => {
    if (!paused) return;
    perfOffset += Math.max(0, nativePerfNow() - pausedAtPerf);
    dateOffset += Math.max(0, nativeDateNow() - pausedAtDate);
    paused = false;

    // Re-arm with the game time each timer had left, against one clock reading, earliest first and ties in
    // creation order. Rounding up keeps truncation from firing any timer before it is due.
    const now = gameNow();
    const pending = Array.from(timers.values()).sort((a, b) => a.due - b.due || a.seq - b.seq);
    for (const t of pending) armTimer(t, Math.max(0, Math.ceil(t.due - now)));
    for (const [id, f] of frames) armFrame(id, f);
    for (const ctx of suspendedByShim) if (ctx.state !== "closed") ctx.resume().catch(noop);
    suspendedByShim.clear();
    for (const el of mediaPausedByShim) {
      try {
        el.play().catch(noop);
      } catch {
        // an element that cannot play any more stays paused
      }
    }
    mediaPausedByShim.clear();
    callModule("resumeMainLoop");

    for (const cb of Array.from(resumeCallbacks)) safely(cb);
  };

  // ---------------------------------------------------------------- play tokens
  // Only games that ask get tokens: the page fetches them for a game server, and time under a token is billed.
  let playToken: string | null = null;
  let tokensWanted = false;
  const tokenCallbacks = new Set<(token: string | null) => void>();
  const requestTokens = () => post({ proto, type: "play-token-request" });
  const wantTokens = () => {
    if (tokensWanted) return;
    tokensWanted = true;
    requestTokens();
  };
  const receiveToken = (token: string | null) => {
    if (token === playToken) return;
    playToken = token;
    for (const cb of Array.from(tokenCallbacks)) safely(() => cb(token));
  };

  // ---------------------------------------------------------------- ready and parent messages
  let loaded = false;
  const postReady = () => {
    post({ proto, type: "ready", shim: config.version });
    // The page may have started listening after the first request (`hello` re-sends both).
    if (tokensWanted) requestTokens();
  };
  if (doc.readyState === "complete") {
    loaded = true;
    postReady();
  } else {
    win.addEventListener(
      "load",
      () => {
        loaded = true;
        postReady();
      },
      { once: true },
    );
  }

  win.addEventListener("message", (event) => {
    const e = event as MessageEvent;
    if (e.source !== win.parent || win.parent === win) return;
    if (lockedOrigin === null) {
      if (!isAllowedOrigin(e.origin)) return;
      lockedOrigin = e.origin;
    } else if (e.origin !== lockedOrigin) return;
    const msg = parseParentMessage(e.data, config.proto);
    if (!msg) return;
    if (msg.type === "pause") pause(msg.reason);
    else if (msg.type === "resume") resume();
    else if (msg.type === "play-token") receiveToken(msg.token);
    else if (loaded) postReady(); // `hello`: the page may have started listening after our `ready`
  });

  // ---------------------------------------------------------------- SDK
  const sdk: OwndSdk = Object.freeze({
    version: config.version,
    level(n: number) {
      if (!isValidLevel(n)) {
        win.console?.warn?.(`ownd.level expects an integer from 0 to 100000, got ${String(n)}`);
        return;
      }
      post({ proto, type: "level", n });
    },
    onPause(cb: (reason: string) => void) {
      if (typeof cb !== "function") throw new TypeError("ownd.onPause expects a function");
      pauseCallbacks.add(cb);
      return () => void pauseCallbacks.delete(cb);
    },
    onResume(cb: () => void) {
      if (typeof cb !== "function") throw new TypeError("ownd.onResume expects a function");
      resumeCallbacks.add(cb);
      return () => void resumeCallbacks.delete(cb);
    },
    finished() {
      post({ proto, type: "finished" });
    },
    playToken() {
      wantTokens();
      return playToken;
    },
    onPlayToken(cb: (token: string | null) => void) {
      if (typeof cb !== "function") throw new TypeError("ownd.onPlayToken expects a function");
      tokenCallbacks.add(cb);
      wantTokens();
      return () => void tokenCallbacks.delete(cb);
    },
  });
  Object.defineProperty(win, "ownd", { value: sdk, configurable: true, writable: true, enumerable: false });

  const handle: ShimHandle = {
    get paused() {
      return paused;
    },
    sdk,
    pause,
    resume,
  };
  Object.defineProperty(win, MARK, { value: handle });
  return handle;
}
