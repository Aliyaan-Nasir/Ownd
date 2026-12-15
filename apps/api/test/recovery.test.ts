import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { ckb, myChannelsResponse, recoverMessage } from "@ownd/core";
import * as s from "../src/db/schema";
import { RECOVERY_DELAY_MS, trackRecoveries } from "../src/services/recovery";
import { confirmForwards, forwardSettlements } from "../src/services/settlements";
import { call, newPlayer, seedGame, setup, type T, type TestPlayer } from "./helpers";

let t: T;
afterEach(async () => t.close());

const hexN = (n: bigint) => "0x" + n.toString(16);

/** A player whose hub channel holds `balance` on their side, watched by the watchtower unless told otherwise. */
async function lostChannel(opts: { watched?: boolean; balance?: bigint } = {}) {
  const p = await newPlayer(t);
  const ch = t.hub.addChannel(p.nodePubkey, { local_balance: hexN(ckb(9)), remote_balance: hexN(opts.balance ?? ckb(391)) });
  if (opts.watched !== false) await t.db.insert(s.watchBindings).values({ channelId: ch.channel_id, playerId: p.playerId, createdAt: new Date(t.clock.now()) });
  return { p, ch };
}

async function recover(p: TestPlayer, channelIds: string[], opts: { known?: string[]; signFor?: string[]; signer?: TestPlayer["signer"] } = {}) {
  const { nonce } = (await call(t, { method: "POST", url: "/api/auth/nonce" })).json() as { nonce: string };
  const signature = await (opts.signer ?? p.signer).signMessage(recoverMessage(nonce, [...(opts.signFor ?? channelIds)].sort()));
  return call(t, { method: "POST", url: "/api/me/channels/recover", token: p.token, payload: { nonce, channelIds, knownChannelIds: opts.known ?? [], signature } });
}

async function channels(p: TestPlayer) {
  const res = await call(t, { method: "GET", url: "/api/me/channels", token: p.token });
  expect(res.statusCode).toBe(200);
  return myChannelsResponse.parse(res.json()).channels;
}

