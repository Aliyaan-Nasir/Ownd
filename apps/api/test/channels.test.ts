import { afterEach, describe, expect, it } from "vitest";
import { ckb } from "@ownd/core";
import { acceptPlayerChannels, HUB_RESERVE } from "../src/services/channels";
import { newPlayer, setup, type T } from "./helpers";

let t: T;
afterEach(async () => t.close());

const MANUAL = { HUB_MANUAL_ACCEPT: "true", RULES: "mainnet" };
const request = (pubkey: string, amount = ckb(900)) => {
  const id = "0x" + Math.random().toString(16).slice(2).padEnd(64, "0").slice(0, 64);
  t.hub.pendingInbound.push({ channel_id: id, pubkey, amount });
  return id;
};

describe("the API decides whose channel the hub accepts", () => {
  it("accepts a registered wallet's channel of the pilot size, with only the hub's reserve", async () => {
    t = await setup({ env: MANUAL });
    t.chain.balances.set("0x" + t.hub.pubkey.slice(2, 42), ckb(5000));
    const p = await newPlayer(t);
    const id = request(p.nodePubkey);
    expect(await acceptPlayerChannels(t.ctx)).toBe(1);
    expect(t.hub.accepted).toEqual([{ temporaryChannelId: id, funding: HUB_RESERVE, channelId: expect.any(String) }]);
    expect(await acceptPlayerChannels(t.ctx)).toBe(0);
    // fnn then lists the opening channel under its final id, as if still pending: it is not accepted again.
    t.hub.pendingInbound.push({ channel_id: t.hub.accepted[0]!.channelId, pubkey: p.nodePubkey, amount: ckb(900) });
    expect(await acceptPlayerChannels(t.ctx)).toBe(0);
    expect(t.hub.accepted).toHaveLength(1);
  });

  it("leaves strangers, wrong sizes and requests while not admitting unfunded", async () => {
    t = await setup({ env: MANUAL });
    t.chain.balances.set("0x" + t.hub.pubkey.slice(2, 42), ckb(5000));
    request("03" + "ab".repeat(32)); // nobody registered this node
    const p = await newPlayer(t);
    request(p.nodePubkey, ckb(5000)); // bigger than the pilot's channel
    request(p.nodePubkey, ckb(400)); // smaller
    expect(await acceptPlayerChannels(t.ctx)).toBe(0);
    expect(t.hub.accepted).toHaveLength(0);

    t = (await t.close(), await setup({ env: MANUAL }));
    t.chain.balances.set("0x" + t.hub.pubkey.slice(2, 42), ckb(350)); // under the hub's floor: not admitting
    request((await newPlayer(t)).nodePubkey);
    expect(await acceptPlayerChannels(t.ctx)).toBe(0);
    expect(t.hub.accepted).toHaveLength(0);
  });

  it("does nothing while the hub auto-accepts (HUB_MANUAL_ACCEPT off)", async () => {
    t = await setup();
    request((await newPlayer(t)).nodePubkey, ckb(400));
    expect(await acceptPlayerChannels(t.ctx)).toBe(0);
  });
});
