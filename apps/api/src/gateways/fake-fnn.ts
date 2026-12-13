/**
 * In-memory fnn JSON-RPC simulator for tests and offline demos.
 * It is exposed as a `fetch` implementation, so the real RpcFiberGateway and FiberClient (queue,
 * 429 backoff, error translation) run unchanged against it. It simulates invoices moving
 * Open -> Paid, Cancelled and Expired, HTTP 429 bursts, offline nodes and hub keysends.
 */
import { createHash, randomBytes } from "node:crypto";
import { ccc } from "@ckb-ccc/core";
import type { Clock } from "../lib/util";
import type { InvoiceStatus, PaymentStatus } from "./fiber";

interface FakeInvoice {
  address: string;
  paymentHash: string;
  preimage: string;
  amount: bigint;
  description: string;
  expiresAt: number;
  status: "Open" | "Cancelled" | "Paid";
  allowTrampolineRouting: boolean;
}

export interface FakeChannel {
  channel_id: string;
  pubkey: string;
  channel_outpoint: string | null;
  state: { state_name: string; state_flags?: string };
  /** The commitment (force close) or closing transaction, once the channel is shutting down. */
  shutdown_transaction_hash?: string;
  local_balance: string;
  remote_balance: string;
  offered_tlc_balance: string;
  received_tlc_balance: string;
  tlc_fee_proportional_millionths: string;
  tlc_expiry_delta: string;
  pending_tlcs: unknown[];
  enabled: boolean;
  is_public: boolean;
}

class RpcFailure extends Error {}

export class FakeFnnNode {
  /** The chain this fake reports (testnet unless a test says otherwise). */
  chainHash = "0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606";
  /** What the node puts into a channel it auto-accepts (0: auto-accept off, requests wait for accept_channel). */
  autoAcceptFunding = 100n * 100_000_000n;
  /** Inbound channel requests waiting for a manual accept. */
  readonly pendingInbound: Array<{ channel_id: string; pubkey: string; amount: bigint }> = [];
  readonly accepted: Array<{ temporaryChannelId: string; funding: bigint; channelId: string }> = [];
  /** Channels this node force-closed (shutdown_channel with force). */
  readonly forceClosed: string[] = [];
  offline = false;
  /** The next N requests answer HTTP 429. */
  burst429 = 0;
  readonly calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  readonly invoices = new Map<string, FakeInvoice>();
  readonly channels: FakeChannel[] = [];
  readonly payments = new Map<string, { status: PaymentStatus; error: string | null; target: string; amount: bigint }>();
  /** Forces a JSON-RPC error for a method. */
  readonly rpcErrors = new Map<string, string>();
  /** Outcome given to the next keysend. */
  keysendOutcome: PaymentStatus = "Inflight";

  constructor(
    readonly url: string,
    readonly pubkey: string,
    private readonly clock: Clock,
  ) {}

  /** Simulates the player's payment settling at this node: Open -> Paid. Returns the preimage. */
  pay(paymentHash: string): string {
    const inv = this.invoices.get(paymentHash);
    if (!inv) throw new Error(`fake fnn: unknown invoice ${paymentHash}`);
    if (this.statusOf(inv) !== "Open") throw new Error(`fake fnn: invoice ${paymentHash} is ${this.statusOf(inv)}`);
    inv.status = "Paid";
    return inv.preimage;
  }

  statusOf(inv: FakeInvoice): InvoiceStatus {
    if (inv.status === "Open" && this.clock.now() > inv.expiresAt) return "Expired";
    return inv.status;
  }

  invoiceStatus(paymentHash: string): InvoiceStatus | null {
    const inv = this.invoices.get(paymentHash);
    return inv ? this.statusOf(inv) : null;
  }

  count(method: string): number {
    return this.calls.filter((c) => c.method === method).length;
  }

  addChannel(peerPubkey: string, opts: Partial<FakeChannel> = {}): FakeChannel {
    const ch: FakeChannel = {
      channel_id: "0x" + randomBytes(32).toString("hex"),
      pubkey: peerPubkey,
      channel_outpoint: "0x" + randomBytes(32).toString("hex") + "00000000",
      state: { state_name: "ChannelReady" },
      local_balance: "0x" + (10_000n * 100_000_000n).toString(16),
      remote_balance: "0x0",
      offered_tlc_balance: "0x0",
      received_tlc_balance: "0x0",
      tlc_fee_proportional_millionths: "0x1b207",
      tlc_expiry_delta: "0xdbba00",
      pending_tlcs: [],
      enabled: true,
      is_public: false,
      ...opts,
    };
    this.channels.push(ch);
    return ch;
  }

