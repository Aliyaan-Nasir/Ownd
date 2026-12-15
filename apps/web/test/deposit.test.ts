import { RULES, toDecimal } from "@ownd/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockApi } from "../lib/api/mock";
import type { NetworkInfo } from "../lib/api/types";
import { MemoryKeyValue } from "../lib/storage";
import { GAMES_BASE, MIN, rig, useClock, type Rig } from "./helpers";

beforeEach(() => useClock());
afterEach(() => vi.useRealTimers());

const CKB = 100_000_000n;
const r = RULES.mainnet;

/** A deployment under mainnet rules: the API says so, and the wallet waits for the player's own deposit. */
async function mainnetRig(o: { admitting?: boolean; passkeySupported?: boolean } = {}): Promise<Rig> {
  const kv = new MemoryKeyValue();
  const api = new MockApi(kv, { minuteMs: MIN, idleTimeoutMs: 30 * MIN }, { gamesBase: GAMES_BASE });
  const info: NetworkInfo = {
    network: "mainnet",
    rules: "mainnet",
    sponsor: false,
    deposit: true,
    passkeyBeforeDeposit: true,
    channelFunding: toDecimal(r.channelFunding),
    channelNeed: toDecimal(r.channelNeed),
    suggestedDeposit: toDecimal(r.suggestedDeposit),
    maxPrice: toDecimal(r.maxPrice),
    rate: { kind: "market", usdPerCkb: 0.00125, asOf: "2026-12-15" },
    admitting: o.admitting ?? true,
    notice: o.admitting === false ? "New wallets are paused while Ownd tops up its payment hub." : null,
    watchtower: true,
  };
  vi.spyOn(api, "network").mockImplementation(async () => info);
  const sponsor = vi.spyOn(api, "sponsor");
  const rr = await rig({ kv, api, wallet: { funding: "deposit", fundingNeed: r.channelNeed, channelCkb: 1000, network: "mainnet", passkeySupported: o.passkeySupported, requestFunding: undefined } });
  rr.game("ready");
  await rr.wait(2_000);
  expect(sponsor).not.toHaveBeenCalled();
  return rr;
}

describe("mainnet rules: the player's own deposit", () => {
  it("never shows the address before the keys are behind a passkey with the backup stored", async () => {
    const t = await mainnetRig();
    let d = t.c.getSnapshot().deposit!;
    expect(d.needed).toBe(true);
    expect(d.open).toBe(false); // free minutes run on; the banner offers it
    expect(d.ready).toBe(false);
    expect(d.address).toBeNull();
    expect(t.c.getSnapshot().statusLine).toMatch(/add CKB to keep playing after/);

    t.c.openDeposit();
    expect(t.c.getSnapshot().running).toBe(false); // free minutes don't run out behind the card
    const recorded = vi.spyOn(t.api, "recordPasskey");
    const protecting = t.c.protectWallet();
    await t.wait(1_000);
    await protecting;
    expect(recorded).toHaveBeenCalledTimes(1);
    d = t.c.getSnapshot().deposit!;
    expect(d.protectedAndBackedUp).toBe(true);
    expect(d.address).toMatch(/^ckb1/);
    expect(d.need).toBe(r.channelNeed);
  });

  it("a failed backup keeps the address hidden", async () => {
    const t = await mainnetRig();
    vi.spyOn(t.api, "recordPasskey").mockRejectedValue(new Error("network down"));
    const p = t.c.protectWallet();
    await t.wait(1_000);
    await p;
    const d = t.c.getSnapshot().deposit!;
    expect(d.address).toBeNull();
    expect(d.error).toMatch(/network down/);
  });

  it("when the deposit lands, the card closes, play resumes and the channel opens", async () => {
    const t = await mainnetRig();
    t.c.openDeposit();
    const p = t.c.protectWallet();
    await t.wait(1_000);
    await p;
    t.wallet.deposit(1500);
    await t.wait(2_000);
    const v = t.c.getSnapshot();
    expect(v.deposit!.needed).toBe(false);
    expect(v.wallet.phase).toBe("ready");
    expect(v.running).toBe(true);
    expect(v.wallet.channel?.capacity).toBe(1000n * CKB);
  });

  it("after the free minutes, play waits on the deposit card and nothing is charged", async () => {
    const t = await mainnetRig();
    await t.play(10 * MIN + 30_000);
    const v = t.c.getSnapshot();
    expect(v.deposit!.open).toBe(true);
    expect(v.deposit!.closable).toBe(false);
    expect(v.running).toBe(false);
    expect(t.wallet.payCalls).toHaveLength(0);
  });

  it("no address while the deployment is not admitting new wallets", async () => {
    const t = await mainnetRig({ admitting: false });
    const p = t.c.protectWallet();
    await t.wait(1_000);
    await p;
    const d = t.c.getSnapshot().deposit!;
    expect(d.protectedAndBackedUp).toBe(true);
    expect(d.admitting).toBe(false);
    expect(d.address).toBeNull();
    expect(d.notice).toMatch(/paused/);
  });

  it("a device without passkeys cannot take a deposit", async () => {
    const t = await mainnetRig({ passkeySupported: false });
    const d = t.c.getSnapshot().deposit!;
    expect(d.passkey).toBe("unsupported");
    const p = t.c.protectWallet();
    await t.wait(1_000);
    await p;
    expect(t.c.getSnapshot().deposit!.address).toBeNull();
  });
});

describe("withdraw", () => {
  it("sends the on-chain balance to an address of the same network only", async () => {
    const t = await mainnetRig();
    t.wallet.deposit(50);
    await expect(t.wallet.withdraw("ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqfwtel5v6fhp5qa5aerrgdv4vr5pwc83hsm3gds4")).rejects.toThrow(/other network/);
    const sent = t.wallet.withdraw("ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqfwtel5v6fhp5qa5aerrgdv4vr5pwc83hsm3gds4");
    await t.wait(1_000);
    await expect(sent).resolves.toMatch(/^0x/);
    expect(t.wallet.status().onchainBalance).toBe(0n);
  });
});
