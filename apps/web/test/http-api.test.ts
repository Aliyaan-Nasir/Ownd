import { describe, expect, it, vi } from "vitest";
import { HttpApi } from "../lib/api/http";
import { OwndApiError } from "../lib/api/errors";
import { KEYS, MemoryKeyValue } from "../lib/storage";

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function api(reply: (url: string) => { status?: number; json: unknown }) {
  const seen: Seen[] = [];
  const kv = new MemoryKeyValue();
  kv.set(KEYS.playerToken, "pt_secret");
  kv.set(KEYS.visitor, "v_0123456789abcdef");
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen.push({ url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body });
    const r = reply(url);
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { http: new HttpApi("/api", kv, fetchImpl), seen };
}

const budget = { dailyLimit: "10000000000", spentToday: "0", alerted50: false, alerted90: false, day: "2026-12-14" };

describe("HttpApi", () => {
  it("uses the player and developer nonce routes", async () => {
    const { http, seen } = api(() => ({ json: { nonce: "n".repeat(32), expiresAt: 1 } }));
    await http.nonce("player");
    await http.nonce("developer");
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(["POST /api/auth/nonce", "POST /api/dev/auth/nonce"]);
  });

  it("sends x-visitor-id where the API assigns the store-copy arm", async () => {
    const { http, seen } = api((url) => ({ json: url.includes("/funnel") ? { ok: true, recorded: true } : { game: {}, arm: "A" } }));
    await http.funnel({ visitorId: "v_0123456789abcdef", slug: "elevator-saga", arm: "A", stage: "opened" });
    await http.getGame("elevator-saga", "ignored").catch(() => undefined);
    expect(seen.map((s) => s.headers["x-visitor-id"])).toEqual(["v_0123456789abcdef", "v_0123456789abcdef"]);
    expect(seen[1]?.url).toBe("/api/games/elevator-saga");
  });

  it("sends the bearer token and unwraps response envelopes", async () => {
    const { http, seen } = api(() => ({ json: { budget } }));
    await expect(http.putBudget({ dailyLimit: "10000000000" })).resolves.toEqual(budget);
    expect(seen[0]?.headers.Authorization).toBe("Bearer pt_secret");
  });

  it("reads receipts from GET /api/minutes?slug=", async () => {
    const { http, seen } = api(() => ({ json: { rows: [], priceShannons: "30000000000" } }));
    await http.receipts("cube-composer");
    expect(seen[0]?.url).toBe("/api/minutes?slug=cube-composer");
  });

  it("maps error bodies to typed codes", async () => {
    const { http } = api(() => ({ status: 402, json: { code: "budget_exhausted", message: "Today's budget is used" } }));
    const err = await http.requestMinute({} as never).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OwndApiError);
    expect((err as OwndApiError).code).toBe("budget_exhausted");
  });

  it("opens the event stream with the session ticket and hears named events", async () => {
    const opened: FakeEventSource[] = [];
    class FakeEventSource {
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onmessage: ((m: MessageEvent<string>) => void) | null = null;
      readonly listeners = new Map<string, (m: MessageEvent<string>) => void>();
      closed = false;
      constructor(readonly url: string) {
        opened.push(this);
      }
      addEventListener(type: string, fn: (m: MessageEvent<string>) => void) {
        this.listeners.set(type, fn);
      }
      close() {
        this.closed = true;
      }
    }
    vi.stubGlobal("EventSource", FakeEventSource);
    const { http } = api(() => ({ json: {} }));
    const events: unknown[] = [];
    const stop = http.stream("s_1", "tk 1", { onEvent: (e) => events.push(e) });
    const es = opened[0] as FakeEventSource;
    expect(es.url).toBe("/api/sessions/s_1/stream?ticket=tk%201");
    const arrived = { type: "minute-arrived", minute: 11, paymentHash: "0x" + "ab".repeat(32), at: 5 };
    es.listeners.get("minute-arrived")?.({ data: JSON.stringify(arrived) } as MessageEvent<string>);
    expect(events).toEqual([arrived]);
    stop();
    expect(es.closed).toBe(true);
    vi.unstubAllGlobals();
  });

  it("reopens the stream itself when a redial gets an HTTP error (EventSource gives up then), backing off", async () => {
    vi.useFakeTimers();
    const opened: Array<{ readyState: number; onopen: (() => void) | null; onerror: (() => void) | null; closed: boolean }> = [];
    class FakeEventSource {
      readyState = 0;
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onmessage: unknown = null;
      closed = false;
      constructor(readonly url: string) {
        opened.push(this);
      }
      addEventListener() {}
      close() {
        this.closed = true;
        this.readyState = 2;
      }
    }
    vi.stubGlobal("EventSource", FakeEventSource);
    const { http } = api(() => ({ json: {} }));
    const status: boolean[] = [];
    const stop = http.stream("s_1", "tk", { onEvent: () => undefined, onStatus: (up) => status.push(up) });
    opened[0]!.onopen?.();
    // A drop it redials by itself (still CONNECTING): no new source.
    opened[0]!.readyState = 0;
    opened[0]!.onerror?.();
    vi.advanceTimersByTime(5_000);
    expect(opened).toHaveLength(1);
    // A redial answered 502: EventSource is CLOSED for good, so a new one opens after 1 s, then 2 s.
    opened[0]!.readyState = 2;
    opened[0]!.onerror?.();
    vi.advanceTimersByTime(999);
    expect(opened).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(opened).toHaveLength(2);
    opened[1]!.readyState = 2;
    opened[1]!.onerror?.();
    vi.advanceTimersByTime(2_000);
    expect(opened).toHaveLength(3);
    opened[2]!.onopen?.();
    expect(status).toEqual([true, false, false, false, true]);
    stop();
    vi.advanceTimersByTime(60_000);
    expect(opened).toHaveLength(3);
    expect(opened[2]!.closed).toBe(true);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("returns null for an unknown passkey backup", async () => {
    const { http, seen } = api(() => ({ status: 404, json: { code: "not_found", message: "no backup" } }));
    await expect(http.passkeyBackup("cred_1")).resolves.toBeNull();
    expect(seen[0]?.url).toBe("/api/passkeys/cred_1");
  });

  it("rejects responses that do not match the contract", async () => {
    const { http } = api(() => ({ json: { nonsense: true } }));
    await expect(http.me()).rejects.toMatchObject({ code: "bad_response" });
  });
});
