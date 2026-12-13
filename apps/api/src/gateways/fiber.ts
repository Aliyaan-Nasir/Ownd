/**
 * FiberGateway: everything the backend asks of fnn nodes.
 * - Developer nodes (or the hub in fallback mode) issue, report and cancel per-minute invoices.
 * - The hub reports its pubkey and the hop hint for its private channel to a developer.
 * - In fallback mode the hub keysends the developer share later (payouts job).
 * The real implementation wraps @ownd/fiber, which queues per node and retries reads on 429.
 */
import { ccc } from "@ckb-ccc/core";
import { FiberClient, FiberNode, FiberRpcError, FiberTransportError, big, hex, isReady, channelStateName, type Channel } from "@ownd/fiber";
import { MIN_HOP_TLC_EXPIRY_DELTA_MS, type HopHint } from "@ownd/core";

const maxBig = (a: bigint, b: bigint) => (a > b ? a : b);

export type InvoiceStatus = "Open" | "Cancelled" | "Expired" | "Received" | "Paid";
export type PaymentStatus = "Created" | "Inflight" | "Success" | "Failed";

export type NodeTarget = { kind: "hub" } | { kind: "dev"; url: string; token: string | null };

/** The node could not be reached (offline, timeout, HTTP 429 or 5xx after retries). */
export class NodeUnavailableError extends Error {
  constructor(
    readonly node: string,
    readonly status: number | null,
    message: string,
  ) {
    super(message);
    this.name = "NodeUnavailableError";
  }
}

/** The node answered with a JSON-RPC error. */
export class NodeRpcError extends Error {
  constructor(
    readonly node: string,
    message: string,
  ) {
    super(message);
    this.name = "NodeRpcError";
  }
}

export interface NewInvoice {
  amount: bigint;
  description: string;
  expirySeconds: number;
  /** 0x + 32 random bytes; the payment hash is its CKB hash (blake2b-256, "ckb-default-hash"). */
  preimage: string;
}

export interface InvoiceView {
  status: InvoiceStatus;
  invoiceAddress: string;
}

export interface HubHint {
  hint: HopHint;
  feePpm: bigint;
  channelId: string;
  localBalance: bigint;
}

export interface HubChannelView {
  channelId: string;
  peerPubkey: string;
  state: string;
  ready: boolean;
  localBalance: bigint;
  remoteBalance: bigint;
  feePpm: bigint;
  pendingTlcs: number;
}

export interface FiberGateway {
  newInvoice(target: NodeTarget, p: NewInvoice): Promise<{ invoiceAddress: string; paymentHash: string }>;
  /** null when the node does not know the invoice. */
  getInvoice(target: NodeTarget, paymentHash: string): Promise<InvoiceView | null>;
  cancelInvoice(target: NodeTarget, paymentHash: string): Promise<InvoiceStatus>;
  /** Reachability; the pubkey is null when the token may not call node_info. */
  health(target: NodeTarget): Promise<{ ok: boolean; pubkey: string | null; error: string | null }>;
  hubInfo(): Promise<{ pubkey: string }>;
  /** The hub's chain and its own on-chain lock (read fresh each call). */
  hubNode(): Promise<{ pubkey: string; chainHash: string; lock: { codeHash: string; hashType: string; args: string } | null; autoAcceptFunding: bigint }>;
  /** Channel requests peers sent the hub that wait for a manual accept (the hub's auto-accept is off). */
  hubPendingInbound(): Promise<Array<{ temporaryChannelId: string; peerPubkey: string; amount: bigint }>>;
  /** Accepts a pending request, putting `funding` (the hub's reserve) into the channel. */
  hubAccept(temporaryChannelId: string, funding: bigint): Promise<string>;
  /** Force-closes one of the hub's channels: publishes the latest commitment (both sides wait out the delay). */
  hubForceClose(channelId: string): Promise<void>;
  /** The hub's ready private channel to `devPubkey` as a last-hop hint, or null. */
  hopHintFor(devPubkey: string): Promise<HubHint | null>;
  hubChannels(): Promise<HubChannelView[]>;
  /** The hub's closed channels that were force-closed (by either side), with the commitment transaction. */
  hubForceClosed(): Promise<Array<{ channelId: string; peerPubkey: string; commitmentTxHash: string }>>;
  /** Fallback payout: the hub keysends `amount` to the developer. Never retried automatically. */
  keysend(p: { targetPubkey: string; amount: bigint }): Promise<{ paymentHash: string; status: PaymentStatus; error: string | null }>;
  hubPayment(paymentHash: string): Promise<{ status: PaymentStatus; error: string | null } | null>;
}

