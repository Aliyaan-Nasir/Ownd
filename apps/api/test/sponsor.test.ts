import { afterEach, describe, expect, it } from "vitest";
import { ckb, meResponse, sponsorResponse } from "@ownd/core";
import { call, newPlayer, setup, type T, type TestPlayer } from "./helpers";

let t: T;
afterEach(async () => t.close());

const sponsor = (p: TestPlayer, ip = "203.0.113.7") => call(t, { method: "POST", url: "/api/sponsor", token: p.token, remoteAddress: ip });

describe("POST /api/sponsor", () => {
  it("funds a player once and reports confirmation", async () => {
    t = await setup();
    const p = await newPlayer(t);
    const first = sponsorResponse.parse((await sponsor(p)).json());
    expect(first).toMatchObject({ status: "sent", amount: ckb(1100).toString() });
    expect(t.chain.sent).toEqual([{ to: p.address, amount: ckb(1100), hash: first.txHash }]);
    const again = sponsorResponse.parse((await sponsor(p)).json());
    expect(again).toEqual({ status: "already", txHash: first.txHash, amount: first.amount });
    expect(t.chain.sent).toHaveLength(1);

    t.chain.statuses.set(first.txHash, "committed");
    await t.jobs.run("sponsorConfirmer");
    expect(sponsorResponse.parse((await sponsor(p)).json()).status).toBe("confirmed");
    const me = meResponse.parse((await call(t, { method: "GET", url: "/api/me", token: p.token })).json());
    expect(me.sponsor).toEqual({ status: "confirmed", txHash: first.txHash, amount: ckb(1100).toString() });
  });

  it("limits grants per hashed IP per day", async () => {
    t = await setup({ env: { SPONSOR_PER_IP_DAILY: "2" } });
    const players = [await newPlayer(t), await newPlayer(t), await newPlayer(t)];
    expect((await sponsor(players[0]!)).statusCode).toBe(200);
    expect((await sponsor(players[1]!)).statusCode).toBe(200);
    const third = await sponsor(players[2]!);
    expect(third.statusCode).toBe(429);
    expect(third.json().code).toBe("rate_limited");
    expect((await sponsor(players[2]!, "198.51.100.9")).statusCode).toBe(200);
  });

  it("stops at the daily ceiling", async () => {
    t = await setup({ env: { SPONSOR_DAILY_CEILING: "2200" } });
    const players = [await newPlayer(t), await newPlayer(t), await newPlayer(t)];
    expect((await sponsor(players[0]!, "192.0.2.1")).statusCode).toBe(200);
    expect((await sponsor(players[1]!, "192.0.2.2")).statusCode).toBe(200);
    const over = await sponsor(players[2]!, "192.0.2.3");
    expect(over.statusCode).toBe(503);
    expect(over.json().code).toBe("sponsor_unavailable");
    t.clock.advance(24 * 3600_000);
    expect((await sponsor(players[2]!, "192.0.2.3")).statusCode).toBe(200);
  });

  it("lets the player retry after a failed transfer", async () => {
    t = await setup();
    const p = await newPlayer(t);
    t.chain.failSends = true;
    const failed = await sponsor(p);
    expect(failed.statusCode).toBe(503);
    expect(failed.json().code).toBe("sponsor_unavailable");
    t.chain.failSends = false;
    expect((await sponsor(p)).json().status).toBe("sent");
  });

  it("sends treasury transfers one at a time", async () => {
    t = await setup();
    const players = await Promise.all(Array.from({ length: 5 }, () => newPlayer(t)));
    const results = await Promise.all(players.map((p, i) => sponsor(p, `192.0.2.${i + 10}`)));
    expect(results.every((r) => r.statusCode === 200)).toBe(true);
    expect(t.chain.sent).toHaveLength(5);
    expect(t.chain.maxConcurrentSends).toBe(1);
  });

  it("requires sign-in", async () => {
    t = await setup();
    expect((await call(t, { method: "POST", url: "/api/sponsor" })).statusCode).toBe(401);
  });
});
