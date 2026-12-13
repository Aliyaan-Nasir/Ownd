import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FiberWallet, Keystore, TESTNET_CHAIN_HASH, type ChainLike, type FiberLike } from "../src";

const HUB = { pubkey: "0334bfe255acc491286f09a2cc2032195b4a75d619c52901d2d539695fb36d6dc8", address: "/ip4/127.0.0.1/tcp/43010/ws/p2p/QmHub" };
class F implements FiberLike {
  peers: string[] = [];
  listPeers = 0;
  disconnects = 0;
  async start() {}
  async stop() {}
  async invokeCommand(method: string, args: unknown[] = []): Promise<unknown> {
    const p = args[0] as Record<string, unknown> | undefined;
    switch (method) {
      case "node_info": return { pubkey: "02" + "aa".repeat(32), chain_hash: TESTNET_CHAIN_HASH };
      case "list_peers": this.listPeers++; return { peers: this.peers.map((pubkey) => ({ pubkey })) };
      case "connect_peer": this.peers.push(String(p!.pubkey)); return null;
      case "disconnect_peer": this.disconnects++; this.peers = []; return null;
      case "list_channels": return { channels: [] };
      case "send_payment": return { payment_hash: "0x" + "ab".repeat(32), status: "Inflight", fee: "0x0" };
      default: throw new Error("unexpected " + method);
    }
  }
}
class C implements ChainLike {
  async address() { return "ckt1q"; }
  async lockScript() { return { code_hash: "0x", hash_type: "type", args: "0x" }; }
  async balance() { return 0n; }
  async signMessage() { return { signature: "0x", identity: "0x", signType: "x" }; }
  async mintSpore() { return { txHash: "0x", sporeId: "0x" }; }
  async withdrawAll() { return "0x"; }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let w: FiberWallet | null = null;
beforeEach(() => vi.stubGlobal("navigator", { onLine: true }));
afterEach(async () => { await w?.stop(); vi.unstubAllGlobals(); });

it("stall-triggered reconnects never start a second link loop", async () => {
  const fiber = new F();
  w = new FiberWallet({ profileId: "x", hub: HUB, config: () => "", createFiber: async () => fiber, createChain: () => new C(), requestFunding: async () => undefined, randomKey: () => new Uint8Array(32).fill(4), keystore: new Keystore(new IDBFactory()), locks: null, pollMs: 20, stallMs: 1 });
  await w.start();
  while (!w.status().linkUp) await sleep(5);
  fiber.listPeers = 0; await sleep(400); const base = fiber.listPeers;
  await w.pay({ invoice: "fibt1", paymentHash: "0x" + "ab".repeat(32), customRecords: {}, hopHints: [], maxFeeRate: "0x70" });
  for (let i = 0; i < 25; i++) {
    (w as unknown as { lastForcedReconnect: number }).lastForcedReconnect = 0; // stands in for 10 s passing
    const d = fiber.disconnects;
    while (fiber.disconnects === d) await sleep(5);
    while (!w.status().linkUp) await sleep(5);
  }
  (w as unknown as { inflight: Map<string, number> }).inflight.clear(); // the payment settled; no more stalls
  await sleep(1500);
  fiber.listPeers = 0; await sleep(400); const after = fiber.listPeers;
  expect(after).toBeLessThan(base * 2); // fails: one loop per forced reconnect keeps running
});
