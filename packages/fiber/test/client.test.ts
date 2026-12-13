import { describe, expect, it } from "vitest";
import { FiberClient, FiberRpcError, FiberTransportError } from "../src/client";

function fakeFetch(handler: (body: { method: string; params: unknown[] }, n: number) => Response | Promise<Response>) {
  let n = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const impl = (async (_url: string, init: RequestInit) => {
    n++;
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await new Promise((r) => setTimeout(r, 2));
      return await handler(JSON.parse(String(init.body)), n);
    } finally {
      inFlight--;
    }
  }) as unknown as typeof fetch;
  return { impl, calls: () => n, maxInFlight: () => maxInFlight };
}

const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
const noSleep = async () => {};

describe("FiberClient", () => {
  it("sends one params object and returns the result", async () => {
    const f = fakeFetch((b) => {
      expect(b.method).toBe("get_invoice");
      expect(b.params).toEqual([{ payment_hash: "0x01" }]);
      return ok({ status: "Paid" });
    });
    const c = new FiberClient({ url: "http://x", fetch: f.impl });
    await expect(c.call("get_invoice", { payment_hash: "0x01" })).resolves.toEqual({ status: "Paid" });
  });

  it("sends an empty params array when none are given", async () => {
    const f = fakeFetch((b) => {
      expect(b.params).toEqual([]);
      return ok({ pubkey: "02" });
    });
    await new FiberClient({ url: "http://x", fetch: f.impl }).call("node_info");
  });

  it("caps concurrency per node", async () => {
    const f = fakeFetch(() => ok(1));
    const c = new FiberClient({ url: "http://x", fetch: f.impl, concurrency: 3 });
    await Promise.all(Array.from({ length: 20 }, () => c.call("node_info")));
    expect(f.maxInFlight()).toBeLessThanOrEqual(3);
    expect(f.calls()).toBe(20);
  });

  it("retries read-only calls on HTTP 429 with backoff", async () => {
    const f = fakeFetch((_b, n) => (n < 3 ? new Response("busy", { status: 429 }) : ok({ status: "Paid" })));
    const c = new FiberClient({ url: "http://x", fetch: f.impl, sleep: noSleep });
    await expect(c.call("get_invoice", { payment_hash: "0x01" })).resolves.toEqual({ status: "Paid" });
    expect(f.calls()).toBe(3);
  });

  it("never retries send_payment, even on 429", async () => {
    const f = fakeFetch(() => new Response("busy", { status: 429 }));
    const c = new FiberClient({ url: "http://x", fetch: f.impl, sleep: noSleep });
    await expect(c.call("send_payment", { invoice: "fibt..." })).rejects.toBeInstanceOf(FiberTransportError);
    expect(f.calls()).toBe(1);
  });

  it("gives up after maxRetries", async () => {
    const f = fakeFetch(() => new Response("down", { status: 503 }));
    const c = new FiberClient({ url: "http://x", fetch: f.impl, sleep: noSleep, maxRetries: 2 });
    await expect(c.call("node_info")).rejects.toBeInstanceOf(FiberTransportError);
    expect(f.calls()).toBe(3);
  });

  it("surfaces JSON-RPC errors without retrying", async () => {
    const f = fakeFetch(() => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "Payment session not found" } })));
    const c = new FiberClient({ url: "http://x", fetch: f.impl, sleep: noSleep });
    const err = (await c.call("get_payment", { payment_hash: "0x01" }).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(FiberRpcError);
    expect(err.message).toMatch(/Payment session not found/);
    expect(f.calls()).toBe(1);
  });

  it("sends the Biscuit token as a bearer header", async () => {
    let auth: string | null = null;
    const impl = (async (_u: string, init: RequestInit) => {
      auth = new Headers(init.headers).get("authorization");
      return ok(1);
    }) as unknown as typeof fetch;
    await new FiberClient({ url: "http://x", fetch: impl, token: "tok" }).call("node_info");
    expect(auth).toBe("Bearer tok");
  });
});
