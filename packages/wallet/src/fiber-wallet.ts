/**
 * The player's wallet: a fiber-js 0.10.1 node inside the play page plus a CKB key.
 *
 * Lifecycle: start() loads or creates keys and boots the node; ensureChannel() dials the hub, and if the
 * on-chain balance is short either asks the app's sponsor (testnet) or waits, without a deadline, for the
 * player's own deposit (mainnet rules), then opens one private one-way 500 CKB channel and waits for ChannelReady. A link loop polls list_peers every 2 s and re-dials the hub, because fnn
 * does not redial a dropped peer (spike 5). Payments go out with hop hints, a 112 per-thousand fee cap
 * and a one-day TLC expiry limit; the first payment of a session is preceded by a dry run, because
 * "Channel Ready is not Payment Ready".
 */
import {
  addressNetwork,
  CHAINS,
  CHANNEL_RESERVE,
  EMPTY_WALLET_STATUS,
  TLC_EXPIRY_LIMIT_MS,
  type CccSignature,
  type ChannelView,
  type LicenceMint,
  type NetworkId,
  type PaymentOutcome,
  type PaymentStatus,
  type PayRequest,
  type Wallet,
  type WalletStatus,
} from "@ownd/core";
import { deriveWrappingKey, Keystore, unwrapKeys, wrapKeys, type KeyRecord, type PlainKeys, unb64u } from "./keystore";
import { discoverCredential, passkeyPrf, prfSupport, registerPasskey } from "./passkey";

export const TESTNET_CHAIN_HASH = CHAINS.testnet.chainHash;
const CKB = 100_000_000n;
const hex = (n: bigint) => "0x" + n.toString(16);
const big = (v: unknown) => (typeof v === "string" && v.startsWith("0x") ? BigInt(v) : 0n);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bare = (k: string) => k.replace(/^0x/, "").toLowerCase();

/** The subset of fiber-js's Fiber class the wallet uses (injected for tests). */
export interface FiberLike {
  start(config: string, fiberKey: Uint8Array, ckbKey?: Uint8Array, chainSpec?: string, logLevel?: "trace" | "debug" | "info" | "error", prefix?: string): Promise<void>;
  stop(): Promise<void>;
  invokeCommand(name: string, args?: unknown[]): Promise<unknown>;
}

/** CKB layer-1 operations with the player's own key (implemented with CCC). */
export interface ChainLike {
  address(): Promise<string>;
  lockScript(): Promise<{ code_hash: string; hash_type: string; args: string }>;
  balance(): Promise<bigint>;
  signMessage(message: string): Promise<CccSignature>;
  mintSpore(contentJson: string): Promise<LicenceMint>;
  /** Sends every plain CKB cell of this key (no type script, so never a licence) to `address`, minus the fee. */
  withdrawAll(address: string): Promise<string>;
}

export interface FiberWalletOptions {
  profileId: string;
  /** The network this wallet lives on; the node must report the same chain. Default testnet. */
  network?: NetworkId;
  /**
   * How the wallet gets its on-chain CKB: "sponsor" asks the app (testnet) and gives up after a few minutes;
   * "deposit" waits, with no deadline, for the player to send CKB to the wallet's address. Default "sponsor".
   */
  funding?: "sponsor" | "deposit";
  hub: { pubkey: string; address: string };
  /** Builds the node config YAML for this Fiber instance. */
  config: (fiber: FiberLike, extras: { watchtowerUrl?: string }) => string;
  /**
   * The watchtower endpoint for this wallet, built from its own CKB key (the relay authenticates the wallet by a
   * signature it makes). Without it the node runs with no watchtower.
   */
  watchtowerUrl?: (chain: ChainLike) => Promise<string>;
  /** Creates a Fiber instance (dynamic import of fiber-js in the browser). */
  createFiber: () => Promise<FiberLike>;
  /** Creates the CKB layer from the player's CKB secret key. */
  createChain: (ckbKey: Uint8Array) => ChainLike;
  /**
   * The node's public key from its Fiber secret key (compressed secp256k1, as node_info reports it).
   * When given, the wallet's identity is known as soon as its keys load, so sign-in and the session start
   * while the node is still downloading and booting; node_info must then report the same key.
   */
  nodePubkey?: (fiberKey: Uint8Array) => string;
  /** Asks the backend sponsor to fund this address (sponsor funding only). */
  requestFunding?: (address: string) => Promise<void>;
  randomKey: () => Uint8Array;
  keystore?: Keystore;
  channelFunding?: bigint;
  /** Extra on-chain CKB needed beyond the channel funding before opening (fees and change). */
  fundingMargin?: bigint;
  locks?: LockManager | null;
  pollMs?: number;
  /** A payment still in flight after this long means the hub transport is presumed dead (default 3 s). */
  stallMs?: number;
  log?: (msg: string) => void;
}

