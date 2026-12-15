import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PLAY_TOKEN_GRACE_MS, PLAY_TOKEN_TTL_MS, playTokenKeyResponse, playTokenResponse, verifyPlayTokenResponse, type PlayTokenResponse } from "@ownd/core";
import { base64urlDecode, base64urlEncode, verifyPlayToken } from "@ownd/play-token";
import { verifyPlayToken as verifyWeb } from "@ownd/play-token/web";
import * as s from "../src/db/schema";
import { call, invoiceFor, newPlayer, openSession, pay, payMinutes, seedGame, setup, startSession, type T, type TestPlayer } from "./helpers";

const MIN = 60_000;
let t: T;
beforeEach(async () => {
  t = await setup();
});
afterEach(async () => t.close());

async function token(p: TestPlayer, sessionId: string): Promise<PlayTokenResponse> {
  const res = await call(t, { method: "POST", url: `/api/sessions/${sessionId}/play-token`, token: p.token });
  if (res.statusCode !== 200) throw new Error(`play-token ${res.statusCode} ${res.body}`);
  return playTokenResponse.parse(res.json());
}

async function issued(p: TestPlayer, sessionId: string) {
  const r = await token(p, sessionId);
  if (!r.ok) throw new Error(`no token: ${r.reason}`);
  return r;
}

const beat = (p: TestPlayer, sessionId: string, activeMs: number) =>
  call(t, {
    method: "POST",
    url: `/api/sessions/${sessionId}/heartbeat`,
    token: p.token,
    payload: { activeMs, minute: Math.floor(activeMs / MIN), lastInputAt: t.clock.now(), level: null, paused: [] },
  });

const verifyOnline = (tok: string, game: string) => call(t, { method: "POST", url: "/api/play-token/verify", payload: { token: tok, game } });

async function progress(playerId: string, gameId: string) {
  const [row] = await t.db
    .select()
    .from(s.progress)
    .where(and(eq(s.progress.playerId, playerId), eq(s.progress.gameId, gameId)));
  return row!;
}

describe("GET /api/play-token/key", () => {
  it("serves the public key as hex and JWK", async () => {
    const res = await call(t, { method: "GET", url: "/api/play-token/key" });
    expect(res.statusCode).toBe(200);
    const body = playTokenKeyResponse.parse(res.json());
    expect(body.publicKey).toBe(t.playTokenKey!.publicKeyHex);
    expect(body.kid).toBe(t.playTokenKey!.kid);
    expect(Buffer.from(base64urlDecode(body.jwk.x)!).toString("hex")).toBe(body.publicKey);
    expect(body).toMatchObject({ alg: "Ed25519", issuer: "ownd", net: "testnet", ttlMs: PLAY_TOKEN_TTL_MS });
    expect(res.headers["cache-control"]).toContain("max-age");
  });
});

