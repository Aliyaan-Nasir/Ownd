import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fiberNodePubkey } from "../src/browser";
import { FiberWallet, Keystore, TESTNET_CHAIN_HASH, deriveWrappingKey, fiberErrorMessage, unwrapKeys, wrapKeys, type ChainLike, type FiberLike } from "../src";

const HUB = { pubkey: "0334bfe255acc491286f09a2cc2032195b4a75d619c52901d2d539695fb36d6dc8", address: "/ip4/127.0.0.1/tcp/43010/ws/p2p/QmHub" };
const CKB = 100_000_000n;

class FakeFiber implements FiberLike {
  calls: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
  started: { fiberKey: Uint8Array; ckbKey?: Uint8Array; prefix?: string } | null = null;
  peers: string[] = [];
  channels: Array<Record<string, unknown>> = [];
  chainHash = TESTNET_CHAIN_HASH;
  dialWorks = true;
  sendError: string | null = null;
  payments = new Map<string, Record<string, unknown>>();
  starts = 0;
  async start(_c: string, fiberKey: Uint8Array, ckbKey?: Uint8Array, _s?: string, _l?: string, prefix?: string) {
    this.starts += 1;
    this.started = { fiberKey, ckbKey, prefix };
  }
  async stop() {}
  async invokeCommand(method: string, args: unknown[] = []): Promise<unknown> {
    const params = args[0] as Record<string, unknown> | undefined;
    this.calls.push({ method, params });
    switch (method) {
      case "node_info":
        return { pubkey: "02" + "aa".repeat(32), chain_hash: this.chainHash };
      case "list_peers":
        return { peers: this.peers.map((pubkey) => ({ pubkey })) };
      case "connect_peer":
        if (this.dialWorks) this.peers.push(String(params!.pubkey));
        return null;
      case "list_channels":
        return { channels: this.channels };
      case "open_channel":
        this.channels.push({ channel_id: "0xc1", pubkey: params!.pubkey, is_one_way: true, state: { state_name: "NegotiatingFunding" }, local_balance: "0x0", remote_balance: "0x0", offered_tlc_balance: "0x0" });
        setTimeout(() => {
          const c = this.channels[0];
          if (c) Object.assign(c, { state: { state_name: "ChannelReady" }, local_balance: "0x" + (400n * CKB).toString(16) });
        }, 5);
        return { temporary_channel_id: "0xtmp" };
      case "send_payment": {
        if (this.sendError) throw new Error(`ErrorObject { code: -32000, message: "${this.sendError}", data: None }`);
        if (params!.dry_run) return { payment_hash: "0xdry", status: "Created", fee: "0x1" };
        const hash = "0x" + "ab".repeat(32);
        const p = { payment_hash: hash, status: "Inflight", fee: "0x0" };
        this.payments.set(hash, p);
        return p;
      }
      case "get_payment": {
        const p = this.payments.get(String(params!.payment_hash));
        if (!p) throw new Error('ErrorObject { code: -32602, message: "InvalidParameter: Payment session not found: Hash256(0x00)", data: None }');
        return p;
      }
      case "shutdown_channel":
        return null;
      default:
        throw new Error(`unexpected ${method}`);
    }
  }
}

class FakeChain implements ChainLike {
  bal = 0n;
  async address() {
    return "ckt1qfake";
  }
  async lockScript() {
    return { code_hash: "0x9b", hash_type: "type", args: "0x01" };
  }
  async balance() {
    return this.bal;
  }
  async signMessage(m: string) {
    return { signature: "0x" + m.length.toString(16), identity: "0x02", signType: "CkbSecp256k1" };
  }
  async mintSpore() {
    return { txHash: "0x" + "11".repeat(32), sporeId: "0x" + "22".repeat(32) };
  }
  withdrawn: string[] = [];
  async withdrawAll(address: string) {
    this.withdrawn.push(address);
    this.bal = 0n;
    return "0x" + "33".repeat(32);
  }
}

