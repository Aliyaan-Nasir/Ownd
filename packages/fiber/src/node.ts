/**
 * Typed fnn v0.10.1 methods used by Ownd. Quantities are 0x-hex on the wire and bigint here.
 */
import { FiberClient, type FiberClientOptions } from "./client";

export const hex = (n: bigint | number): string => "0x" + BigInt(n).toString(16);
export const big = (v: string | null | undefined): bigint => (v ? BigInt(v) : 0n);

export type Currency = "Fibb" | "Fibt" | "Fibd";
export type InvoiceStatus = "Open" | "Cancelled" | "Expired" | "Received" | "Paid";
export type PaymentStatus = "Created" | "Inflight" | "Success" | "Failed";

export interface NodeInfo {
  version: string;
  node_name: string | null;
  pubkey: string;
  chain_hash: string;
  addresses: string[];
  channel_count: string;
  peers_count: string;
  tlc_fee_proportional_millionths: string;
  tlc_expiry_delta: string;
}

export interface ChannelStateRaw {
  state_name: string;
  state_flags?: unknown;
}

export interface Channel {
  channel_id: string;
  is_public: boolean;
  channel_outpoint: string | null;
  pubkey: string;
  state: ChannelStateRaw;
  local_balance: string;
  remote_balance: string;
  offered_tlc_balance: string;
  received_tlc_balance: string;
  pending_tlcs?: unknown[];
  enabled?: boolean;
  tlc_expiry_delta?: string;
  tlc_fee_proportional_millionths?: string;
  created_at?: string;
}

export interface HopHint {
  pubkey: string;
  channel_outpoint: string;
  fee_rate: string;
  tlc_expiry_delta: string;
}

export interface NewInvoiceParams {
  amount: bigint;
  currency: Currency;
  description?: string;
  expirySeconds?: number;
  paymentPreimage?: string;
  paymentHash?: string;
  hashAlgorithm?: "ckb_hash" | "sha256";
  /** Required for payers to use hop_hints toward this invoice (fnn v0.10.1). */
  allowTrampolineRouting?: boolean;
}

export interface InvoiceResult {
  invoice_address: string;
  invoice: { currency: Currency; amount?: string; data: { payment_hash: string; timestamp: string; attrs: unknown[] } };
}

export interface GetInvoiceResult extends InvoiceResult {
  status: InvoiceStatus;
}

export interface SendPaymentParams {
  invoice?: string;
  targetPubkey?: string;
  amount?: bigint;
  keysend?: boolean;
  customRecords?: Record<string, string>;
  hopHints?: HopHint[];
  maxFeeRate?: bigint;
  maxFeeAmount?: bigint;
  dryRun?: boolean;
  timeoutSeconds?: number;
  /** Caps the whole route's TLC expiry (ms). Without it fnn adds a random delay of up to two weeks. */
  tlcExpiryLimitMs?: bigint;
}

export interface Payment {
  payment_hash: string;
  payment_preimage?: string | null;
  status: PaymentStatus;
  created_at: string;
  last_updated_at: string;
  failed_error: string | null;
  fee: string;
  custom_records?: Record<string, string> | null;
}

/** "ChannelReady", "NegotiatingFunding", ... normalised for comparisons. */
export function channelStateName(c: Channel): string {
  return c.state?.state_name ?? "Unknown";
}

export function isReady(c: Channel): boolean {
  return /^channel_?ready$/i.test(channelStateName(c));
}

export class FiberNode {
  readonly rpc: FiberClient;
  constructor(opts: FiberClientOptions | FiberClient) {
    this.rpc = opts instanceof FiberClient ? opts : new FiberClient(opts);
  }

  nodeInfo(): Promise<NodeInfo> {
    return this.rpc.call("node_info");
  }

  connectPeer(address: string, save = true): Promise<null> {
    return this.rpc.call("connect_peer", { address, save });
  }

  listPeers(): Promise<{ peers: Array<{ pubkey: string; address: string }> }> {
    return this.rpc.call("list_peers");
  }