  handle(method: string, params: Record<string, unknown>): unknown {
    this.calls.push({ method, params });
    const forced = this.rpcErrors.get(method);
    if (forced) throw new RpcFailure(forced);
    switch (method) {
      case "node_info":
        return {
          version: "0.10.1",
          node_name: null,
          pubkey: this.pubkey,
          chain_hash: this.chainHash,
          auto_accept_channel_ckb_funding_amount: hexN(this.autoAcceptFunding),
          addresses: [],
          default_funding_lock_script: { code_hash: "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8", hash_type: "type", args: "0x" + this.pubkey.slice(2, 42) },
          channel_count: hexN(this.channels.length),
          peers_count: "0x0",
          tlc_fee_proportional_millionths: "0x3e8",
          tlc_expiry_delta: "0xdbba00",
        };
      case "new_invoice": {
        const amount = parseHex(params.amount, "amount");
        if (amount <= 0n) throw new RpcFailure("Invalid parameter: amount must be positive");
        if (params.currency !== "Fibt" && params.currency !== "Fibb") throw new RpcFailure("Invalid parameter: currency");
        const prefix = params.currency === "Fibb" ? "fibb" : "fibt";
        const preimage = String(params.payment_preimage ?? "0x" + randomBytes(32).toString("hex"));
        const algo = params.hash_algorithm ?? "ckb_hash";
        const paymentHash =
          algo === "sha256" ? "0x" + createHash("sha256").update(Buffer.from(preimage.slice(2), "hex")).digest("hex") : ccc.hashCkb(preimage);
        if (this.invoices.has(paymentHash)) throw new RpcFailure("Duplicated invoice found: " + paymentHash);
        const expiry = params.expiry === undefined ? 10n ** 9n : parseHex(params.expiry, "expiry");
        const inv: FakeInvoice = {
          address: prefix + amount.toString() + "1" + randomBytes(24).toString("hex"),
          paymentHash,
          preimage,
          amount,
          description: String(params.description ?? ""),
          expiresAt: this.clock.now() + Number(expiry) * 1000,
          status: "Open",
          allowTrampolineRouting: params.allow_trampoline_routing === true,
        };
        this.invoices.set(paymentHash, inv);
        return { invoice_address: inv.address, invoice: { currency: params.currency, amount: hexN(amount), data: { payment_hash: paymentHash, timestamp: hexN(this.clock.now()), attrs: [] } } };
      }
      case "get_invoice":
      case "cancel_invoice": {
        const inv = this.invoices.get(String(params.payment_hash));
        if (!inv) throw new RpcFailure("invoice not found");
        if (method === "cancel_invoice") {
          const s = this.statusOf(inv);
          if (s === "Paid") throw new RpcFailure("invoice already paid, can not cancel");
          if (s === "Cancelled") throw new RpcFailure("invoice already cancelled");
          inv.status = "Cancelled";
        }
        return { invoice_address: inv.address, invoice: { currency: "Fibt", amount: hexN(inv.amount), data: { payment_hash: inv.paymentHash, timestamp: "0x0", attrs: [] } }, status: this.statusOf(inv) };
      }
      case "list_channels": {
        const pk = params.pubkey ? String(params.pubkey).replace(/^0x/, "") : null;
        if (params.only_pending === true) {
          // Like fnn: requests waiting for accept_channel appear as acceptor-side NegotiatingFunding channels.
          return {
            channels: this.pendingInbound.map((p) => ({
              channel_id: p.channel_id,
              pubkey: p.pubkey,
              is_acceptor: true,
              channel_outpoint: null,
              state: { state_name: "NegotiatingFunding" },
              local_balance: "0x0",
              remote_balance: hexN(p.amount),
              offered_tlc_balance: "0x0",
              received_tlc_balance: "0x0",
              pending_tlcs: [],
            })),
          };
        }
        // Like fnn: closed channels only with include_closed.
        const withClosed = params.include_closed === true;
        return { channels: this.channels.filter((c) => (!pk || c.pubkey === pk) && (withClosed || c.state.state_name !== "Closed")) };
      }
      case "shutdown_channel": {
        const ch = this.channels.find((c) => c.channel_id === params.channel_id && c.state.state_name !== "Closed");
        if (!ch) throw new RpcFailure(`Channel not found: ${String(params.channel_id)}`);
        if (params.force !== true) throw new RpcFailure("fake fnn: only force closes are simulated");
        if (ch.pending_tlcs.length) throw new RpcFailure("fake fnn: channel has pending tlcs");
        ch.state = { state_name: "Closed", state_flags: "UNCOOPERATIVE_LOCAL" };
        ch.shutdown_transaction_hash = "0x" + randomBytes(32).toString("hex");
        this.forceClosed.push(ch.channel_id);
        return null;
      }
      case "accept_channel": {
        const id = String(params.temporary_channel_id);
        const i = this.pendingInbound.findIndex((p) => p.channel_id === id);
        if (i < 0) throw new RpcFailure(`No channel with temp id ${id} found`);
        const [p] = this.pendingInbound.splice(i, 1);
        const ch = this.addChannel(p!.pubkey, { local_balance: "0x0", remote_balance: hexN(p!.amount) });
        this.accepted.push({ temporaryChannelId: id, funding: parseHex(params.funding_amount, "funding_amount"), channelId: ch.channel_id });
        return { channel_id: ch.channel_id };
      }
      case "send_payment": {
        if (!params.keysend) throw new RpcFailure("fake fnn: only keysend is simulated");
        const hash = "0x" + randomBytes(32).toString("hex");
        const status = this.keysendOutcome;
        this.payments.set(hash, { status, error: status === "Failed" ? "no path found" : null, target: String(params.target_pubkey), amount: parseHex(params.amount, "amount") });
        return { payment_hash: hash, status, created_at: hexN(this.clock.now()), last_updated_at: hexN(this.clock.now()), failed_error: null, fee: "0x0" };
      }
      case "get_payment": {
        const p = this.payments.get(String(params.payment_hash));
        if (!p) throw new RpcFailure("Payment session not found: " + String(params.payment_hash));
        return { payment_hash: params.payment_hash, status: p.status, failed_error: p.error, fee: "0x0", created_at: "0x0", last_updated_at: "0x0" };
      }
      default:
        throw new RpcFailure(`fake fnn: method ${method} not simulated`);
    }
  }
}