function makeWallet(opts: { fiber?: FakeFiber; chain?: FakeChain; keystore?: Keystore; locks?: LockManager | null; requestFunding?: (a: string) => Promise<void>; network?: "testnet" | "mainnet"; funding?: "sponsor" | "deposit"; watchtower?: boolean } = {}) {
  const fiber = opts.fiber ?? new FakeFiber();
  const chain = opts.chain ?? new FakeChain();
  let n = 0;
  const wallet = new FiberWallet({
    profileId: "p1",
    ...(opts.network ? { network: opts.network } : {}),
    ...(opts.funding ? { funding: opts.funding } : {}),
    ...(opts.watchtower ? { watchtowerUrl: async () => "wss://api.test/api/watchtower/0x02/0x00" } : {}),
    hub: HUB,
    config: () => "yaml",
    createFiber: async () => fiber,
    createChain: () => chain,
    requestFunding: opts.requestFunding ?? (async () => void (chain.bal = 1100n * CKB)),
    randomKey: () => new Uint8Array(32).fill(++n),
    keystore: opts.keystore ?? new Keystore(new IDBFactory()),
    locks: opts.locks === undefined ? null : opts.locks,
    pollMs: 5,
  });
  return { wallet, fiber, chain };
}

const until = async (cond: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("condition not met");
    await new Promise((r) => setTimeout(r, 5));
  }
};

let stopList: FiberWallet[] = [];
afterEach(async () => {
  for (const w of stopList) await w.stop();
  stopList = [];
  vi.unstubAllGlobals();
});
beforeEach(() => {
  vi.stubGlobal("navigator", { onLine: true });
});

describe("reconnecting the watchtower link", () => {
  it("restarts the node once the channel shows nothing in flight, read fresh from the node, not from a stale view", async () => {
    const { wallet, fiber } = makeWallet({ watchtower: true });
    stopList.push(wallet);
    fiber.channels.push({ channel_id: "0xc9", pubkey: HUB.pubkey, is_one_way: true, state: { state_name: "ChannelReady" }, local_balance: "0x" + (300n * CKB).toString(16), remote_balance: "0x0", offered_tlc_balance: "0x5" });
    await wallet.start();
    expect(wallet.status().channel?.offeredTlcBalance).toBe(5n); // the view as it was during a payment
    fiber.channels[0]!.offered_tlc_balance = "0x0"; // the payment settled; nothing refreshed the view
    await wallet.reconnectWatchtower();
    expect(fiber.starts).toBe(2);
    expect(wallet.status().nodePubkey).toBe("02" + "aa".repeat(32));
  });

  it("is a no-op for a wallet without a watchtower", async () => {
    const { wallet, fiber } = makeWallet();
    stopList.push(wallet);
    await wallet.start();
    await wallet.reconnectWatchtower();
    expect(fiber.starts).toBe(1);
  });
});

describe("start", () => {
  it("creates keys once and reuses them", async () => {
    const keystore = new Keystore(new IDBFactory());
    const a = makeWallet({ keystore });
    stopList.push(a.wallet);
    await a.wallet.start();
    expect(a.fiber.started?.prefix).toBe("ownd:testnet:p1");
    const first = a.fiber.started!.fiberKey;
    await a.wallet.stop();
    const b = makeWallet({ keystore });
    stopList.push(b.wallet);
    await b.wallet.start();
    expect(b.fiber.started!.fiberKey).toEqual(first);
    expect(b.wallet.status().nodePubkey).toBe("02" + "aa".repeat(32));
  });

  it("refuses a node on the wrong network", async () => {
    const fiber = new FakeFiber();
    fiber.chainHash = "0x" + "00".repeat(32);
    const { wallet } = makeWallet({ fiber });
    stopList.push(wallet);
    await expect(wallet.start()).rejects.toThrow(/testnet/);
    expect(wallet.status().phase).toBe("error");
  });

  it("reports another tab when the Web Lock is held", async () => {
    const locks = { request: async (_n: string, _o: unknown, cb: (l: unknown) => unknown) => cb(null) } as unknown as LockManager;
    const { wallet } = makeWallet({ locks });
    await wallet.start();
    expect(wallet.status().phase).toBe("other-tab");
  });
});