/** fiber-js rejects with Error("ErrorObject { code: ..., message: \"...\" }"); pull the message out. */
export function fiberErrorMessage(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  const m = /message: "((?:[^"\\]|\\.)*)"/.exec(text);
  return (m ? m[1]! : text).replace(/\\"/g, '"');
}

interface RawChannel {
  channel_id: string;
  pubkey: string;
  is_one_way?: boolean;
  state: { state_name: string };
  local_balance: string;
  remote_balance: string;
  offered_tlc_balance: string;
}

interface RawPayment {
  payment_hash: string;
  status: PaymentStatus;
  fee?: string;
  failed_error?: string | null;
  payment_preimage?: string | null;
}

const isReady = (c: RawChannel) => /^channel_?ready$/i.test(c.state?.state_name ?? "");
const isClosing = (c: RawChannel) => /shutting|closed/i.test(c.state?.state_name ?? "");

export class FiberWallet implements Wallet {
  private s: WalletStatus = { ...EMPTY_WALLET_STATUS };
  private readonly listeners = new Set<(s: WalletStatus) => void>();
  private readonly keystore: Keystore;
  private fiber: FiberLike | null = null;
  private chain: ChainLike | null = null;
  private keys: PlainKeys | null = null;
  private record: KeyRecord | null = null;
  private releaseLock: (() => void) | null = null;
  private linkTimer: ReturnType<typeof setTimeout> | null = null;
  private linkStopped = false;
  private downSince: number | null = null;
  private ticking = false;
  /** Payments this wallet sent that are not final yet: hash -> send time. */
  private readonly inflight = new Map<string, number>();
  private lastForcedReconnect = 0;
  private offlineListener: (() => void) | null = null;
  private rewatching: Promise<void> | null = null;
  private tickLink: (() => void) | null = null;
  private onlineListener: (() => void) | null = null;
  private dryRunDone = false;
  private channelId: string | null = null;
  private ensuring: Promise<void> | null = null;
  private readonly log: (msg: string) => void;

  private readonly network: NetworkId;
  /** Set by stop(): a deposit wait (which has no deadline) ends with it. */
  private stopped = false;

  constructor(private readonly o: FiberWalletOptions) {
    this.keystore = o.keystore ?? new Keystore();
    this.log = o.log ?? (() => undefined);
    this.network = o.network ?? "testnet";
    this.s = { ...this.s, network: this.network };
  }

  status(): WalletStatus {
    return this.s;
  }

  /** The current status is delivered in a microtask, never synchronously, so callers may unsubscribe from inside the listener. */
  subscribe(listener: (s: WalletStatus) => void): () => void {
    this.listeners.add(listener);
    queueMicrotask(() => {
      if (this.listeners.has(listener)) listener(this.s);
    });
    return () => this.listeners.delete(listener);
  }

  private set(patch: Partial<WalletStatus>): void {
    this.s = { ...this.s, ...patch };
    for (const l of this.listeners) l(this.s);
  }

