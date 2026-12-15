/**
 * PaymentRail: what the play page needs from the in-browser Fiber node to pay one minute.
 * The real implementation wraps fiber-js; FakeRail is a scriptable stand-in for tests and UI work.
 */
import type { HopHint } from "./api";

export type PaymentStatus = "Created" | "Inflight" | "Success" | "Failed";

export interface PayRequest {
  invoice: string;
  paymentHash: string;
  customRecords: Record<string, string>;
  hopHints: HopHint[];
  maxFeeRate: string;
}

export interface PaymentOutcome {
  paymentHash: string;
  status: PaymentStatus;
  fee: bigint | null;
  preimage: string | null;
  error: string | null;
}

export interface PaymentRail {
  /** Starts the payment. Resolves once fnn accepted it (usually Inflight) or rejected it (Failed). */
  pay(req: PayRequest): Promise<PaymentOutcome>;
  /** Current state of a payment this node sent, or null if unknown to the node. */
  getPayment(paymentHash: string): Promise<PaymentOutcome | null>;
}

/** Classifies an fnn failure message into how the meter should react. */
export function classifyFailure(error: string | null): "retryable" | "fatal" | "wallet-low" {
  const e = (error ?? "").toLowerCase();
  if (/insufficient|not enough|balance|exceed.*capacity|no enough/.test(e)) return "wallet-low";
  if (/invoice.*(expired|cancel)|already paid|duplicate|invalid invoice|wrong network|different network/.test(e)) return "fatal";
  return "retryable";
}

type Script = (req: PayRequest, call: number) => PaymentOutcome | Promise<PaymentOutcome>;

export class FakeRail implements PaymentRail {
  readonly sent: PayRequest[] = [];
  private readonly outcomes = new Map<string, PaymentOutcome>();
  constructor(private readonly script: Script = (req) => ({ paymentHash: req.paymentHash, status: "Success", fee: 0n, preimage: "0x" + "11".repeat(32), error: null })) {}

  async pay(req: PayRequest): Promise<PaymentOutcome> {
    const existing = this.outcomes.get(req.paymentHash);
    if (existing && existing.status !== "Failed") throw new Error(`duplicate payment ${req.paymentHash}`);
    this.sent.push(req);
    const outcome = await this.script(req, this.sent.length);
    this.outcomes.set(req.paymentHash, outcome);
    return outcome;
  }

  async getPayment(paymentHash: string): Promise<PaymentOutcome | null> {
    return this.outcomes.get(paymentHash) ?? null;
  }

  /** Test hook: settle or fail an Inflight payment later. */
  resolve(paymentHash: string, outcome: Partial<PaymentOutcome>): void {
    const prev = this.outcomes.get(paymentHash);
    if (!prev) throw new Error(`unknown payment ${paymentHash}`);
    this.outcomes.set(paymentHash, { ...prev, ...outcome });
  }
}