describe("link and channel", () => {
  it("dials the hub, gets sponsor funding, opens a private one-way channel and becomes ready", async () => {
    const funding = vi.fn(async (_address: string) => undefined);
    const chain = new FakeChain();
    const { wallet, fiber } = makeWallet({ chain, requestFunding: async (a) => { funding(a); chain.bal = 1100n * CKB; } });
    stopList.push(wallet);
    await wallet.start();
    await until(() => wallet.status().linkUp);
    expect(fiber.calls.find((c) => c.method === "connect_peer")?.params).toMatchObject({ address: HUB.address, save: true });
    await wallet.ensureChannel();
    expect(funding).toHaveBeenCalledWith("ckt1qfake");
    const open = fiber.calls.find((c) => c.method === "open_channel")!.params!;
    expect(open).toMatchObject({ public: false, one_way: true, funding_amount: "0x" + (500n * CKB).toString(16) });
    expect(wallet.status().phase).toBe("ready");
    expect(wallet.status().channel?.spendable).toBe(400n * CKB);
  });

  it("does not open a second channel when one is ready", async () => {
    const fiber = new FakeFiber();
    fiber.channels.push({ channel_id: "0xc9", pubkey: HUB.pubkey, is_one_way: true, state: { state_name: "ChannelReady" }, local_balance: "0x1", remote_balance: "0x0", offered_tlc_balance: "0x0" });
    const { wallet } = makeWallet({ fiber });
    stopList.push(wallet);
    await wallet.start();
    expect(wallet.status().phase).toBe("ready");
    await until(() => wallet.status().linkUp);
    await wallet.ensureChannel();
    expect(fiber.calls.some((c) => c.method === "open_channel")).toBe(false);
  });

  it("marks the link down and keeps re-dialling when the hub drops", async () => {
    const { wallet, fiber } = makeWallet();
    stopList.push(wallet);
    await wallet.start();
    await until(() => wallet.status().linkUp);
    fiber.dialWorks = false;
    fiber.peers = [];
    await until(() => !wallet.status().linkUp, 3000);
    const dials = fiber.calls.filter((c) => c.method === "connect_peer").length;
    fiber.dialWorks = true;
    await until(() => wallet.status().linkUp, 10_000);
    expect(fiber.calls.filter((c) => c.method === "connect_peer").length).toBeGreaterThan(dials);
  });
});

describe("payments", () => {
  const req = {
    invoice: "fibt1...",
    paymentHash: "0x" + "ab".repeat(32),
    customRecords: { "0x1": "0x7b7d" },
    hopHints: [{ pubkey: HUB.pubkey, channel_outpoint: "0x" + "00".repeat(36), fee_rate: "0x1b207", tlc_expiry_delta: "0xdbba00" }],
    maxFeeRate: "0x70",
  };

  it("dry-runs the first payment only and sends the fee cap and expiry limit", async () => {
    const { wallet, fiber } = makeWallet();
    stopList.push(wallet);
    await wallet.start();
    const out = await wallet.pay(req);
    expect(out.status).toBe("Inflight");
    await wallet.pay({ ...req, paymentHash: "0x" + "cd".repeat(32) }).catch(() => undefined);
    const sends = fiber.calls.filter((c) => c.method === "send_payment");
    expect(sends.filter((s) => s.params!.dry_run).length).toBe(1);
    expect(sends[1]!.params).toMatchObject({ max_fee_rate: "0x70", tlc_expiry_limit: "0x5265c00", hop_hints: req.hopHints, custom_records: req.customRecords });
  });

  it("turns a rejected send into a Failed outcome with the fnn message", async () => {
    const fiber = new FakeFiber();
    fiber.sendError = "Failed to build route, Insufficient balance: max outbound liquidity 100000000 is insufficient";
    const { wallet } = makeWallet({ fiber });
    stopList.push(wallet);
    await wallet.start();
    const out = await wallet.pay(req);
    expect(out.status).toBe("Failed");
    expect(out.error).toMatch(/^Failed to build route, Insufficient balance/);
  });

  it("returns null for a payment the node does not know", async () => {
    const { wallet } = makeWallet();
    stopList.push(wallet);
    await wallet.start();
    await expect(wallet.getPayment("0x" + "99".repeat(32))).resolves.toBeNull();
  });

  it("extracts fiber-js error messages", () => {
    expect(fiberErrorMessage(new Error('ErrorObject { code: -1, message: "boom \\"x\\"", data: None }'))).toBe('boom "x"');
    expect(fiberErrorMessage("plain")).toBe("plain");
  });
});