describe("recovering a channel a cleared browser lost", () => {
  it("shows the hub's channel with the player's whole share (balance plus opener reserve), closes it on the wallet's signed request, and tracks the money back", async () => {
    t = await setup();
    const { p, ch } = await lostChannel();
    expect(await channels(p)).toEqual([
      { channelId: ch.channel_id, state: "ChannelReady", playerBalance: ckb(491).toString(), watched: true, busy: false, recovery: null },
    ]);

    const res = await recover(p, [ch.channel_id]);
    expect(res.statusCode).toBe(200);
    expect(t.hub.forceClosed).toEqual([ch.channel_id]);
    const [closing] = myChannelsResponse.parse(res.json()).channels;
    expect(closing!.recovery).toMatchObject({ requestedAt: t.clock.now() });

    // The close is on chain: the share is due back after the commitment delay.
    await trackRecoveries(t.ctx);
    const [waiting] = await channels(p);
    expect(waiting!.recovery).toMatchObject({ status: "waiting", expectedBy: t.clock.now() + RECOVERY_DELAY_MS, returnedAmount: null });
    expect(waiting!.playerBalance).toBe(ckb(491).toString());

    // The watchtower claims the share; the forwarder sends it to the player's own address.
    const commitment = ch.shutdown_transaction_hash!;
    const claim = "0x" + "5e".repeat(32);
    t.settlements.settlements.set(commitment, [{ txHash: claim, amount: ckb(491), status: "committed" }]);
    expect(await forwardSettlements(t.ctx)).toBe(1);
    expect(t.settlements.forwards).toEqual([{ to: p.address, amount: ckb(491), txHash: expect.stringMatching(/^0x/) }]);
    expect((await channels(p))[0]!.recovery!.status).toBe("claimed");
    t.chain.statuses.set(t.settlements.forwards[0]!.txHash, "committed");
    await confirmForwards(t.ctx);
    expect((await channels(p))[0]!.recovery).toMatchObject({
      status: "returned",
      returnedAmount: ckb(491).toString(),
      returnedTxHash: t.settlements.forwards[0]!.txHash,
    });

    // Asking again is harmless: nothing is closed twice.
    expect((await recover(p, [ch.channel_id])).statusCode).toBe(200);
    expect(t.hub.forceClosed).toHaveLength(1);
  });

  it("refuses a channel the watchtower does not watch, because closing it would leave the share locked", async () => {
    t = await setup();
    const { p, ch } = await lostChannel({ watched: false });
    expect((await channels(p))[0]!.watched).toBe(false);
    const res = await recover(p, [ch.channel_id]);
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/watchtower does not watch/);
    expect(t.hub.forceClosed).toHaveLength(0);
  });

  it("refuses a channel this browser's node still knows", async () => {
    t = await setup();
    const { p, ch } = await lostChannel();
    const res = await recover(p, [ch.channel_id], { known: [ch.channel_id] });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/still has that channel/);
    expect(t.hub.forceClosed).toHaveLength(0);
  });

  it("refuses while a payment is in flight on the channel", async () => {
    t = await setup();
    const { p, ch } = await lostChannel();
    ch.pending_tlcs.push({ id: "0x1" });
    expect((await channels(p))[0]!.busy).toBe(true);
    const res = await recover(p, [ch.channel_id]);
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/in flight/);
    expect(t.hub.forceClosed).toHaveLength(0);
  });

  it("refuses while the player is playing in another tab or on another device", async () => {
    t = await setup();
    const { p, ch } = await lostChannel();
    const game = await seedGame(t);
    const now = new Date(t.clock.now());
    await t.db.insert(s.sessions).values({
      id: "se_live",
      playerId: p.playerId,
      gameId: game.gameId,
      deviceId: "dv_other",
      arm: "A",
      metered: true,
      streamTicketHash: "x",
      startedAt: now,
      startActiveMs: 0,
      activeMs: 0,
      lastHeartbeatAt: now,
    });
    const res = await recover(p, [ch.channel_id]);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("device_conflict");
    expect(t.hub.forceClosed).toHaveLength(0);
    // Once that session has gone quiet, recovery may go ahead.
    t.clock.advance(61_000);
    expect((await recover(p, [ch.channel_id])).statusCode).toBe(200);
  });

  it("only the wallet itself can ask, for its own channels, with a signature over exactly those channels", async () => {
    t = await setup();
    const { p, ch } = await lostChannel();
    const other = await lostChannel();

    // Another wallet's key: refused.
    expect((await recover(p, [ch.channel_id], { signer: other.p.signer })).statusCode).toBe(401);
    // A signature over different channels than the request names: refused.
    expect((await recover(p, [ch.channel_id], { signFor: [other.ch.channel_id] })).statusCode).toBe(401);
    // Another wallet's channel: the hub has no such channel with this wallet.
    const res = await recover(p, [other.ch.channel_id]);
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/no open channel/);
    // A random channel id.
    expect((await recover(p, ["0x" + randomBytes(32).toString("hex")])).statusCode).toBe(400);
    expect(t.hub.forceClosed).toHaveLength(0);

    // A replayed nonce is refused.
    const { nonce } = (await call(t, { method: "POST", url: "/api/auth/nonce" })).json() as { nonce: string };
    const signature = await p.signer.signMessage(recoverMessage(nonce, [ch.channel_id]));
    const payload = { nonce, channelIds: [ch.channel_id], knownChannelIds: [], signature };
    expect((await call(t, { method: "POST", url: "/api/me/channels/recover", token: p.token, payload })).statusCode).toBe(200);
    expect((await call(t, { method: "POST", url: "/api/me/channels/recover", token: p.token, payload })).statusCode).toBe(401);
    expect(t.hub.forceClosed).toEqual([ch.channel_id]);
  });

  it("is off only when CHANNEL_RECOVERY is off (an emergency switch): the channel is shown, closing refused", async () => {
    t = await setup({ env: { CHANNEL_RECOVERY: "off" } });
    const { p, ch } = await lostChannel();
    const [shown] = await channels(p);
    expect(shown).toMatchObject({ channelId: ch.channel_id, recovery: null }); // still shown, so the player knows
    const res = await recover(p, [ch.channel_id]);
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/not available/);
    expect(t.hub.forceClosed).toHaveLength(0);
  });

  it("forgets the request when the hub cannot close, so the player can try again", async () => {
    t = await setup();
    const { p, ch } = await lostChannel();
    t.hub.rpcErrors.set("shutdown_channel", "peer is busy");
    const res = await recover(p, [ch.channel_id]);
    expect(res.statusCode).toBe(500);
    expect(await t.db.select().from(s.channelRecoveries)).toHaveLength(0);
    t.hub.rpcErrors.delete("shutdown_channel");
    expect((await recover(p, [ch.channel_id])).statusCode).toBe(200);
    expect(t.hub.forceClosed).toEqual([ch.channel_id]);
  });
});
