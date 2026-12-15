import { afterEach, describe, expect, it } from "vitest";
import * as s from "../src/db/schema";
import { relayClosed, relayLive, relayOpened } from "../src/services/watchtower";
import { minuteReq, newPlayer, openSession, seedGame, setup, type T } from "./helpers";

let t: T;
afterEach(async () => t.close());

/** A watched wallet (its channel registered with the watchtower) in a session of a game with one free minute. */
async function watchedPlayer() {
  const g = await seedGame(t, { freeMinutes: 1 });
  const p = await newPlayer(t);
  const ch = t.hub.addChannel(p.nodePubkey);
  await t.db.insert(s.watchBindings).values({ channelId: ch.channel_id, playerId: p.playerId, createdAt: new Date(t.clock.now()) });
  const ses = await openSession(t, p, g.slug);
  return { p, base: { sessionId: ses.sessionId, slug: g.slug, minute: 1, prev: null } };
}

describe("a watched wallet pays new minutes only while its watchtower link is up", () => {
  it("refuses a new minute with watchtower_offline while the relay is down, and issues it once the link is back", async () => {
    t = await setup({ env: { WATCHTOWER_RPC_URL: "http://127.0.0.1:43099" } });
    const { p, base } = await watchedPlayer();
    const refused = await minuteReq(t, p, base);
    expect(refused.statusCode).toBe(503);
    expect(refused.json().code).toBe("watchtower_offline");
    expect(t.dev1.invoices.size).toBe(0);

    relayOpened(p.playerId);
    try {
      const res = await minuteReq(t, p, base);
      expect(res.statusCode).toBe(200);
      expect(res.json().kind).toBe("invoice");
    } finally {
      relayClosed(p.playerId);
    }
  });

  it("does not gate wallets without a watched channel, or deployments without a watchtower", async () => {
    t = await setup({ env: { WATCHTOWER_RPC_URL: "http://127.0.0.1:43099" } });
    const g = await seedGame(t, { freeMinutes: 1 });
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    expect((await minuteReq(t, p, { sessionId: ses.sessionId, slug: g.slug, minute: 1, prev: null })).statusCode).toBe(200);

    t = (await t.close(), await setup());
    const w = await watchedPlayer();
    expect((await minuteReq(t, w.p, w.base)).statusCode).toBe(200);
  });

  it("counts every open relay of a player: the link is down only when the last one closes", async () => {
    t = await setup();
    relayOpened("pl_x");
    relayOpened("pl_x");
    relayClosed("pl_x");
    expect(relayLive("pl_x")).toBe(true); // a second tab's relay keeps the link up
    relayClosed("pl_x");
    expect(relayLive("pl_x")).toBe(false);
  });
});