  async listChannels(opts: { pubkey?: string; includeClosed?: boolean } = {}): Promise<Channel[]> {
    const params: Record<string, unknown> = {};
    if (opts.pubkey) params.pubkey = opts.pubkey;
    if (opts.includeClosed) params.include_closed = true;
    const r = await this.rpc.call<{ channels: Channel[] }>("list_channels", params);
    return r.channels;
  }

  openChannel(p: {
    pubkey: string;
    fundingAmount: bigint;
    public?: boolean;
    oneWay?: boolean;
    tlcFeePpm?: bigint;
    shutdownScript?: unknown;
  }): Promise<{ temporary_channel_id: string }> {
    const params: Record<string, unknown> = { pubkey: p.pubkey, funding_amount: hex(p.fundingAmount), public: p.public ?? false };
    if (p.oneWay) params.one_way = true;
    if (p.tlcFeePpm !== undefined) params.tlc_fee_proportional_millionths = hex(p.tlcFeePpm);
    if (p.shutdownScript) params.shutdown_script = p.shutdownScript;
    return this.rpc.call("open_channel", params);
  }

  updateChannel(channelId: string, p: { tlcFeePpm?: bigint; enabled?: boolean }): Promise<null> {
    const params: Record<string, unknown> = { channel_id: channelId };
    if (p.tlcFeePpm !== undefined) params.tlc_fee_proportional_millionths = hex(p.tlcFeePpm);
    if (p.enabled !== undefined) params.enabled = p.enabled;
    return this.rpc.call("update_channel", params);
  }

  shutdownChannel(channelId: string, closeScript?: unknown, feeRate?: bigint, force?: boolean): Promise<null> {
    const params: Record<string, unknown> = { channel_id: channelId };
    if (closeScript) params.close_script = closeScript;
    if (feeRate !== undefined) params.fee_rate = hex(feeRate);
    if (force) params.force = true;
    return this.rpc.call("shutdown_channel", params);
  }

  newInvoice(p: NewInvoiceParams): Promise<InvoiceResult> {
    const params: Record<string, unknown> = { amount: hex(p.amount), currency: p.currency };
    if (p.description !== undefined) params.description = p.description;
    if (p.expirySeconds !== undefined) params.expiry = hex(p.expirySeconds);
    if (p.paymentPreimage) params.payment_preimage = p.paymentPreimage;
    if (p.paymentHash) params.payment_hash = p.paymentHash;
    if (p.hashAlgorithm) params.hash_algorithm = p.hashAlgorithm;
    if (p.allowTrampolineRouting) params.allow_trampoline_routing = true;
    return this.rpc.call("new_invoice", params);
  }

  getInvoice(paymentHash: string): Promise<GetInvoiceResult> {
    return this.rpc.call("get_invoice", { payment_hash: paymentHash });
  }

  cancelInvoice(paymentHash: string): Promise<GetInvoiceResult> {
    return this.rpc.call("cancel_invoice", { payment_hash: paymentHash });
  }

  sendPayment(p: SendPaymentParams): Promise<Payment> {
    const params: Record<string, unknown> = {};
    if (p.invoice) params.invoice = p.invoice;
    if (p.targetPubkey) params.target_pubkey = p.targetPubkey;
    if (p.amount !== undefined) params.amount = hex(p.amount);
    if (p.keysend) params.keysend = true;
    if (p.customRecords) params.custom_records = p.customRecords;
    if (p.hopHints) params.hop_hints = p.hopHints;
    if (p.maxFeeRate !== undefined) params.max_fee_rate = hex(p.maxFeeRate);
    if (p.maxFeeAmount !== undefined) params.max_fee_amount = hex(p.maxFeeAmount);
    if (p.dryRun) params.dry_run = true;
    if (p.timeoutSeconds !== undefined) params.timeout = hex(p.timeoutSeconds);
    if (p.tlcExpiryLimitMs !== undefined) params.tlc_expiry_limit = hex(p.tlcExpiryLimitMs);
    return this.rpc.call("send_payment", params);
  }

  getPayment(paymentHash: string): Promise<Payment> {
    return this.rpc.call("get_payment", { payment_hash: paymentHash });
  }
}