describe("passkey wrapping", () => {
  it("wraps and unwraps keys with an HKDF-derived AES-GCM key", async () => {
    const prf = crypto.getRandomValues(new Uint8Array(32));
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const key = await deriveWrappingKey(prf, salt);
    const keys = { fiberKey: new Uint8Array(32).fill(7), ckbKey: new Uint8Array(32).fill(9) };
    const wrapped = await wrapKeys(keys, key, { credentialId: "cred", prfSalt: salt });
    expect(await unwrapKeys(wrapped, key)).toEqual(keys);
    const other = await deriveWrappingKey(crypto.getRandomValues(new Uint8Array(32)), salt);
    await expect(unwrapKeys(wrapped, other)).rejects.toThrow();
  });

  it("registers mid-session without restarting, then a reload unlocks the same keys", async () => {
    const prfOut = crypto.getRandomValues(new Uint8Array(32)).buffer;
    const credentials = {
      create: vi.fn(async () => ({ rawId: new Uint8Array([1, 2, 3]).buffer, getClientExtensionResults: () => ({ prf: { enabled: true, results: { first: prfOut } } }) })),
      get: vi.fn(async () => ({ getClientExtensionResults: () => ({ prf: { results: { first: prfOut } } }) })),
    };
    vi.stubGlobal("navigator", { onLine: true, credentials });
    vi.stubGlobal("PublicKeyCredential", class {});
    vi.stubGlobal("location", { hostname: "localhost" });
    const keystore = new Keystore(new IDBFactory());
    const a = makeWallet({ keystore });
    stopList.push(a.wallet);
    await a.wallet.start();
    const keysAtStart = a.fiber.started!;
    const startsBefore = a.fiber.calls.filter((c) => c.method === "node_info").length;
    await a.wallet.registerPasskey();
    expect(a.fiber.calls.filter((c) => c.method === "node_info").length).toBe(startsBefore); // no restart
    expect(a.wallet.status().passkey).toBe("registered");
    const rec = await keystore.get("p1");
    expect(rec?.plain).toBeNull();
    expect(rec?.wrapped?.credentialId).toBe("AQID");
    await a.wallet.stop();

    const b = makeWallet({ keystore });
    stopList.push(b.wallet);
    await b.wallet.start();
    expect(b.wallet.status().phase).toBe("locked");
    expect(b.fiber.started).toBeNull();
    await b.wallet.unlock();
    expect(b.fiber.started!.fiberKey).toEqual(keysAtStart.fiberKey);
    expect(b.fiber.started!.ckbKey).toEqual(keysAtStart.ckbKey);
  });
});

