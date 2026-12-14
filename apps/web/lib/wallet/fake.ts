/**
 * FakeWallet: a scriptable stand-in for the fiber-js wallet, for UI work, mock mode and tests.
 * Phases advance on timers (starting -> funding -> connecting -> opening -> ready), payments settle
 * ~400 ms after they are sent, and knobs simulate failures, a low balance, link drops and another tab.
 * Like fnn, it refuses to pay a hash twice unless the earlier attempt Failed.
 * Like the real wallet, the node exists only between boot and stop(): before that (still starting,
 * or passkey-locked) getPayment throws "wallet is not started" and pay() fails without reaching a node.
 */
import {
  CHANNEL_RESERVE,
  EMPTY_WALLET_STATUS,
  forwardingFee,
  licenceDepositCkb,
  sha256Hex,
  type CccSignature,
  type LicenceMint,
  type PasskeyRecord,
  type PaymentOutcome,
  type PayRequest,
  type Wallet,
  type WalletPhase,
  type WalletStatus,
} from "@ownd/core";
import { parseMockInvoice, randomHash } from "../mock/data";
import { KEYS, MemoryKeyValue, randomId, readJson, writeJson, type KeyValue } from "../storage";

const CKB = 100_000_000n;

export interface FakeWalletOptions {
  kv?: KeyValue;
  persist?: boolean;
  /** Phase durations in ms. */
  timings?: Partial<Record<"starting" | "funding" | "connecting" | "opening", number>>;
  payDelayMs?: number;
  passkeySupported?: boolean;
  channelCkb?: number;
  /** Start with payments held Inflight (see holdPayments). */
  holdPayments?: boolean;
  /** Asks the backend sponsor for testnet CKB, like the real wallet (POST /api/sponsor). */
  requestFunding?: (address: string) => Promise<void>;
  /** "deposit": wait, with no deadline, until the player's CKB arrives (the deposit() knob), as under mainnet rules. */
  funding?: "sponsor" | "deposit";
  /** On-chain CKB needed before the channel opens (deposit funding). */
  fundingNeed?: bigint;
  network?: "testnet" | "mainnet";
  /** Passkey-protected keys start locked in a new page, as in the real wallet. */
  passkeyLocks?: boolean;
  /** unlock() fails, as when the player cancels the passkey prompt. */
  failUnlock?: boolean;
}

interface StoredPayment {
  status: PaymentOutcome["status"];
  fee: string | null;
  preimage: string | null;
  error: string | null;
  amount: string;
}

interface Persisted {
  fiberKey: string;
  pubkey: string;
  address: string;
  channelOpen: boolean;
  local: string;
  capacity: string;
  onchain: string;
  passkey: WalletStatus["passkey"];
  payments: Record<string, StoredPayment>;
}

export class FakeWallet implements Wallet {
  private st: WalletStatus = { ...EMPTY_WALLET_STATUS };
  private readonly listeners = new Set<(s: WalletStatus) => void>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly kv: KeyValue;
  private data: Persisted | null;
  private starting: Promise<void> | null = null;
  private channelJob: Promise<void> | null = null;
  private held = new Set<string>();
  private failQueue: string[] = [];
  private throwQueue = 0;
  private holdAll = false;
  private unlocked = false;
  /** The node is running (FiberWallet's `this.fiber`): set when boot finishes, cleared by stop(). */
  private nodeUp = false;
  private depositWaiter: (() => boolean) | null = null;
  /** Every pay() call, in order (tests assert there is never a second call for a hash). */
  readonly payCalls: PayRequest[] = [];

  constructor(private readonly o: FakeWalletOptions = {}) {
    this.kv = o.kv ?? new MemoryKeyValue();
    this.data = o.persist ? readJson<Persisted | null>(this.kv, KEYS.fakeWallet, null) : null;
    this.holdAll = o.holdPayments ?? false;
    this.st = { ...this.st, network: o.network ?? "testnet" };
  }

  // ---------- Wallet ----------

  status(): WalletStatus {
    return this.st;
  }