  private rpc<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (!this.fiber) return Promise.reject(new Error("wallet is not started"));
    return this.fiber.invokeCommand(method, params === undefined ? [] : [params]) as Promise<T>;
  }

  // ---------- lifecycle ----------

  /** Holds a Web Lock for the node's lifetime so two tabs never run one node profile. */
  private async acquireLock(): Promise<boolean> {
    const locks = this.o.locks === undefined ? (typeof navigator !== "undefined" ? navigator.locks : null) : this.o.locks;
    if (!locks) return true;
    return new Promise<boolean>((resolve) => {
      void locks.request(`ownd-wallet:${this.o.profileId}`, { ifAvailable: true }, async (lock) => {
        if (!lock) {
          resolve(false);
          return;
        }
        resolve(true);
        await new Promise<void>((release) => (this.releaseLock = release));
      });
    });
  }

  /** Reads the channel once the node runs; a failure here is reported but never fatal to the node. */
  private async settleAfterBoot(): Promise<void> {
    // The on-chain balance too, so a page that never opens a channel (the wallet page) can show and send it.
    void this.chain
      ?.balance()
      .then((b) => this.set({ onchainBalance: b }))
      .catch((e: unknown) => this.log(`balance after start: ${fiberErrorMessage(e)}`));
    try {
      await this.refreshChannel();
      this.set({ phase: this.s.channel && isReadyState(this.s.channel.state) ? "ready" : "connecting", error: null });
    } catch (e) {
      this.log(`channel lookup after start: ${fiberErrorMessage(e)}`);
      this.set({ phase: "connecting", error: null });
    }
  }

  async start(): Promise<void> {
    // A running node whose last step failed recovers by re-checking, instead of ignoring the retry.
    if (this.fiber && this.s.phase === "error") return this.settleAfterBoot();
    if (this.fiber || this.s.phase === "starting") return;
    this.stopped = false;
    // Locked keys wait for unlock(); this wallet already holds its Web Lock, so asking again would deadlock.
    if (this.s.phase === "locked") return;
    this.set({ phase: "starting", error: null });
    try {
      if (!this.releaseLock && !(await this.acquireLock())) {
        this.set({ phase: "other-tab" });
        return;
      }
      this.record = await this.keystore.loadOrCreate(this.o.profileId, this.o.randomKey);
      const support = await prfSupport().catch(() => "unknown" as const);
      this.set({ passkey: this.record.wrapped ? "registered" : support === "unsupported" ? "unsupported" : "none" });
      if (!this.record.plain) {
        this.set({ phase: "locked" });
        return;
      }
      await this.boot(this.record.plain);
    } catch (e) {
      this.fail(e);
      throw e;
    }
  }

  private async boot(keys: PlainKeys): Promise<void> {
    this.keys = keys;
    this.chain = this.o.createChain(keys.ckbKey);
    const expected = this.o.nodePubkey ? bare(this.o.nodePubkey(keys.fiberKey)) : null;
    if (expected) this.set({ nodePubkey: expected, ckbAddress: await this.chain.address() });
    const watchtowerUrl = this.o.watchtowerUrl ? await this.o.watchtowerUrl(this.chain) : undefined;
    const fiber = await this.o.createFiber();
    await fiber.start(this.o.config(fiber, watchtowerUrl ? { watchtowerUrl } : {}), keys.fiberKey, keys.ckbKey, undefined, "info", `ownd:${this.network}:${this.o.profileId}`);
    this.fiber = fiber;
    const info = await this.rpc<{ pubkey: string; chain_hash: string }>("node_info");
    if (info.chain_hash !== CHAINS[this.network].chainHash) throw new Error(`Ownd runs on Fiber ${this.network} here; this node is on another network`);
    if (expected && bare(info.pubkey) !== expected) throw new Error("The wallet's node reports a different public key from its own key");
    const ckbAddress = await this.chain.address();
    this.set({ nodePubkey: bare(info.pubkey), ckbAddress });
    this.startLinkLoop();
    await this.settleAfterBoot();
    this.log(`node ${bare(info.pubkey).slice(0, 12)} started`);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.linkStopped = true;
    if (this.linkTimer) clearTimeout(this.linkTimer);
    if (typeof window !== "undefined") {
      if (this.onlineListener) window.removeEventListener("online", this.onlineListener);
      if (this.offlineListener) window.removeEventListener("offline", this.offlineListener);
    }
    this.onlineListener = null;
    this.offlineListener = null;
    const fiber = this.fiber;
    this.fiber = null;
    if (fiber) await fiber.stop().catch((e) => this.log(`stop: ${fiberErrorMessage(e)}`));
    this.releaseLock?.();
    this.releaseLock = null;
    this.set({ linkUp: false, phase: this.s.phase === "closed" ? "closed" : "idle" });
  }

  private fail(e: unknown): void {
    this.set({ phase: "error", error: fiberErrorMessage(e) });
  }

  // ---------- link to the hub ----------

  private startLinkLoop(): void {
    this.linkStopped = false;
    const tick = async () => {
      if (this.linkStopped || !this.fiber) return;
      if (this.ticking) return; // one chain only: a forced reconnect re-enters through tickLink
      this.ticking = true;
      try {
        await tickBody();
      } finally {
        this.ticking = false;
      }
    };
    const tickBody = async () => {
      // The app learns the hub from its session after the wallet has started; wait for it quietly.
      if (!this.o.hub.address || !this.o.hub.pubkey) {
        this.linkTimer = setTimeout(tick, 500);
        return;
      }
      let up = false;
      try {
        await this.checkStall();
        const offline = typeof navigator !== "undefined" && navigator.onLine === false;
        if (!offline) {
          const hubUp = async () => (await this.rpc<{ peers: Array<{ pubkey: string }> }>("list_peers")).peers.some((p) => bare(p.pubkey) === bare(this.o.hub.pubkey));
          up = await hubUp();
          if (!up) {
            await this.rpc("connect_peer", { address: this.o.hub.address, pubkey: bare(this.o.hub.pubkey), save: true }).catch((e) => this.log(`dial: ${fiberErrorMessage(e)}`));
            up = await hubUp();
          }
        }
      } catch (e) {
        this.log(`link: ${fiberErrorMessage(e)}`);
      }
      if (up !== this.s.linkUp) this.set({ linkUp: up });
      if (up) this.downSince = null;
      else this.downSince ??= Date.now();
      // fiber-lib force-closes a channel when a TLC operation is not acknowledged within 30 s
      // (PEER_CHANNEL_RESPONSE_TIMEOUT) unless a reconnect handshake is under way, so re-dial every
      // second for the first minute of an outage; only then back off.
      const downFor = this.downSince === null ? 0 : Date.now() - this.downSince;
      const delay = up ? (this.o.pollMs ?? 2_000) : downFor < 60_000 ? 1_000 : 5_000;
      this.linkTimer = setTimeout(tick, delay);
    };
    this.tickLink = () => {
      if (this.linkTimer) clearTimeout(this.linkTimer);
      void tick();
    };
    if (typeof window !== "undefined" && !this.onlineListener) {
      this.onlineListener = () => this.tickLink?.();
      this.offlineListener = () => void this.forceReconnect("browser went offline");
      window.addEventListener("online", this.onlineListener);
      window.addEventListener("offline", this.offlineListener);
    }
    void tick();
  }

  /**
   * The browser node does not notice a dead WebSocket for about 50 s, while fiber-lib force-closes a
   * channel whose TLC is unacknowledged for 30 s (spike 5, browser). A minute payment normally settles
   * in about 300 ms, so one still in flight after `stallMs` means the transport is dead: drop the peer
   * so the link loop re-dials every second and the reconnect handshake resolves the TLC in time.
   */
  private async checkStall(): Promise<void> {
    const now = Date.now();
    const stallMs = this.o.stallMs ?? 3_000;
    const stalled = [...this.inflight.values()].some((t) => now - t > stallMs);
    if (stalled && now - this.lastForcedReconnect > 10_000) await this.forceReconnect("payment stalled");
  }

  private async forceReconnect(why: string): Promise<void> {
    if (!this.fiber) return;
    this.lastForcedReconnect = Date.now();
    this.log(`reconnecting to the hub: ${why}`);
    await this.rpc("disconnect_peer", { pubkey: bare(this.o.hub.pubkey) }).catch((e) => this.log(`disconnect: ${fiberErrorMessage(e)}`));
    this.downSince ??= Date.now();
    this.set({ linkUp: false });
    this.tickLink?.();
  }

  private async waitForLink(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!this.s.linkUp) {
      if (Date.now() > deadline) throw new Error("Could not reach the Ownd hub");
      await sleep(250);
    }
  }

  // ---------- channel ----------

  private async hubChannels(): Promise<RawChannel[]> {
    // Before the app knows the hub (it comes with the session) there is nothing to look up; an empty
    // pubkey would make fiber-js fail with "failed to convert vector into type".
    if (!this.o.hub.pubkey) return [];
    const r = await this.rpc<{ channels: RawChannel[] }>("list_channels", { pubkey: bare(this.o.hub.pubkey) });
    return r.channels.filter((c) => c.is_one_way !== false);
  }

  private async refreshChannel(): Promise<RawChannel | null> {
    const chans = await this.hubChannels();
    const live = chans.find((c) => c.channel_id === this.channelId && !isClosing(c)) ?? chans.find(isReady) ?? chans.find((c) => !isClosing(c)) ?? null;
    this.channelId = live?.channel_id ?? null;
    this.set({ channel: live ? toView(live) : null });
    return live;
  }

  ensureChannel(): Promise<void> {
    if (!this.ensuring) this.ensuring = this.doEnsureChannel().finally(() => (this.ensuring = null));
    return this.ensuring;
  }

  private async doEnsureChannel(): Promise<void> {
    if (!this.fiber || !this.chain) throw new Error("wallet is not started");
    try {
      this.set({ phase: "connecting" });
      await this.waitForLink(60_000);
      let ch = await this.refreshChannel();
      if (ch && isReady(ch)) return this.set({ phase: "ready" });
      if (!ch) {
        const funding = this.o.channelFunding ?? 500n * CKB;
        const need = funding + (this.o.fundingMargin ?? 2n * CKB);
        let balance = await this.chain.balance();
        this.set({ onchainBalance: balance });
        if (balance < need) {
          this.set({ phase: "funding", fundingNeed: need });
          const deposit = this.o.funding === "deposit";
          if (!deposit) {
            if (!this.o.requestFunding) throw new Error("This wallet has no way to get CKB");
            await this.o.requestFunding(this.s.ckbAddress!);
          }
          // A sponsor grant lands within a few blocks; a player's own deposit may take any time.
          const deadline = deposit ? Number.POSITIVE_INFINITY : Date.now() + 240_000;
          while (balance < need) {
            if (this.stopped) throw new Error("The wallet stopped while waiting for CKB");
            if (Date.now() > deadline) throw new Error("Wallet funding did not arrive in time");
            await sleep(this.o.pollMs ?? 3_000);
            balance = await this.chain.balance().catch((e: unknown) => {
              this.log(`balance: ${fiberErrorMessage(e)}`);
              return balance;
            });
            this.set({ onchainBalance: balance });
          }
          this.set({ fundingNeed: null });
        }
        this.set({ phase: "opening" });
        await this.rpc("open_channel", { pubkey: bare(this.o.hub.pubkey), funding_amount: hex(funding), public: false, one_way: true });
      }
      this.set({ phase: "opening" });
      const deadline = Date.now() + 360_000;
      let missing = 0;
      for (;;) {
        await sleep(this.o.pollMs ?? 3_000);
        ch = await this.refreshChannel();
        if (ch && isReady(ch)) break;
        if (!ch && ++missing > 3) throw new Error("The channel open was dropped; try again");
        if (Date.now() > deadline) throw new Error("Opening the wallet is taking longer than expected");
      }
      this.set({ phase: "ready", onchainBalance: await this.chain.balance().catch(() => this.s.onchainBalance) });
    } catch (e) {
      this.fail(e);
      throw e;
    }
  }

  // ---------- payments ----------

  async pay(req: PayRequest): Promise<PaymentOutcome> {
    const params = {
      invoice: req.invoice,
      hop_hints: req.hopHints,
      max_fee_rate: req.maxFeeRate,
      custom_records: req.customRecords,
      tlc_expiry_limit: hex(TLC_EXPIRY_LIMIT_MS),
    };
    try {
      if (!this.dryRunDone) {
        await this.rpc("send_payment", { ...params, dry_run: true });
        this.dryRunDone = true;
      }
      this.inflight.set(req.paymentHash, Date.now());
      const r = await this.rpc<RawPayment>("send_payment", params);
      if (r.status === "Success" || r.status === "Failed") this.inflight.delete(req.paymentHash);
      void this.refreshChannel().catch(() => undefined);
      return toOutcome(r, req.paymentHash);
    } catch (e) {
      // A thrown send means "not sent" only if the node does not know the payment; it may have been
      // admitted before the error (or already exist from an earlier attempt).
      let known: PaymentOutcome | null | undefined;
      try {
        known = await this.getPayment(req.paymentHash);
      } catch {
        known = undefined;
      }
      if (known) return known;
      if (known === undefined) throw e; // the node could not say: the caller treats it as unknown
      this.inflight.delete(req.paymentHash);
      return { paymentHash: req.paymentHash, status: "Failed", fee: null, preimage: null, error: fiberErrorMessage(e) };
    }
  }

  async getPayment(paymentHash: string): Promise<PaymentOutcome | null> {
    try {
      const r = await this.rpc<RawPayment>("get_payment", { payment_hash: paymentHash });
      if (r.status === "Success" || r.status === "Failed") {
        this.inflight.delete(paymentHash);
        void this.refreshChannel().catch(() => undefined);
      } else if (!this.inflight.has(paymentHash)) {
        // A payment from before a reload that is still in flight: watch it too.
        this.inflight.set(paymentHash, Date.now());
      }
      return toOutcome(r, paymentHash);
    } catch (e) {
      if (/session not found/i.test(fiberErrorMessage(e))) return null;
      throw e;
    }
  }

  // ---------- keys, signing, licence, cash out ----------

  async registerPasskey(): Promise<void> {
    if (!this.keys || !this.record) throw new Error("wallet is not started");
    if (this.record.wrapped) return;
    const reg = await registerPasskey();
    const wrappingKey = await deriveWrappingKey(reg.prfOutput, reg.prfSalt);
    const wrapped = await wrapKeys(this.keys, wrappingKey, { credentialId: reg.credentialId, prfSalt: reg.prfSalt });
    // Check the blob round-trips before deleting the plaintext copy.
    const check = await unwrapKeys(wrapped, wrappingKey);
    if (!equal(check.fiberKey, this.keys.fiberKey) || !equal(check.ckbKey, this.keys.ckbKey)) throw new Error("Passkey wrapping check failed");
    this.record = { ...this.record, plain: null, wrapped };
    await this.keystore.put(this.record);
    this.set({ passkey: "registered" });
  }

  /**
   * Passkey metadata to store on the server: the credential id, the PRF salt and the AES-GCM blob of the
   * keys. None of it is usable without the player's passkey; together they restore a cleared browser.
   */
  passkeyRecord(): { credentialId: string; prfSalt: string; encryptedBackup: string } | null {
    const w = this.record?.wrapped;
    return w ? { credentialId: w.credentialId, prfSalt: w.prfSalt, encryptedBackup: JSON.stringify(w) } : null;
  }

  /**
   * Restores a wallet on a browser with no local keys (cleared storage, new profile) from the server-held
   * blob: the first passkey prompt identifies the credential, the second evaluates PRF to unwrap the keys.
   */
  async restoreWithPasskey(fetchBackup: (credentialId: string) => Promise<{ encryptedBackup: string } | null>): Promise<void> {
    // Never overwrite a wallet this browser already holds: its keys may guard funds.
    const existing = await this.keystore.get(this.o.profileId);
    if (existing?.plain) throw new Error("This browser already has a wallet. Restore is for a browser with no wallet.");
    const credentialId = await discoverCredential();
    if (existing?.wrapped && existing.wrapped.credentialId !== credentialId) throw new Error("This browser holds a different wallet. Unlock it instead of restoring another one.");
    const backup = await fetchBackup(credentialId);
    if (!backup) throw new Error("No Ownd wallet backup was found for this passkey");
    const wrapped = JSON.parse(backup.encryptedBackup) as KeyRecord["wrapped"];
    if (!wrapped || wrapped.credentialId !== credentialId) throw new Error("The wallet backup does not belong to this passkey");
    const prf = await passkeyPrf(credentialId, wrapped.prfSalt);
    const keys = await unwrapKeys(wrapped, await deriveWrappingKey(prf, unb64u(wrapped.prfSalt)));
    this.record = { profileId: this.o.profileId, createdAt: Date.now(), plain: null, wrapped };
    await this.keystore.put(this.record);
    this.set({ passkey: "registered", phase: "starting", error: null });
    if (!this.releaseLock && !(await this.acquireLock())) {
      this.set({ phase: "other-tab" });
      return;
    }
    await this.boot(keys);
  }

  async unlock(): Promise<void> {
    const wrapped = this.record?.wrapped;
    if (!wrapped) throw new Error("No passkey-protected wallet on this device");
    try {
      const prf = await passkeyPrf(wrapped.credentialId, wrapped.prfSalt);
      const keys = await unwrapKeys(wrapped, await deriveWrappingKey(prf, unb64u(wrapped.prfSalt)));
      this.set({ phase: "starting", error: null });
      await this.boot(keys);
    } catch (e) {
      this.fail(e);
      throw e;
    }
  }

  async signMessage(message: string): Promise<CccSignature> {
    if (!this.chain) throw new Error("wallet is not started");
    return this.chain.signMessage(message);
  }

  async mintLicence(contentJson: string): Promise<LicenceMint> {
    if (!this.chain) throw new Error("wallet is not started");
    if (this.ensuring) throw new Error("Wait for the wallet to finish opening before minting");
    const mint = await this.chain.mintSpore(contentJson);
    this.set({ onchainBalance: await this.chain.balance().catch(() => this.s.onchainBalance) });
    return mint;
  }

  async cashOut(): Promise<string> {
    if (!this.chain) throw new Error("wallet is not started");
    const ch = await this.refreshChannel();
    if (!ch) throw new Error("There is no open wallet channel");
    this.set({ phase: "closing" });
    await this.rpc("shutdown_channel", { channel_id: ch.channel_id, close_script: await this.chain.lockScript(), fee_rate: hex(1000n) });
    return ch.channel_id;
  }

  reconnectWatchtower(): Promise<void> {
    if (!this.o.watchtowerUrl) return Promise.resolve();
    if (!this.rewatching) this.rewatching = this.doReconnectWatchtower().finally(() => (this.rewatching = null));
    return this.rewatching;
  }

  private async doReconnectWatchtower(): Promise<void> {
    if (!this.fiber || !this.keys || this.stopped) return;
    // Never restart under a payment in flight: its TLC must settle first (fnn force-closes an unacked TLC after 30 s).
    // Read the channel from the node each time: the status view is only refreshed now and then and may still show
    // a payment that has long settled.
    const inFlight = async () => ((await this.refreshChannel())?.offered_tlc_balance ?? "0x0") !== "0x0";
    for (let i = 0; i < 60 && (await inFlight()); i++) await sleep(500);
    if (await inFlight()) throw new Error("A payment is still settling; the watchtower link reconnects after it");
    this.log("watchtower link lost: restarting the node to reconnect it");
    this.linkStopped = true;
    if (this.linkTimer) clearTimeout(this.linkTimer);
    const fiber = this.fiber;
    this.fiber = null;
    this.set({ linkUp: false });
    await fiber.stop().catch((e: unknown) => this.log(`stop for watchtower reconnect: ${fiberErrorMessage(e)}`));
    await this.boot(this.keys);
  }

  async knownChannelIds(): Promise<string[]> {
    if (!this.fiber) throw new Error("wallet is not started");
    const r = await this.rpc<{ channels: RawChannel[] }>("list_channels", { include_closed: true });
    return r.channels.map((c) => c.channel_id.toLowerCase());
  }

  async refresh(): Promise<void> {
    if (!this.fiber || !this.chain) return;
    await this.refreshChannel().catch((e: unknown) => this.log(`refresh channel: ${fiberErrorMessage(e)}`));
    const b = await this.chain.balance().catch(() => null);
    if (b !== null) this.set({ onchainBalance: b });
  }

  async withdraw(address: string): Promise<string> {
    if (!this.chain) throw new Error("wallet is not started");
    const net = addressNetwork(address.trim());
    if (!net) throw new Error("That is not a CKB address");
    if (net !== this.network) throw new Error(`That is a ${net} address; this wallet is on ${this.network}`);
    if (address.trim() === this.s.ckbAddress) throw new Error("That is this wallet's own address");
    const txHash = await this.chain.withdrawAll(address.trim());
    this.set({ onchainBalance: await this.chain.balance().catch(() => this.s.onchainBalance) });
    return txHash;
  }
}

function isReadyState(state: string): boolean {
  return /^channel_?ready$/i.test(state);
}

function toView(c: RawChannel): ChannelView {
  const local = big(c.local_balance);
  const offered = big(c.offered_tlc_balance);
  return {
    channelId: c.channel_id,
    state: c.state.state_name,
    spendable: local > offered ? local - offered : 0n,
    localBalance: local,
    offeredTlcBalance: offered,
    capacity: local + big(c.remote_balance) + CHANNEL_RESERVE,
  };
}

function toOutcome(r: RawPayment, fallbackHash: string): PaymentOutcome {
  return {
    paymentHash: r.payment_hash ?? fallbackHash,
    status: r.status,
    fee: r.fee ? BigInt(r.fee) : null,
    preimage: r.payment_preimage ?? null,
    error: r.failed_error ?? null,
  };
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