function hexN(n: bigint | number): string {
  return "0x" + BigInt(n).toString(16);
}

function parseHex(v: unknown, name: string): bigint {
  if (typeof v !== "string" || !/^0x([1-9a-f][0-9a-f]*|0)$/.test(v)) throw new RpcFailure(`Invalid params: ${name} must be 0x hex without leading zeros`);
  return BigInt(v);
}

export class FakeFnnNetwork {
  readonly nodes = new Map<string, FakeFnnNode>();
  constructor(private readonly clock: Clock) {}

  add(url: string, pubkey = "02" + randomBytes(32).toString("hex")): FakeFnnNode {
    const n = new FakeFnnNode(url, pubkey, this.clock);
    this.nodes.set(url, n);
    return n;
  }

  get(url: string): FakeFnnNode {
    const n = this.nodes.get(url);
    if (!n) throw new Error(`fake fnn: no node at ${url}`);
    return n;
  }

  /** The node holding an invoice, wherever it was issued. */
  holderOf(paymentHash: string): FakeFnnNode | null {
    for (const n of this.nodes.values()) if (n.invoices.has(paymentHash)) return n;
    return null;
  }

  readonly fetch: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const node = this.nodes.get(url);
    if (!node || node.offline) throw new TypeError("fetch failed");
    if (node.burst429 > 0) {
      node.burst429--;
      return new Response("Too Many Requests", { status: 429 });
    }
    const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
    const params = (body.params[0] ?? {}) as Record<string, unknown>;
    try {
      const result = node.handle(body.method, params);
      return Response.json({ jsonrpc: "2.0", id: body.id, result });
    } catch (err) {
      if (err instanceof RpcFailure) return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: err.message } });
      throw err;
    }
  }) as typeof fetch;
}