  subscribe(listener: (s: WalletStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(): Promise<void> {
    if (this.starting) return this.starting;
    this.starting = new Promise<void>((resolve) => {
      if (!this.data) {
        const fiberKey = randomId(32);
        const pubkey = "02" + sha256Hex(`pub:${fiberKey}`);
        this.data = {
          fiberKey,
          pubkey,
          address: `${this.o.network === "mainnet" ? "ckb" : "ckt"}1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq${sha256Hex(fiberKey).slice(0, 40)}`,
          channelOpen: false,
          local: "0",
          capacity: "0",
          onchain: "0",
          passkey: this.o.passkeySupported === false ? "unsupported" : "none",
          payments: {},
        };
        this.persist();
      }
      // Like the real wallet: keys wrapped by a passkey stay locked in a fresh page until unlock().
      if (this.data.passkey === "registered" && this.o.passkeyLocks && !this.unlocked) {
        this.set({ phase: "locked", passkey: "registered", error: null });
        resolve();
        return;
      }
      this.boot(resolve);
    });
    return this.starting;
  }

  private boot(done: () => void): void {
    const d = this.mustData();
    this.set({ phase: "starting", nodePubkey: d.pubkey, ckbAddress: d.address, onchainBalance: BigInt(d.onchain), passkey: d.passkey, channel: this.channelView(), error: null });
    this.after(this.timing("starting", 600), () => {
      this.nodeUp = true;
      // Like the real wallet after boot: ready on an open channel, else connecting (ensureChannel takes it from there).
      if (this.st.phase === "starting") this.set({ phase: this.mustData().channelOpen ? "ready" : "connecting" });
      this.resumeStoredPayments();
      done();
    });
  }

  ensureChannel(): Promise<void> {
    if (this.channelJob) return this.channelJob;
    this.channelJob = (async () => {
      await this.start();
      const d = this.mustData();
      if (!d.channelOpen && this.o.funding === "deposit") {
        const need = this.o.fundingNeed ?? 502n * CKB;
        if (BigInt(d.onchain) < need) {
          this.set({ phase: "funding", fundingNeed: need, onchainBalance: BigInt(d.onchain) });
          await new Promise<void>((resolve) => (this.depositWaiter = () => BigInt(this.mustData().onchain) >= need && (resolve(), true)));
          this.depositWaiter = null;
          this.set({ fundingNeed: null });
        }
      } else if (!d.channelOpen) {
        this.set({ phase: "funding" });
        if (this.o.requestFunding) await this.o.requestFunding(d.address);
        await this.wait(this.timing("funding", 900));
        d.onchain = (1000n * CKB).toString();
        this.persist();
        this.set({ onchainBalance: BigInt(d.onchain) });
      }
      this.set({ phase: "connecting" });
      await this.wait(this.timing("connecting", 600));
      this.set({ linkUp: true });
      if (!d.channelOpen) {
        this.set({ phase: "opening" });
        await this.wait(this.timing("opening", 1200));
        const cap = BigInt(this.o.channelCkb ?? 500) * CKB;
        d.channelOpen = true;
        d.capacity = cap.toString();
        d.local = cap.toString();
        d.onchain = (BigInt(d.onchain) - cap - 1_000_000n).toString();
        this.persist();
      }
      this.set({ phase: "ready", onchainBalance: BigInt(d.onchain), channel: this.channelView() });
    })();
    return this.channelJob;
  }

  async registerPasskey(): Promise<void> {
    const d = this.mustData();
    if (d.passkey === "unsupported") throw new Error("This browser can't protect the wallet with a passkey.");
    await this.wait(500);
    d.passkey = "registered";
    this.persist();
    this.set({ passkey: "registered" });
  }

  /** Credential id and PRF salt after registerPasskey(), for POST /api/me/passkey. */
  passkeyRecord(): PasskeyRecord | null {
    const d = this.data;
    if (!d || d.passkey !== "registered") return null;
    const credentialId = `fake-cred-${d.pubkey.slice(2, 18)}`;
    const prfSalt = sha256Hex(`salt:${d.pubkey}`).slice(0, 32);
    return { credentialId, prfSalt, encryptedBackup: JSON.stringify({ v: 1, credentialId, prfSalt, iv: "fake", ct: sha256Hex(d.fiberKey) }) };
  }

  /** Unwraps passkey-protected keys (a passkey prompt in the real wallet) and boots the node. */
  async unlock(): Promise<void> {
    if (this.st.phase !== "locked") return;
    await this.wait(300);
    if (this.o.failUnlock) throw new Error("The passkey request was cancelled");
    this.unlocked = true;
    await new Promise<void>((r) => this.boot(r));
  }

  /** Mock: always succeeds (the real wallet discovers the passkey and fetches the server backup). */
  async restoreWithPasskey(fetchBackup: (credentialId: string) => Promise<{ encryptedBackup: string } | null>): Promise<void> {
    await this.wait(400);
    const rec = this.passkeyRecord();
    await fetchBackup(rec?.credentialId ?? "fake-cred-restore").catch(() => null);
    this.unlocked = true;
    this.starting = null;
    await this.start();
    if (this.data && this.data.passkey !== "registered") {
      this.data.passkey = "registered";
      this.persist();
      this.set({ passkey: "registered" });
    }
  }

  async signMessage(message: string): Promise<CccSignature> {
    const d = this.mustData();
    const a = sha256Hex(`${d.fiberKey}:${message}`);
    return { signature: "0x" + a + sha256Hex(a) + "01", identity: "0x" + d.pubkey, signType: "CkbSecp256k1" };
  }

  async mintLicence(contentJson: string): Promise<LicenceMint> {
    const d = this.mustData();
    await this.wait(1200);
    const deposit = BigInt(licenceDepositCkb(contentJson)) * CKB;
    d.onchain = (BigInt(d.onchain) - deposit - 2_000_000n).toString();
    this.persist();
    this.set({ onchainBalance: BigInt(d.onchain) });
    return { txHash: randomHash(), sporeId: randomHash() };
  }

  async cashOut(): Promise<string> {
    const d = this.mustData();
    if (!d.channelOpen) throw new Error("There is no open channel to close.");
    this.set({ phase: "closing" });
    await this.wait(1500);
    d.onchain = (BigInt(d.onchain) + BigInt(d.local) - 1_000_000n).toString();
    d.channelOpen = false;
    d.local = "0";
    d.capacity = "0";
    this.channelJob = null;
    this.persist();
    this.set({ phase: "closed", channel: null, linkUp: false, onchainBalance: BigInt(d.onchain) });
    return randomHash();
  }

  /** How many times the page asked to reconnect the watchtower link (tests). */
  watchtowerReconnects = 0;

  async reconnectWatchtower(): Promise<void> {
    this.watchtowerReconnects += 1;
  }

  async knownChannelIds(): Promise<string[]> {
    const d = this.data;
    if (!d) throw new Error("wallet is not started");
    return d.channelOpen ? ["0x" + sha256Hex(`channel:${d.pubkey}`)] : [];
  }

  async refresh(): Promise<void> {
    if (this.data) this.set({ onchainBalance: BigInt(this.data.onchain), channel: this.channelView() });
  }

  async withdraw(address: string): Promise<string> {
    const d = this.mustData();
    if (!/^ck[bt]1[02-9ac-hj-np-z]{20,}$/.test(address.trim())) throw new Error("That is not a CKB address");
    if (!address.trim().startsWith(d.address.slice(0, 4))) throw new Error("That address is on the other network");
    if (BigInt(d.onchain) <= 0n) throw new Error("There is no CKB in this wallet to send");
    await this.wait(800);
    d.onchain = "0";
    this.persist();
    this.set({ onchainBalance: 0n });
    return randomHash();
  }

  async stop(): Promise<void> {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.nodeUp = false;
    this.starting = null;
    this.channelJob = null;
    this.set({ phase: "idle", linkUp: false });
  }

  async pay(req: PayRequest): Promise<PaymentOutcome> {
    this.payCalls.push(req); // before any refusal, so a second call for a hash is always visible to tests
    // FiberWallet.pay turns the rejected RPC into a Failed outcome; the node never saw the payment.
    if (!this.nodeUp) return { paymentHash: req.paymentHash, status: "Failed", fee: null, preimage: null, error: "wallet is not started" };
    const d = this.mustData();
    const prev = d.payments[req.paymentHash];
    if (prev && prev.status !== "Failed") throw new Error(`duplicate payment ${req.paymentHash}`);
    if (this.throwQueue > 0) {
      this.throwQueue -= 1;
      throw new Error("Worker did not answer");
    }
    await this.wait(20);
    const amount = parseMockInvoice(req.invoice) ?? 0n;
    const fee = forwardingFee(amount);
    const fail = (error: string): PaymentOutcome => {
      d.payments[req.paymentHash] = { status: "Failed", fee: null, preimage: null, error, amount: amount.toString() };
      this.persist();
      return this.outcome(req.paymentHash);
    };
    if (!this.st.linkUp) return fail("Peer is not connected");
    const forced = this.failQueue.shift();
    if (forced) return fail(forced);
    if (amount + fee > this.spendable()) return fail("Insufficient balance to pay the invoice");
    d.payments[req.paymentHash] = { status: "Inflight", fee: fee.toString(), preimage: null, error: null, amount: (amount + fee).toString() };
    d.local = (BigInt(d.local) - amount - fee).toString(); // offered TLC leaves the spendable balance at once
    this.persist();
    this.set({ channel: this.channelView() });
    this.scheduleSettle(req.paymentHash);
    return this.outcome(req.paymentHash);
  }

  async getPayment(paymentHash: string): Promise<PaymentOutcome | null> {
    if (!this.nodeUp) throw new Error("wallet is not started");
    return this.data?.payments[paymentHash] ? this.outcome(paymentHash) : null;
  }

  // ---------- knobs ----------

  /** The next `count` payments fail with this fnn error (default: a retryable route failure). */
  failNext(count = 1, error = "Failed to build route"): void {
    for (let i = 0; i < count; i++) this.failQueue.push(error);
  }

  /** The next pay() call throws before fnn admits it, as a worker timeout would. */
  throwOnNextPay(): void {
    this.throwQueue += 1;
  }

  /** Payments stay Inflight until released (a slow route, or a network cut mid-payment). */
  holdPayments(on: boolean): void {
    this.holdAll = on;
    if (!on) for (const h of [...this.held]) this.scheduleSettle(h);
  }

  /** Settles a held payment now, as Success or Failed. */
  settle(paymentHash: string, status: "Success" | "Failed" = "Success", error = "Failed to build route"): void {
    this.held.delete(paymentHash);
    const d = this.mustData();
    const p = d.payments[paymentHash];
    if (!p || p.status !== "Inflight") return;
    if (status === "Success") {
      p.status = "Success";
      p.preimage = randomHash();
    } else {
      p.status = "Failed";
      p.error = error;
      d.local = (BigInt(d.local) + BigInt(p.amount)).toString();
    }
    this.persist();
    this.set({ channel: this.channelView() });
  }

  /** The WSS link to the hub drops or returns. */
  /** Mock knob: CKB arrives at the wallet's address (a deposit, under mainnet rules). */
  deposit(ckbAmount: number): void {
    const d = this.mustData();
    d.onchain = (BigInt(d.onchain) + BigInt(ckbAmount) * CKB).toString();
    this.persist();
    this.set({ onchainBalance: BigInt(d.onchain) });
    this.depositWaiter?.();
  }

  setLink(up: boolean): void {
    this.set({ linkUp: up }); // held payments settle once the link is back
  }

  /** Sets the channel's local balance (simulates a wallet that is running low). */
  setLocalBalance(shannons: bigint): void {
    const d = this.mustData();
    d.local = shannons.toString();
    this.persist();
    this.set({ channel: this.channelView() });
  }

  /** Another tab took this wallet ("Node already in use"). */
  simulateOtherTab(): void {
    this.set({ phase: "other-tab", linkUp: false });
  }

  setPhase(phase: WalletPhase): void {
    this.set({ phase });
  }

  // ---------- internals ----------

  private timing(k: keyof NonNullable<FakeWalletOptions["timings"]>, fallback: number): number {
    return this.o.timings?.[k] ?? fallback;
  }

  private mustData(): Persisted {
    if (!this.data) throw new Error("The wallet has not started.");
    return this.data;
  }

  private spendable(): bigint {
    const d = this.data;
    if (!d || !d.channelOpen) return 0n;
    const s = BigInt(d.local) - CHANNEL_RESERVE;
    return s > 0n ? s : 0n;
  }

  private channelView(): WalletStatus["channel"] {
    const d = this.data;
    if (!d || !d.channelOpen) return null;
    const inflight = Object.values(d.payments)
      .filter((p) => p.status === "Inflight")
      .reduce((s, p) => s + BigInt(p.amount), 0n);
    return {
      channelId: "0x" + sha256Hex(`channel:${d.pubkey}`),
      state: "ChannelReady",
      spendable: this.spendable(),
      // As Fiber reports it: without the reserve (this fake keeps the reserve inside `local`).
      localBalance: BigInt(d.local) > CHANNEL_RESERVE ? BigInt(d.local) - CHANNEL_RESERVE : 0n,
      offeredTlcBalance: inflight,
      capacity: BigInt(d.capacity),
    };
  }

  private outcome(hash: string): PaymentOutcome {
    const p = this.mustData().payments[hash] as StoredPayment;
    return { paymentHash: hash, status: p.status, fee: p.fee === null ? null : BigInt(p.fee), preimage: p.preimage, error: p.error };
  }

  private scheduleSettle(hash: string): void {
    this.held.add(hash);
    if (this.holdAll) return;
    this.after(this.o.payDelayMs ?? 400, () => {
      if (this.holdAll || !this.st.linkUp || !this.held.has(hash)) return; // stays Inflight until the link returns
      this.settle(hash, "Success");
    });
  }

  private resumeStoredPayments(): void {
    const d = this.data;
    if (!d) return;
    for (const [hash, p] of Object.entries(d.payments)) if (p.status === "Inflight") this.held.add(hash);
    if (this.st.linkUp) for (const h of [...this.held]) this.scheduleSettle(h);
  }

  private persist(): void {
    if (this.o.persist && this.data) writeJson(this.kv, KEYS.fakeWallet, this.data);
  }

  private set(patch: Partial<WalletStatus>): void {
    this.st = { ...this.st, ...patch };
    if (patch.linkUp && this.held.size && !this.holdAll) for (const h of [...this.held]) this.scheduleSettle(h);
    for (const l of [...this.listeners]) l(this.st);
  }

  private after(ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
  }

  private wait(ms: number): Promise<void> {
    return new Promise((r) => this.after(ms, r));
  }
}