describe("stall watchdog", () => {
  it("drops and re-dials the hub when a payment stays in flight, as the browser node misses dead sockets", async () => {
    const fiber = new FakeFiber();
    const disconnects: unknown[] = [];
    const orig = fiber.invokeCommand.bind(fiber);
    fiber.invokeCommand = async (method: string, args: unknown[] = []) => {
      if (method === "disconnect_peer") {
        disconnects.push(args[0]);
        fiber.peers = [];
        return null;
      }
      return orig(method, args);
    };
    const chain = new FakeChain();
    const wallet = new FiberWallet({
      profileId: "stall",
      hub: HUB,
      config: () => "yaml",
      createFiber: async () => fiber,
      createChain: () => chain,
      requestFunding: async () => undefined,
      randomKey: () => new Uint8Array(32).fill(3),
      keystore: new Keystore(new IDBFactory()),
      locks: null,
      pollMs: 5,
      stallMs: 30,
    });
    stopList.push(wallet);
    await wallet.start();
    await until(() => wallet.status().linkUp);
    const out = await wallet.pay({ invoice: "fibt1", paymentHash: "0x" + "ab".repeat(32), customRecords: {}, hopHints: [], maxFeeRate: "0x70" });
    expect(out.status).toBe("Inflight");
    await until(() => disconnects.length > 0, 3000);
    expect(disconnects[0]).toEqual({ pubkey: HUB.pubkey });
    await until(() => wallet.status().linkUp, 5000); // re-dialled
  });
});

describe("restore from the server-held backup", () => {
  it("rebuilds a cleared browser's wallet from the passkey and the encrypted blob", async () => {
    const prfOut = crypto.getRandomValues(new Uint8Array(32)).buffer;
    const rawId = new Uint8Array([9, 8, 7]).buffer;
    const credentials = {
      create: vi.fn(async () => ({ rawId, getClientExtensionResults: () => ({ prf: { enabled: true, results: { first: prfOut } } }) })),
      get: vi.fn(async () => ({ rawId, getClientExtensionResults: () => ({ prf: { results: { first: prfOut } } }) })),
    };
    vi.stubGlobal("navigator", { onLine: true, credentials });
    vi.stubGlobal("PublicKeyCredential", class {});
    vi.stubGlobal("location", { hostname: "localhost" });
    const a = makeWallet({ keystore: new Keystore(new IDBFactory()) });
    stopList.push(a.wallet);
    await a.wallet.start();
    const original = a.fiber.started!;
    await a.wallet.registerPasskey();
    const server = a.wallet.passkeyRecord()!;
    expect(server.encryptedBackup).not.toContain(Array.from(original.fiberKey, (b) => b.toString(16).padStart(2, "0")).join(""));
    await a.wallet.stop();

    const fresh = makeWallet({ keystore: new Keystore(new IDBFactory()) }); // cleared browser: empty keystore
    stopList.push(fresh.wallet);
    await fresh.wallet.restoreWithPasskey(async (id) => (id === server.credentialId ? { encryptedBackup: server.encryptedBackup } : null));
    expect(fresh.fiber.started!.fiberKey).toEqual(original.fiberKey);
    expect(fresh.fiber.started!.ckbKey).toEqual(original.ckbKey);
    expect(fresh.wallet.status().passkey).toBe("registered");
  });
});

describe("hub learned after start", () => {
  it("does not dial until the app sets the hub, then dials it", async () => {
    const hub = { pubkey: "", address: "" };
    const fiber = new FakeFiber();
    const wallet = new FiberWallet({
      profileId: "late-hub",
      hub,
      config: () => "yaml",
      createFiber: async () => fiber,
      createChain: () => new FakeChain(),
      requestFunding: async () => undefined,
      randomKey: () => new Uint8Array(32).fill(5),
      keystore: new Keystore(new IDBFactory()),
      locks: null,
      pollMs: 5,
    });
    stopList.push(wallet);
    await wallet.start();
    expect(wallet.status().phase).not.toBe("error");
    await new Promise((r) => setTimeout(r, 1200));
    expect(fiber.calls.some((c) => c.method === "connect_peer")).toBe(false);
    expect(fiber.calls.some((c) => c.method === "list_channels")).toBe(false);
    hub.pubkey = HUB.pubkey;
    hub.address = HUB.address;
    await until(() => wallet.status().linkUp, 3000);
    expect(fiber.calls.find((c) => c.method === "connect_peer")?.params).toMatchObject({ address: HUB.address });
  });
});