/** fnn prints pubkeys without 0x; contracts use lowercase without 0x. */
export function normPubkey(p: string): string {
  return p.replace(/^0x/i, "").toLowerCase();
}

export function paymentHashOf(preimage: string): string {
  return ccc.hashCkb(preimage);
}

const NOT_FOUND = /not found|no such|unknown invoice|does not exist/i;
const DUPLICATE = /duplicat|already exist/i;

export interface RpcFiberGatewayOptions {
  hubUrl: string;
  /** Invoice currency of the deployment's network: "Fibt" (testnet, default) or "Fibb" (mainnet). */
  invoiceCurrency?: "Fibt" | "Fibb";
  hubToken?: string | null;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  /** Retries of state-changing calls rejected with HTTP 429 (the node did not process them). */
  writeRetries429?: number;
  hintTtlMs?: number;
}

export class RpcFiberGateway implements FiberGateway {
  private readonly nodes = new Map<string, FiberNode>();
  private readonly hub: FiberNode;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private hubPubkey: string | null = null;
  private readonly hints = new Map<string, { at: number; value: HubHint | null }>();

  constructor(private readonly opts: RpcFiberGatewayOptions) {
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
    this.hub = this.makeNode(opts.hubUrl, opts.hubToken ?? null);
  }

  private makeNode(url: string, token: string | null): FiberNode {
    return new FiberNode(
      new FiberClient({ url, token, fetch: this.opts.fetch, sleep: this.opts.sleep, timeoutMs: this.opts.timeoutMs ?? 15_000 }),
    );
  }

  private node(target: NodeTarget): { node: FiberNode; name: string } {
    if (target.kind === "hub") return { node: this.hub, name: "hub" };
    const key = `${target.url}\n${target.token ?? ""}`;
    let n = this.nodes.get(key);
    if (!n) {
      n = this.makeNode(target.url, target.token);
      this.nodes.set(key, n);
    }
    return { node: n, name: target.url };
  }

  private translate(name: string, err: unknown): Error {
    if (err instanceof FiberTransportError) return new NodeUnavailableError(name, err.status, err.message);
    if (err instanceof FiberRpcError) return new NodeRpcError(name, err.message);
    return err as Error;
  }

  /** State-changing call: retried only when the node refused it with HTTP 429 before processing. */
  private async write<T>(target: NodeTarget, call: (node: FiberNode) => Promise<T>): Promise<T> {
    const { node, name } = this.node(target);
    const retries = this.opts.writeRetries429 ?? 5;
    for (let attempt = 0; ; attempt++) {
      try {
        return await call(node);
      } catch (err) {
        if (err instanceof FiberTransportError && err.status === 429 && attempt < retries) {
          const base = Math.min(4_000, 200 * 2 ** attempt);
          await this.sleep(base / 2 + Math.random() * base);
          continue;
        }
        throw this.translate(name, err);
      }
    }
  }

  private async read<T>(target: NodeTarget, method: string, params?: Record<string, unknown>): Promise<T> {
    const { node, name } = this.node(target);
    try {
      return await node.rpc.call<T>(method, params);
    } catch (err) {
      throw this.translate(name, err);
    }
  }