describe("POST /api/sessions/:id/play-token", () => {
  it("issues a token for a session in its free minutes that verifies offline with the public key", async () => {
    const g = await seedGame(t, { freeMinutes: 10 });
    const p = await newPlayer(t);
    const session = await openSession(t, p, g.slug);
    const now = t.clock.now();
    const r = await issued(p, session.sessionId);
    expect(r.claims).toMatchObject({ v: 1, iss: "ownd", net: "testnet", game: g.slug, sid: session.sessionId, state: "free", iat: now, exp: now + PLAY_TOKEN_TTL_MS, paidUntil: now + 10 * MIN });
    expect(r.activeMs).toBe(0);
    for (const verify of [verifyPlayToken, verifyWeb]) {
      expect(await verify(r.token, { publicKey: t.playTokenKey!.jwk, game: g.slug, now: now + 1_000, network: "testnet" })).toEqual({ ok: true, claims: r.claims });
      expect(await verify(r.token, { publicKey: t.playTokenKey!.jwk, game: "another-game", now })).toEqual({ ok: false, reason: "wrong_game" });
      expect(await verify(r.token, { publicKey: t.playTokenKey!.jwk, game: g.slug, now: r.claims.exp + 5_000 })).toEqual({ ok: false, reason: "expired" });
    }
  });

  it("names the player with a per-game pseudonym that never contains the player id", async () => {
    const g1 = await seedGame(t);
    const g2 = await seedGame(t);
    const p = await newPlayer(t);
    const q = await newPlayer(t);
    const a = (await issued(p, (await openSession(t, p, g1.slug)).sessionId)).claims;
    const again = (await issued(p, (await openSession(t, p, g1.slug)).sessionId)).claims;
    const b = (await issued(p, (await openSession(t, p, g2.slug)).sessionId)).claims;
    const c = (await issued(q, (await openSession(t, q, g1.slug)).sessionId)).claims;
    expect(again.sub).toBe(a.sub);
    expect(again.sid).not.toBe(a.sid);
    expect(b.sub).not.toBe(a.sub);
    expect(c.sub).not.toBe(a.sub);
    expect(a.sub).not.toContain(p.playerId);
    expect(a.sub).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("only serves the player's own session", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const q = await newPlayer(t);
    const session = await openSession(t, p, g.slug);
    expect((await call(t, { method: "POST", url: `/api/sessions/${session.sessionId}/play-token` })).statusCode).toBe(401);
    expect((await call(t, { method: "POST", url: `/api/sessions/${session.sessionId}/play-token`, token: q.token })).statusCode).toBe(404);
  });

  it("refuses ended sessions and sessions another device took over", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ended = await openSession(t, p, g.slug);
    await call(t, { method: "POST", url: `/api/sessions/${ended.sessionId}/end`, token: p.token, payload: { reason: "quit", activeMs: 0 } });
    const res = await call(t, { method: "POST", url: `/api/sessions/${ended.sessionId}/play-token`, token: p.token });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/session has ended/);

    const first = await openSession(t, p, g.slug, { deviceId: "device-phone" });
    await openSession(t, p, g.slug, { deviceId: "device-laptop", takeover: true });
    const taken = await call(t, { method: "POST", url: `/api/sessions/${first.sessionId}/play-token`, token: p.token });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().code).toBe("device_conflict");
  });

  it("gives a silent session no token", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const session = await openSession(t, p, g.slug);
    t.clock.advance(t.config.sessionSilenceMs + 1);
    expect(await token(p, session.sessionId)).toEqual({ ok: false, reason: "silent", activeMs: 0 });
  });

  it("counts time under tokens on the server clock, so a page that under-reports play runs out of free minutes", async () => {
    const g = await seedGame(t, { freeMinutes: 1 });
    const p = await newPlayer(t);
    const session = await openSession(t, p, g.slug);
    let last: PlayTokenResponse | null = null;
    let refusedAt: number | null = null;
    const start = t.clock.now();
    for (let i = 0; i < 12; i++) {
      expect((await beat(p, session.sessionId, 0)).statusCode).toBe(200); // a dishonest page: never any play
      last = await token(p, session.sessionId);
      if (!last.ok) {
        refusedAt = t.clock.now();
        break;
      }
      t.clock.advance(10_000);
    }
    expect(last).toEqual({ ok: false, reason: "not_covered", activeMs: MIN });
    expect(refusedAt! - start).toBe(MIN);
    expect((await progress(p.playerId, g.gameId)).activeMs).toBe(MIN);
  });

  it("a pause forfeits at most one token lifetime", async () => {
    const g = await seedGame(t, { freeMinutes: 10 });
    const p = await newPlayer(t);
    const session = await openSession(t, p, g.slug);
    await issued(p, session.sessionId);
    for (let i = 0; i < 10; i++) {
      t.clock.advance(30_000);
      await beat(p, session.sessionId, 0); // paused: no play, but still heartbeating
    }
    const r = await issued(p, session.sessionId);
    expect(r.activeMs).toBe(PLAY_TOKEN_TTL_MS);
    expect(r.claims.paidUntil).toBe(t.clock.now() + 10 * MIN - PLAY_TOKEN_TTL_MS);
  });

  it("follows the page's own count when it is ahead and keeps the expiry inside the covered time", async () => {
    const g = await seedGame(t, { freeMinutes: 1 });
    const p = await newPlayer(t);
    const session = await openSession(t, p, g.slug);
    await beat(p, session.sessionId, MIN - 3_000);
    const r = await issued(p, session.sessionId);
    const now = t.clock.now();
    expect(r.activeMs).toBe(MIN - 3_000);
    expect(r.claims).toMatchObject({ state: "free", paidUntil: now + 3_000, exp: now + 3_000 + PLAY_TOKEN_GRACE_MS });
  });

  it("says paid once paid minutes cover the play", async () => {
    const g = await seedGame(t, { freeMinutes: 1 });
    const p = await newPlayer(t);
    const session = await openSession(t, p, g.slug);
    await beat(p, session.sessionId, MIN - 15_000);
    await payMinutes(t, p, session.sessionId, g.slug, 1, 2);
    await beat(p, session.sessionId, MIN + 5_000);
    const r = await issued(p, session.sessionId);
    expect(r.claims).toMatchObject({ state: "paid", paidUntil: t.clock.now() + MIN - 5_000, exp: t.clock.now() + PLAY_TOKEN_TTL_MS });
  });

  it("token time ahead of lagging heartbeats still lets the next minute be invoiced, paid and played", async () => {
    const g = await seedGame(t, { freeMinutes: 1 });
    const p = await newPlayer(t);
    const session = await openSession(t, p, g.slug);
    let r = await token(p, session.sessionId);
    for (let i = 1; r.ok; i++) {
      t.clock.advance(7_000);
      await beat(p, session.sessionId, i * 3_000); // the page reports less than the server counts
      r = await token(p, session.sessionId);
    }
    expect(r).toEqual({ ok: false, reason: "not_covered", activeMs: MIN });
    const inv = await invoiceFor(t, p, { sessionId: session.sessionId, slug: g.slug, minute: 1, prev: null });
    await pay(t, p, inv);
    const paid = await issued(p, session.sessionId);
    expect(paid.activeMs).toBe(MIN);
    expect(paid.claims).toMatchObject({ state: "paid", paidUntil: t.clock.now() + MIN });
    // A lagging heartbeat never lowers the server's count.
    await beat(p, session.sessionId, 30_000);
    expect((await progress(p.playerId, g.gameId)).activeMs).toBe(MIN);
  });

  it("says owned with no paid-until for an owner, without counting their time", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    await openSession(t, p, g.slug);
    await t.db.update(s.progress).set({ ownedAt: new Date(t.clock.now()), ownedVia: "paid" }).where(eq(s.progress.playerId, p.playerId));
    const session = await openSession(t, p, g.slug);
    const r = await issued(p, session.sessionId);
    expect(r.claims).toMatchObject({ state: "owned", paidUntil: null, exp: t.clock.now() + PLAY_TOKEN_TTL_MS });
    t.clock.advance(20_000);
    await beat(p, session.sessionId, 0);
    expect((await issued(p, session.sessionId)).activeMs).toBe(0);
  });

  it("answers unavailable when the server has no play token key", async () => {
    await t.close();
    t = await setup({ playTokenKey: null });
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const session = await openSession(t, p, g.slug);
    expect(await token(p, session.sessionId)).toEqual({ ok: false, reason: "unavailable", activeMs: 0 });
    expect((await call(t, { method: "GET", url: "/api/play-token/key" })).statusCode).toBe(503);
    expect((await verifyOnline("a.b", g.slug)).statusCode).toBe(503);
  });
});

