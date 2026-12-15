import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { ckb } from "@ownd/core";
import * as s from "../src/db/schema";
import { confirmForwards, forwardSettlements } from "../src/services/settlements";
import { newPlayer, setup, type T } from "./helpers";

let t: T;
afterEach(async () => t.close());

const COMMIT = "0x" + "c0".repeat(32);
const SETTLE = "0x" + "5e".repeat(32);

/** A watched in-page wallet whose channel the hub reports force-closed. */
async function forceClosed(opts: { watched?: boolean } = {}) {
  const p = await newPlayer(t);
  const ch = t.hub.addChannel(p.nodePubkey, { state: { state_name: "Closed", state_flags: "UNCOOPERATIVE_LOCAL|WAITING_ONCHAIN_SETTLEMENT" }, shutdown_transaction_hash: COMMIT });
  if (opts.watched !== false) await t.db.insert(s.watchBindings).values({ channelId: ch.channel_id, playerId: p.playerId, createdAt: new Date(t.clock.now()) });
  return { p, ch };
}

describe("forwarding the watchtower's settlements to players", () => {
  it("sends exactly the settled share to the player's own address, once", async () => {
    t = await setup();
    const { p } = await forceClosed();
    t.settlements.settlements.set(COMMIT, [{ txHash: SETTLE, amount: ckb(900), status: "committed" }]);
    expect(await forwardSettlements(t.ctx)).toBe(1);
    expect(t.settlements.forwards).toEqual([{ to: p.address, amount: ckb(900), txHash: expect.stringMatching(/^0x/) }]);
    expect(await forwardSettlements(t.ctx)).toBe(0); // never twice
    expect(t.settlements.forwards).toHaveLength(1);
    const [row] = await t.db.select().from(s.settlementForwards).where(eq(s.settlementForwards.settlementTxHash, SETTLE));
    expect(row).toMatchObject({ playerId: p.playerId, amount: ckb(900), status: "sent", forwardTxHash: t.settlements.forwards[0]!.txHash });
    t.chain.statuses.set(row!.forwardTxHash!, "committed");
    await confirmForwards(t.ctx);
    const [done] = await t.db.select().from(s.settlementForwards);
    expect(done!.status).toBe("confirmed");
  });

  it("waits for the settlement to commit, and ignores channels nobody registered with the watchtower", async () => {
    t = await setup();
    await forceClosed({ watched: false });
    t.settlements.settlements.set(COMMIT, [{ txHash: SETTLE, amount: ckb(900), status: "committed" }]);
    expect(await forwardSettlements(t.ctx)).toBe(0);
    t = (await t.close(), await setup());
    await forceClosed();
    t.settlements.settlements.set(COMMIT, [{ txHash: SETTLE, amount: ckb(900), status: "pending" }]);
    expect(await forwardSettlements(t.ctx)).toBe(0);
    expect(t.settlements.forwards).toHaveLength(0);
  });

  it("retries a forward that failed before it was signed; never resends one that may have gone out", async () => {
    t = await setup();
    await forceClosed();
    t.settlements.settlements.set(COMMIT, [{ txHash: SETTLE, amount: ckb(900), status: "committed" }]);
    t.settlements.failForwards = true;
    expect(await forwardSettlements(t.ctx)).toBe(0);
    expect((await t.db.select().from(s.settlementForwards))[0]!.status).toBe("failed");
    t.settlements.failForwards = false;
    expect(await forwardSettlements(t.ctx)).toBe(1);

    // A forward whose hash was recorded and then errored is "unknown": the chain decides, nothing is sent again.
    t = (await t.close(), await setup());
    await forceClosed();
    t.settlements.settlements.set(COMMIT, [{ txHash: SETTLE, amount: ckb(900), status: "committed" }]);
    const real = t.settlements.forward.bind(t.settlements);
    t.settlements.forward = async (to, amount, onPrepared) => {
      await onPrepared("0x" + "ab".repeat(32));
      throw new Error("connection reset after broadcast");
    };
    expect(await forwardSettlements(t.ctx)).toBe(0);
    t.settlements.forward = real;
    expect(await forwardSettlements(t.ctx)).toBe(0);
    expect((await t.db.select().from(s.settlementForwards))[0]!.status).toBe("unknown");
    expect(t.settlements.forwards).toHaveLength(0);
  });

  it("makes up the commitment fee on a channel closed for recovery when the player's side settled last, and nothing more", async () => {
    t = await setup();
    const { p, ch } = await forceClosed();
    // Recorded when the player asked: a 391 CKB balance, so 491 CKB with the opener's reserve.
    await t.db.insert(s.channelRecoveries).values({ channelId: ch.channel_id.toLowerCase(), playerId: p.playerId, amount: ckb(391), requestedAt: new Date(t.clock.now()) });
    // The hub settled first, so the watchtower unlocked the share less the commitment's 457-shannon fee (testnet drill 9).
    t.settlements.settlements.set(COMMIT, [{ txHash: SETTLE, amount: ckb(491) - 457n, status: "committed" }]);
    expect(await forwardSettlements(t.ctx)).toBe(1);
    expect(t.settlements.forwards).toEqual([{ to: p.address, amount: ckb(491), txHash: expect.stringMatching(/^0x/) }]);
    expect((await t.db.select().from(s.settlementForwards))[0]!.amount).toBe(ckb(491));

    // A shortfall bigger than any closing fee is never made up: something else is wrong, and the settled amount goes.
    t = (await t.close(), await setup());
    const again = await forceClosed();
    await t.db.insert(s.channelRecoveries).values({ channelId: again.ch.channel_id.toLowerCase(), playerId: again.p.playerId, amount: ckb(391), requestedAt: new Date(t.clock.now()) });
    t.settlements.settlements.set(COMMIT, [{ txHash: SETTLE, amount: ckb(400), status: "committed" }]);
    expect(await forwardSettlements(t.ctx)).toBe(1);
    expect(t.settlements.forwards[0]!.amount).toBe(ckb(400));
  });

  it("never forwards to a wallet that bound someone else's channel", async () => {
    t = await setup();
    const victim = await newPlayer(t);
    const thief = await newPlayer(t);
    const ch = t.hub.addChannel(victim.nodePubkey, { state: { state_name: "Closed", state_flags: "UNCOOPERATIVE_REMOTE|WAITING_ONCHAIN_SETTLEMENT" }, shutdown_transaction_hash: COMMIT });
    await t.db.insert(s.watchBindings).values({ channelId: ch.channel_id, playerId: thief.playerId, createdAt: new Date(t.clock.now()) });
    t.settlements.settlements.set(COMMIT, [{ txHash: SETTLE, amount: ckb(900), status: "committed" }]);
    expect(await forwardSettlements(t.ctx)).toBe(0);
    expect(t.settlements.forwards).toHaveLength(0);
  });

  it("is off without a watchtower key", async () => {
    t = await setup();
    await forceClosed();
    (t.ctx as { settlements: unknown }).settlements = null;
    expect(await forwardSettlements(t.ctx)).toBe(0);
  });
});