  async newInvoice(target: NodeTarget, p: NewInvoice): Promise<{ invoiceAddress: string; paymentHash: string }> {
    const expected = paymentHashOf(p.preimage);
    let invoiceAddress: string;
    let paymentHash: string;
    try {
      const r = await this.write(target, (node) =>
        node.newInvoice({
          amount: p.amount,
          currency: this.opts.invoiceCurrency ?? "Fibt",
          description: p.description,
          expirySeconds: p.expirySeconds,
          paymentPreimage: p.preimage,
          hashAlgorithm: "ckb_hash",
          // Without this fnn 0.10.1 refuses payments that carry hop hints for the private last hop.
          allowTrampolineRouting: true,
        }),
      );
      invoiceAddress = r.invoice_address;
      paymentHash = r.invoice.data.payment_hash;
    } catch (err) {
      // A retry after a lost response finds our own invoice already there.
      if (err instanceof NodeRpcError && DUPLICATE.test(err.message)) {
        const existing = await this.getInvoice(target, expected);
        if (!existing) throw err;
        return { invoiceAddress: existing.invoiceAddress, paymentHash: expected };
      }
      throw err;
    }
    if (paymentHash.toLowerCase() !== expected) throw new NodeRpcError(this.node(target).name, `payment hash mismatch: node used ${paymentHash}`);
    return { invoiceAddress, paymentHash: expected };
  }

  async getInvoice(target: NodeTarget, paymentHash: string): Promise<InvoiceView | null> {
    try {
      const r = await this.read<{ invoice_address: string; status: InvoiceStatus }>(target, "get_invoice", { payment_hash: paymentHash });
      return { status: r.status, invoiceAddress: r.invoice_address };
    } catch (err) {
      if (err instanceof NodeRpcError && NOT_FOUND.test(err.message)) return null;
      throw err;
    }
  }

  async cancelInvoice(target: NodeTarget, paymentHash: string): Promise<InvoiceStatus> {
    const r = await this.write(target, (node) => node.cancelInvoice(paymentHash));
    return r.status;
  }

  async health(target: NodeTarget): Promise<{ ok: boolean; pubkey: string | null; error: string | null }> {
    try {
      const info = await this.read<{ pubkey: string }>(target, "node_info");
      return { ok: true, pubkey: normPubkey(info.pubkey), error: null };
    } catch (err) {
      // An RPC error (for example an invoice-only token refused node_info) still proves the node is up.
      if (err instanceof NodeRpcError) return { ok: true, pubkey: null, error: err.message };
      return { ok: false, pubkey: null, error: (err as Error).message };
    }
  }

  async hubInfo(): Promise<{ pubkey: string }> {
    if (!this.hubPubkey) {
      const info = await this.read<{ pubkey: string }>({ kind: "hub" }, "node_info");
      this.hubPubkey = normPubkey(info.pubkey);
    }
    return { pubkey: this.hubPubkey };
  }

  async hubNode(): Promise<{ pubkey: string; chainHash: string; lock: { codeHash: string; hashType: string; args: string } | null; autoAcceptFunding: bigint }> {
    const info = await this.read<{
      pubkey: string;
      chain_hash: string;
      default_funding_lock_script?: { code_hash: string; hash_type: string; args: string };
      auto_accept_channel_ckb_funding_amount?: string;
    }>({ kind: "hub" }, "node_info");
    const l = info.default_funding_lock_script;
    return {
      pubkey: normPubkey(info.pubkey),
      chainHash: info.chain_hash,
      lock: l ? { codeHash: l.code_hash, hashType: l.hash_type, args: l.args } : null,
      autoAcceptFunding: big(info.auto_accept_channel_ckb_funding_amount ?? "0x0"),
    };
  }

  async hubPendingInbound(): Promise<Array<{ temporaryChannelId: string; peerPubkey: string; amount: bigint }>> {
    const r = await this.read<{ channels: Array<Channel & { is_acceptor?: boolean }> }>({ kind: "hub" }, "list_channels", { only_pending: true });
    // A request still waiting for us: we are the acceptor, nothing is funded and fnn holds no channel state for it yet.
    return r.channels
      .filter((c) => c.is_acceptor === true && !c.channel_outpoint && big(c.local_balance) === 0n && /negotiatingfunding/i.test(channelStateName(c).replace(/_/g, "")))
      .map((c) => ({ temporaryChannelId: c.channel_id, peerPubkey: normPubkey(c.pubkey), amount: big(c.remote_balance) }));
  }