describe("POST /api/play-token/verify", () => {
  it("is limited to 120 requests a minute per IP", async () => {
    await t.close();
    t = await setup({ env: { RATE_LIMIT: "true" } });
    const g = await seedGame(t);
    for (let i = 0; i < 120; i++) expect((await verifyOnline("a.b", g.slug)).statusCode).toBe(200);
    const limited = await verifyOnline("a.b", g.slug);
    expect(limited.statusCode).toBe(429);
    expect(limited.json().code).toBe("rate_limited");
  });

  it("checks the token and that its session is still open", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const session = await openSession(t, p, g.slug);
    const r = await issued(p, session.sessionId);

    const ok = verifyPlayTokenResponse.parse((await verifyOnline(r.token, g.slug)).json());
    expect(ok).toEqual({ valid: true, claims: r.claims });
    expect((await verifyOnline(r.token, "another-game")).json()).toEqual({ valid: false, reason: "wrong_game" });
    expect((await verifyOnline("not-a-token", g.slug)).json()).toEqual({ valid: false, reason: "malformed" });
    const sig = r.token.split(".")[1]!;
    const owned = base64urlEncode(new TextEncoder().encode(JSON.stringify({ ...r.claims, state: "owned", paidUntil: null })));
    expect((await verifyOnline(`${owned}.${sig}`, g.slug)).json()).toEqual({ valid: false, reason: "bad_signature" });

    // Ending the session revokes its token for online checks.
    await startSession(t, p, g.slug, { deviceId: "device-one" });
    expect((await verifyOnline(r.token, g.slug)).json()).toEqual({ valid: false, reason: "session_ended" });

    t.clock.advance(PLAY_TOKEN_TTL_MS + 10_000);
    expect((await verifyOnline(r.token, g.slug)).json()).toEqual({ valid: false, reason: "expired" });
  });

  it("rejects bodies that are not a token request", async () => {
    expect((await call(t, { method: "POST", url: "/api/play-token/verify", payload: { token: "x" } })).statusCode).toBe(400);
    expect((await call(t, { method: "POST", url: "/api/play-token/verify", payload: { token: "x".repeat(5000), game: "abc" } })).statusCode).toBe(400);
  });
});
