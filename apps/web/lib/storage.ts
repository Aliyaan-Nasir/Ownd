/**
 * Small persistent key-value helpers over localStorage, with an in-memory fallback for SSR and tests.
 * Keys are namespaced "ownd:".
 */

export interface KeyValue {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export class MemoryKeyValue implements KeyValue {
  private readonly map = new Map<string, string>();
  get(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  set(key: string, value: string): void {
    this.map.set(key, value);
  }
  remove(key: string): void {
    this.map.delete(key);
  }
}

class LocalKeyValue implements KeyValue {
  get(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  set(key: string, value: string): void {
    window.localStorage.setItem(key, value);
  }
  remove(key: string): void {
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* storage unavailable */
    }
  }
}

let shared: KeyValue | null = null;

/** localStorage in the browser, memory elsewhere. */
export function browserStore(): KeyValue {
  if (shared) return shared;
  shared = typeof window !== "undefined" && typeof window.localStorage !== "undefined" ? new LocalKeyValue() : new MemoryKeyValue();
  return shared;
}

export function readJson<T>(kv: KeyValue, key: string, fallback: T): T {
  const raw = kv.get(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(kv: KeyValue, key: string, value: unknown): void {
  kv.set(key, JSON.stringify(value, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v)));
}

export function randomId(bytes = 12): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

export const KEYS = {
  playerToken: "ownd:player-token",
  devToken: "ownd:dev-token",
  devProfile: "ownd:dev-profile",
  visitor: "ownd:visitor",
  device: "ownd:device",
  adult: "ownd:adult",
  payments: "ownd:payments",
  funnel: "ownd:funnel",
  celebrated: "ownd:celebrated",
  mockDb: "ownd:mock-db",
  mockConfig: "ownd:mock-config",
  fakeWallet: "ownd:fake-wallet",
  hub: "ownd:hub",
} as const;

/** Stable anonymous id for funnel and arm assignment. */
export function visitorId(kv: KeyValue = browserStore()): string {
  let v = kv.get(KEYS.visitor);
  if (!v) {
    v = `v_${randomId(10)}`;
    kv.set(KEYS.visitor, v);
  }
  return v;
}

/** Stable id for the device lease (one metered session per player). */
export function deviceId(kv: KeyValue = browserStore()): string {
  let v = kv.get(KEYS.device);
  if (!v) {
    v = `d_${randomId(10)}`;
    kv.set(KEYS.device, v);
  }
  return v;
}