  async hubForceClose(channelId: string): Promise<void> {
    await this.write({ kind: "hub" }, (node) => node.rpc.call("shutdown_channel", { channel_id: channelId, force: true }));
  }
  async hubAccept(temporaryChannelId: string, funding: bigint): Promise<string> {
    const r = await this.write({ kind: "hub" }, (node) => node.rpc.call<{ channel_id: string }>("accept_channel", { temporary_channel_id: temporaryChannelId, funding_amount: hex(funding) }));
    return r.channel_id;
  }

  async hopHintFor(devPubkey: string): Promise<HubHint | null> {
    const key = normPubkey(devPubkey);
    const cached = this.hints.get(key);
    const ttl = this.opts.hintTtlMs ?? 15_000;
    if (cached && this.now() - cached.at < ttl) return cached.value;
    const { pubkey } = await this.hubInfo();
    const channels = await this.read<{ channels: Channel[] }>({ kind: "hub" }, "list_channels", { pubkey: key });
    const ready = channels.channels
      .filter((c) => isReady(c) && c.channel_outpoint && c.enabled !== false)
      .sort((a, b) => (big(b.local_balance) > big(a.local_balance) ? 1 : -1))[0];
    let value: HubHint | null = null;
    if (ready && ready.channel_outpoint) {
      const feePpm = big(ready.tlc_fee_proportional_millionths);
      value = {
        hint: {
          pubkey,
          channel_outpoint: ready.channel_outpoint.toLowerCase(),
          fee_rate: hex(feePpm),
          // At least the hub's 4-hour delta on the player's inbound channel, or the hub refuses the TLC.
          tlc_expiry_delta: hex(maxBig(big(ready.tlc_expiry_delta ?? "0x0"), MIN_HOP_TLC_EXPIRY_DELTA_MS)),
        },
        feePpm,
        channelId: ready.channel_id,
        localBalance: big(ready.local_balance),
      };
    }
    this.hints.set(key, { at: this.now(), value });
    return value;
  }

  async hubForceClosed(): Promise<Array<{ channelId: string; peerPubkey: string; commitmentTxHash: string }>> {
    const r = await this.read<{ channels: Array<Channel & { shutdown_transaction_hash?: string | null }> }>({ kind: "hub" }, "list_channels", { include_closed: true });
    return r.channels
      .filter((c) => channelStateName(c) === "Closed" && /UNCOOPERATIVE/.test(String(c.state.state_flags ?? "")) && !!c.shutdown_transaction_hash)
      .map((c) => ({ channelId: c.channel_id, peerPubkey: normPubkey(c.pubkey), commitmentTxHash: c.shutdown_transaction_hash! }));
  }

  async hubChannels(): Promise<HubChannelView[]> {
    const r = await this.read<{ channels: Channel[] }>({ kind: "hub" }, "list_channels", {});
    return r.channels.map((c) => ({
      channelId: c.channel_id,
      peerPubkey: normPubkey(c.pubkey),
      state: channelStateName(c),
      ready: isReady(c),
      localBalance: big(c.local_balance),
      remoteBalance: big(c.remote_balance),
      feePpm: big(c.tlc_fee_proportional_millionths),
      pendingTlcs: c.pending_tlcs?.length ?? 0,
    }));
  }

  async keysend(p: { targetPubkey: string; amount: bigint }): Promise<{ paymentHash: string; status: PaymentStatus; error: string | null }> {
    const r = await this.write({ kind: "hub" }, (node) => node.sendPayment({ targetPubkey: normPubkey(p.targetPubkey), amount: p.amount, keysend: true }));
    return { paymentHash: r.payment_hash, status: r.status, error: r.failed_error };
  }

  async hubPayment(paymentHash: string): Promise<{ status: PaymentStatus; error: string | null } | null> {
    try {
      const r = await this.read<{ status: PaymentStatus; failed_error: string | null }>({ kind: "hub" }, "get_payment", { payment_hash: paymentHash });
      return { status: r.status, error: r.failed_error };
    } catch (err) {
      if (err instanceof NodeRpcError && NOT_FOUND.test(err.message)) return null;
      throw err;
    }
  }

  /** Drops cached hints (after a payment failure or a channel change). */
  forgetHints(): void {
    this.hints.clear();
  }
}