describe("subscribe", () => {
  it("delivers the current status asynchronously so a listener can unsubscribe itself", async () => {
    const { wallet } = makeWallet();
    let calls = 0;
    await new Promise<void>((resolve) => {
      const unsub = wallet.subscribe(() => {
        calls++;
        unsub();
        resolve();
      });
    });
    expect(calls).toBe(1);
  });
});

describe("a thrown send is checked against the node", () => {
  it("returns the node's own record when send_payment threw but the payment exists", async () => {
    const fiber = new FakeFiber();
    const hash = "0x" + "ab".repeat(32);
    fiber.payments.set(hash, { payment_hash: hash, status: "Inflight", fee: "0x0" });
    fiber.sendError = "Payment session already exists";
    const { wallet } = makeWallet({ fiber });
    stopList.push(wallet);
    await wallet.start();
    const out = await wallet.pay({ invoice: "fibt1", paymentHash: hash, customRecords: {}, hopHints: [], maxFeeRate: "0x70" });
    expect(out.status).toBe("Inflight");
  });
});

describe("identity before the node boots", () => {
  it("derives a Fiber node's public key from its key exactly as fiber-js reports it", () => {
    // Recorded from a real fiber-js 0.10.1 node started in Chromium with a throwaway key.
    const key = Uint8Array.from("a6944b0c248df0ef0a774034fb44d8f9dff3aeb3442b87e49d3a633d6773b265".match(/../g)!, (h) => parseInt(h, 16));
    expect(fiberNodePubkey(key)).toBe("0x02e311defebdd9a2a638d38a5dc7076872e9412e7cb1797a98354a4f27cff22162");
  });

  it("publishes the identity while the node is still booting, then checks node_info against it", async () => {
    const fiber = new FakeFiber();
    let release!: () => void;
    const booting = new Promise<void>((r) => (release = r));
    const wallet = new FiberWallet({
      profileId: "p1",
      hub: HUB,
      config: () => "yaml",
      createFiber: async () => {
        await booting; // the 16 MB fiber-js download and node start
        return fiber;
      },
      createChain: () => new FakeChain(),
      nodePubkey: () => "02" + "aa".repeat(32),
      requestFunding: async () => {},
      randomKey: () => new Uint8Array(32).fill(7),
      keystore: new Keystore(new IDBFactory()),
      locks: null,
      pollMs: 5,
    });
    stopList.push(wallet);
    const started = wallet.start();
    await until(() => wallet.status().nodePubkey !== null);
    expect(wallet.status()).toMatchObject({ nodePubkey: "02" + "aa".repeat(32), ckbAddress: "ckt1qfake", phase: "starting" });
    expect(fiber.started).toBeNull();
    release();
    await started;
    expect(fiber.started).not.toBeNull();
  });

  it("fails loudly if the node reports another public key", async () => {
    const wallet = new FiberWallet({
      profileId: "p1",
      hub: HUB,
      config: () => "yaml",
      createFiber: async () => new FakeFiber(),
      createChain: () => new FakeChain(),
      nodePubkey: () => "03" + "bb".repeat(32),
      requestFunding: async () => {},
      randomKey: () => new Uint8Array(32).fill(7),
      keystore: new Keystore(new IDBFactory()),
      locks: null,
      pollMs: 5,
    });
    stopList.push(wallet);
    await expect(wallet.start()).rejects.toThrow(/different public key/);
    expect(wallet.status().phase).toBe("error");
  });
});

