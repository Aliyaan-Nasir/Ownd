import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import { FiberWallet, Keystore, TESTNET_CHAIN_HASH, type ChainLike, type FiberLike } from "../src";

const HUB = { pubkey: "0334bfe255acc491286f09a2cc2032195b4a75d619c52901d2d539695fb36d6dc8", address: "/ip4/127.0.0.1/tcp/43010/ws/p2p/QmHub" };
/** Web Locks semantics: exclusive, not re-entrant; ifAvailable grants null when held. */
class Locks {
  held = new Set<string>();
  async request(name: string, opts: { ifAvailable?: boolean }, cb: (l: unknown) => unknown) {
    if (this.held.has(name)) { if (opts.ifAvailable) return cb(null); throw new Error("would wait"); }
    this.held.add(name);
    try { return await cb({ name }); } finally { this.held.delete(name); }
  }
}
class F implements FiberLike {
  started: Uint8Array | null = null;
  async start(_c: string, k: Uint8Array) { this.started = k; }
  async stop() {}
  async invokeCommand(method: string): Promise<unknown> {
    if (method === "node_info") return { pubkey: "02" + "aa".repeat(32), chain_hash: TESTNET_CHAIN_HASH };
    if (method === "list_peers") return { peers: [] };
    if (method === "list_channels") return { channels: [] };
    return null;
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
const mk = (keystore: Keystore, locks: Locks, fiber = new F(), fill = 5) =>
  ({ fiber, w: new FiberWallet({ profileId: "p", hub: HUB, config: () => "", createFiber: async () => fiber, createChain: () => new C(), requestFunding: async () => undefined, randomKey: () => new Uint8Array(32).fill(fill), keystore, locks: locks as unknown as LockManager, pollMs: 50 }) });
const stops: FiberWallet[] = [];
afterEach(async () => { for (const w of stops.splice(0)) await w.stop(); vi.unstubAllGlobals(); });

it("start() again on a passkey-locked wallet stays locked (never deadlocks on its own Web Lock)", async () => {
  vi.stubGlobal("navigator", { onLine: true });
  const keystore = new Keystore(new IDBFactory());
  await keystore.put({ profileId: "p", createdAt: 1, plain: null, wrapped: { credentialId: "AQID", prfSalt: "AAAA", iv: "AAAA", ciphertext: "AAAA" } });
  const locks = new Locks();
  const { w } = mk(keystore, locks); stops.push(w);
  await w.start();
  expect(w.status().phase).toBe("locked");
  await w.start(); // what renewSession, playAgain and takeOver do via boot()
  expect(w.status().phase).toBe("locked");
});

it("restoreWithPasskey refuses to overwrite a wallet this browser already holds", async () => {
  const prfOut = crypto.getRandomValues(new Uint8Array(32)).buffer;
  const rawId = new Uint8Array([9, 8, 7]).buffer;
  vi.stubGlobal("navigator", { onLine: true, credentials: {
    create: async () => ({ rawId, getClientExtensionResults: () => ({ prf: { enabled: true, results: { first: prfOut } } }) }),
    get: async () => ({ rawId, getClientExtensionResults: () => ({ prf: { results: { first: prfOut } } }) }),
  } });
  vi.stubGlobal("PublicKeyCredential", class {});
  vi.stubGlobal("location", { hostname: "localhost" });
  // Wallet B (another account) registered a passkey; its backup is on the server.
  const b = mk(new Keystore(new IDBFactory()), new Locks(), new F(), 9); stops.push(b.w);
  await b.w.start(); await b.w.registerPasskey(); const backup = b.w.passkeyRecord()!; await b.w.stop();
  // This browser has its own plaintext wallet A (funded, never wrapped) but no player token.
  const keystore = new Keystore(new IDBFactory());
  const a = mk(keystore, new Locks(), new F(), 5); stops.push(a.w);
  await a.w.start(); await a.w.stop();
  expect((await keystore.get("p"))?.plain?.fiberKey[0]).toBe(5);
  const r = mk(keystore, new Locks(), new F(), 1); stops.push(r.w);
  await expect(r.w.restoreWithPasskey(async () => ({ encryptedBackup: backup.encryptedBackup }))).rejects.toThrow(/already has a wallet/);
  const after = await keystore.get("p");
  expect(after?.plain?.fiberKey[0]).toBe(5);
});
