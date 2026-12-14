import { SHIM_PROTOCOL, type ParentToGame } from "@ownd/core";
import { vi } from "vitest";
import { MockApi, type MockConfig } from "../lib/api/mock";
import { PlayController, type PlayHost } from "../lib/play/controller";
import { TabHub, type TabCoordinator } from "../lib/play/tabs";
import { KEYS, MemoryKeyValue, type KeyValue } from "../lib/storage";
import { FakeWallet, type FakeWalletOptions } from "../lib/wallet/fake";

export const MIN = 60_000;
export const GAMES_BASE = "http://games.localhost:43080";
export const SLUG = "elevator-saga";
export const ORIGIN = `http://${SLUG}.games.localhost:43080`;

export function useClock(): void {
  vi.useFakeTimers({ now: new Date("2026-12-14T10:00:00Z"), toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
}

export class FakeHost implements PlayHost {
  hidden = false;
  online = true;
  private vis = new Set<() => void>();
  private net = new Set<() => void>();
  private hide = new Set<() => void>();
  private msg = new Set<(e: { origin: string; source: unknown; data: unknown }) => void>();
  isHidden = () => this.hidden;
  isOnline = () => this.online;
  onVisibility(cb: () => void) {
    this.vis.add(cb);
    return () => this.vis.delete(cb);
  }
  onOnline(cb: () => void) {
    this.net.add(cb);
    return () => this.net.delete(cb);
  }
  onPageHide(cb: () => void) {
    this.hide.add(cb);
    return () => this.hide.delete(cb);
  }
  onMessage(cb: (e: { origin: string; source: unknown; data: unknown }) => void) {
    this.msg.add(cb);
    return () => this.msg.delete(cb);
  }
  setHidden(h: boolean) {
    this.hidden = h;
    for (const cb of this.vis) cb();
  }
  setOnline(o: boolean) {
    this.online = o;
    for (const cb of this.net) cb();
  }
  pageHide() {
    for (const cb of this.hide) cb();
  }
  message(origin: string, source: unknown, data: unknown) {
    for (const cb of this.msg) cb({ origin, source, data });
  }
}

export class FakeFrame {
  readonly sent: { msg: ParentToGame; origin: string }[] = [];
  postMessage(msg: ParentToGame, origin: string) {
    this.sent.push({ msg, origin });
  }
  last(): ParentToGame | undefined {
    return this.sent.at(-1)?.msg;
  }
}

export interface Rig {
  kv: KeyValue;
  api: MockApi;
  wallet: FakeWallet;
  host: FakeHost;
  frame: FakeFrame;
  tabs: TabCoordinator;
  hub: TabHub;
  c: PlayController;
  /** Plays for `ms`, with input and frame liveness from the game like a real shim. */
  play(ms: number, o?: { input?: boolean; frames?: boolean }): Promise<void>;
  wait(ms: number): Promise<void>;
  game(type: "ready" | "input" | "frame"): void;
  /** Hubs handed to the wallet factory. */
  hubs: { pubkey: string; peerAddress: string }[];
}

export interface RigOptions {
  mock?: MockConfig;
  wallet?: FakeWalletOptions;
  kv?: KeyValue;
  api?: MockApi;
  hub?: TabHub;
  deviceId?: string;
  slug?: string;
  persistWallet?: boolean;
}

export async function rig(o: RigOptions = {}): Promise<Rig> {
  const kv = o.kv ?? new MemoryKeyValue();
  kv.set(KEYS.adult, "1");
  const api = o.api ?? new MockApi(kv, { minuteMs: MIN, idleTimeoutMs: 30 * MIN, ...o.mock }, { gamesBase: GAMES_BASE });
  const wallet = new FakeWallet({
    kv,
    persist: o.persistWallet,
    timings: { starting: 100, funding: 200, connecting: 100, opening: 300 },
    payDelayMs: 400,
    requestFunding: async () => {
      await api.sponsor();
    },
    ...o.wallet,
  });
  const hubs: { pubkey: string; peerAddress: string }[] = [];
  const hub = o.hub ?? new TabHub();
  const tabs = hub.tab();
  const host = new FakeHost();
  const frame = new FakeFrame();
  const slug = o.slug ?? SLUG;
  const origin = `http://${slug}.games.localhost:43080`;
  const c = new PlayController({ api, wallet, slug, kv, tabs, visitorId: "v_test_visitor", deviceId: o.deviceId ?? "d_test_device", host, onHub: (h) => hubs.push(h) });
  c.attachFrame(frame);
  c.frameLoaded("http://localhost:43080");
  await c.start();
  const game = (type: "ready" | "input" | "frame") =>
    host.message(origin, frame, type === "ready" ? { proto: SHIM_PROTOCOL, type, shim: "test" } : { proto: SHIM_PROTOCOL, type });
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms).then(() => undefined);
  const play = async (ms: number, p: { input?: boolean; frames?: boolean } = {}) => {
    let left = ms;
    while (left > 0) {
      const stepMs = Math.min(2_000, left);
      if (p.input !== false) game("input");
      if (p.frames !== false) game("frame");
      await wait(stepMs);
      left -= stepMs;
    }
  };
  return { kv, api, wallet, host, frame, tabs, hub, c, play, wait, game, hubs };
}

/** Boots a rig, makes the game ready and lets the wallet finish setting up. */
export async function ready(o: RigOptions = {}): Promise<Rig> {
  const r = await rig(o);
  r.game("ready");
  await r.wait(1_000);
  return r;
}
