/**
 * SSE needs a real socket (inject waits for the response to end), so this file listens on 43075,
 * the first port of this package's allotted 43075-43079 range.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ckb, streamEventSchema, type StreamEvent } from "@ownd/core";
import { call, invoiceFor, newPlayer, openSession, pay, payMinutes, seedGame, setup, type T } from "./helpers";

const PORT = 43075;
const base = `http://127.0.0.1:${PORT}`;
let t: T;
const streams: AbortController[] = [];

beforeEach(async () => {
  t = await setup();
  await t.app.listen({ port: PORT, host: "127.0.0.1" });
});
afterEach(async () => {
  for (const c of streams.splice(0)) c.abort();
  await t.close();
});

class Stream {
  private buf = "";
  private readonly events: StreamEvent[] = [];
  ended = false;
  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {
    void this.pump();
  }
  private async pump() {
    const dec = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await this.reader.read();
        if (done) break;
        this.buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = this.buf.indexOf("\n\n")) >= 0) {
          const frame = this.buf.slice(0, i);
          this.buf = this.buf.slice(i + 2);
          const data = frame
            .split("\n")
            .filter((l) => l.startsWith("data: "))
            .map((l) => l.slice(6))
            .join("\n");
          if (data) this.events.push(streamEventSchema.parse(JSON.parse(data)));
        }
      }
    } catch {
      // aborted
    }
    this.ended = true;
  }
  async next(type: StreamEvent["type"], timeoutMs = 3000): Promise<StreamEvent> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const idx = this.events.findIndex((e) => e.type === type);
      if (idx >= 0) return this.events.splice(idx, 1)[0]!;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`no ${type} event within ${timeoutMs} ms`);
  }
  async waitEnd(timeoutMs = 3000) {
    const until = Date.now() + timeoutMs;
    while (!this.ended && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
    return this.ended;
  }
}

async function open(path: string, headers: Record<string, string> = {}) {
  const ctrl = new AbortController();
  streams.push(ctrl);
  const res = await fetch(base + path, { headers, signal: ctrl.signal });
  return { res, stream: res.ok ? new Stream(res.body!.getReader()) : null };
}

describe("GET /api/sessions/:id/stream", () => {
  it("delivers minute-arrived, budget notices and owned to the page", async () => {
    const g = await seedGame(t, { priceShannons: ckb(10), medianMinutes: 4, freeMinutes: 1 });
    const p = await newPlayer(t);
    await call(t, { method: "PUT", url: "/api/me/budget", token: p.token, payload: { dailyLimit: ckb(10).toString() } });
    const ses = await openSession(t, p, g.slug);
    const { res, stream } = await open(`/api/sessions/${ses.sessionId}/stream?ticket=${ses.streamTicket}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);

    const inv = await invoiceFor(t, p, { sessionId: ses.sessionId, slug: g.slug, minute: 1, prev: null });
    await pay(t, p, inv, { report: false });
    await t.jobs.run("minuteConfirmer");
    const arrived = await stream!.next("minute-arrived");
    expect(arrived).toMatchObject({ type: "minute-arrived", minute: 1, paymentHash: inv.paymentHash });
    const notice = await stream!.next("notice");
    expect(notice).toMatchObject({ notice: { kind: "budget50" } });
    expect((await stream!.next("budget")).type).toBe("budget");

    await payMinutes(t, p, ses.sessionId, g.slug, 2, 3, inv.paymentHash);
    expect(await stream!.next("owned")).toEqual({ type: "owned", slug: g.slug });
  });

  it("tells the old device it was taken over and closes its stream", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug, { deviceId: "laptop-0001" });
    const { stream } = await open(`/api/sessions/${ses.sessionId}/stream?ticket=${ses.streamTicket}`);
    await new Promise((r) => setTimeout(r, 50));
    await openSession(t, p, g.slug, { deviceId: "phone-00001", takeover: true });
    expect(await stream!.next("takeover")).toEqual({ type: "takeover", by: "another-device" });
    expect(await stream!.waitEnd()).toBe(true);
  });

  it("shuts down promptly with a stream still open", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    const { stream } = await open(`/api/sessions/${ses.sessionId}/stream?ticket=${ses.streamTicket}`);
    await new Promise((r) => setTimeout(r, 50));
    const started = Date.now();
    await Promise.race([t.app.close(), new Promise((_, reject) => setTimeout(() => reject(new Error("close hung")), 3000))]);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(await stream!.waitEnd()).toBe(true);
  });

  it("authenticates with the session's own ticket or the player's bearer token only", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const a = await openSession(t, p, g.slug);
    const other = await newPlayer(t);
    const b = await openSession(t, other, g.slug);
    expect((await open(`/api/sessions/${a.sessionId}/stream?ticket=${b.streamTicket}`)).res.status).toBe(401);
    expect((await open(`/api/sessions/${a.sessionId}/stream`)).res.status).toBe(401);
    expect((await open(`/api/sessions/${a.sessionId}/stream`, { authorization: `Bearer ${other.token}` })).res.status).toBe(404);
    const ok = await open(`/api/sessions/${a.sessionId}/stream`, { authorization: `Bearer ${p.token}` });
    expect(ok.res.status).toBe(200);
    await call(t, { method: "POST", url: `/api/sessions/${a.sessionId}/end`, token: p.token, payload: { reason: "quit", activeMs: 0 } });
    expect(await ok.stream!.waitEnd()).toBe(true);
    expect((await open(`/api/sessions/${a.sessionId}/stream?ticket=${a.streamTicket}`)).res.status).toBe(400);
  });
});