describe("networks and deposit funding", () => {
  it("waits for the player's own deposit with no deadline and never calls a sponsor", async () => {
    const chain = new FakeChain();
    const sponsor = vi.fn(async () => undefined);
    const { wallet, fiber } = makeWallet({ chain, funding: "deposit", requestFunding: sponsor });
    stopList.push(wallet);
    fiber.peers = [HUB.pubkey];
    await wallet.start();
    const ready = wallet.ensureChannel();
    await until(() => wallet.status().phase === "funding");
    expect(wallet.status().fundingNeed).toBe(502n * CKB);
    // Long after the sponsor's 4-minute deadline would have passed in wall-clock polls, it still waits.
    await new Promise((r) => setTimeout(r, 60));
    expect(wallet.status().phase).toBe("funding");
    chain.bal = 600n * CKB; // the deposit lands
    await ready;
    expect(wallet.status().phase).toBe("ready");
    expect(wallet.status().fundingNeed).toBeNull();
    expect(sponsor).not.toHaveBeenCalled();
    expect(fiber.calls.some((c) => c.method === "open_channel")).toBe(true);
  });

  it("stopping the wallet ends a deposit wait", async () => {
    const { wallet, fiber } = makeWallet({ funding: "deposit" });
    fiber.peers = [HUB.pubkey];
    await wallet.start();
    const ready = wallet.ensureChannel();
    await until(() => wallet.status().phase === "funding");
    await wallet.stop();
    await expect(ready).rejects.toThrow(/stopped while waiting/);
    expect(fiber.calls.some((c) => c.method === "open_channel")).toBe(false);
  });

  it("a mainnet wallet refuses a node on another chain and uses its network in the node's storage prefix", async () => {
    const fiber = new FakeFiber();
    const { wallet } = makeWallet({ fiber, network: "mainnet" });
    await expect(wallet.start()).rejects.toThrow(/mainnet/);
    expect(fiber.started?.prefix).toBe("ownd:mainnet:p1");
    expect(wallet.status().network).toBe("mainnet");
  });

  it("a mainnet wallet starts on a mainnet node", async () => {
    const fiber = new FakeFiber();
    fiber.chainHash = "0x92b197aa1fba0f63633922c61c92375c9c074a93e85963554f5499fe1450d0e5";
    const { wallet } = makeWallet({ fiber, network: "mainnet" });
    stopList.push(wallet);
    await wallet.start();
    expect(wallet.status().phase).not.toBe("error");
  });

  it("withdraw sends to an address of the same network only", async () => {
    const chain = new FakeChain();
    chain.bal = 50n * CKB;
    const { wallet } = makeWallet({ chain });
    stopList.push(wallet);
    await wallet.start();
    await expect(wallet.withdraw("ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqfwtel5v6fhp5qa5aerrgdv4vr5pwc83hsm3gds4")).rejects.toThrow(/mainnet address/);
    await expect(wallet.withdraw("not an address")).rejects.toThrow(/not a CKB address/);
    const to = "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq2wlaeqpcn0h7trhz7l4pwv9r03xwnhpfq5hd8gh";
    await expect(wallet.withdraw(` ${to} `)).resolves.toBe("0x" + "33".repeat(32));
    expect(chain.withdrawn).toEqual([to]);
    expect(wallet.status().onchainBalance).toBe(0n);
  });
});

describe("watchtower", () => {
  it("builds the relay URL from the wallet's own signature before the node starts, and passes it to the config", async () => {
    const fiber = new FakeFiber();
    const chain = new FakeChain();
    const configs: Array<{ watchtowerUrl?: string }> = [];
    const wallet = new FiberWallet({
      profileId: "wt",
      hub: HUB,
      config: (_f, extras) => {
        configs.push(extras);
        return "yaml";
      },
      createFiber: async () => fiber,
      createChain: () => chain,
      watchtowerUrl: async (c) => `https://ownd.example/api/watchtower/${(await c.signMessage("Ownd watchtower v1")).signature}`,
      randomKey: () => new Uint8Array(32).fill(9),
      keystore: new Keystore(new IDBFactory()),
      locks: null,
      pollMs: 5,
    });
    stopList.push(wallet);
    await wallet.start();
    expect(configs).toEqual([{ watchtowerUrl: "https://ownd.example/api/watchtower/0x12" }]);
  });
});

describe("on-chain balance", () => {
  it("is read once the node runs, even when no channel is opened (the wallet page)", async () => {
    const chain = new FakeChain();
    chain.bal = 64n * CKB;
    const { wallet } = makeWallet({ chain });
    stopList.push(wallet);
    await wallet.start();
    await until(() => wallet.status().onchainBalance === 64n * CKB);
  });
});
