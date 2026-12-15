import { CHANNEL_RESERVE, type ChannelView } from "@ownd/core";
import { describe, expect, it } from "vitest";
import { lockedBalance } from "../components/wallet/locked";

const CKB = 100_000_000n;
const channel = (local: bigint, offered = 0n): ChannelView => ({ channelId: "0x01", state: "ChannelReady", spendable: local - offered, localBalance: local, offeredTlcBalance: offered, capacity: local + CHANNEL_RESERVE });

describe("the wallet's locked balance", () => {
  it("is the reserve of an open channel", () => {
    expect(lockedBalance(channel(394n * CKB), true, 0n)).toEqual({ total: CHANNEL_RESERVE, parts: ["100 CKB reserve"] });
  });
  it("adds a payment in flight", () => {
    const r = lockedBalance(channel(394n * CKB, 3n * CKB), true, 0n);
    expect(r.total).toBe(CHANNEL_RESERVE + 3n * CKB);
    expect(r.parts).toEqual(["100 CKB reserve", "3 CKB in flight"]);
  });
  it("holds all of a channel that is still opening", () => {
    const r = lockedBalance(channel(400n * CKB), false, 0n);
    expect(r.total).toBe(500n * CKB);
    expect(r.parts).toEqual(["500 CKB in a channel that is opening"]);
  });
  it("counts an earlier channel once, its reserve included", () => {
    const r = lockedBalance(channel(400n * CKB), true, 49_142_857_143n);
    expect(r.total).toBe(CHANNEL_RESERVE + 49_142_857_143n);
    expect(r.parts).toEqual(["100 CKB reserve", "491.43 CKB in your earlier channel"]);
  });
  it("is nothing without a channel", () => expect(lockedBalance(null, false, 0n)).toEqual({ total: 0n, parts: [] }));
});
