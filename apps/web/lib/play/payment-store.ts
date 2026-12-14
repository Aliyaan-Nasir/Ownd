/**
 * Durable record of every payment hash, written synchronously BEFORE wallet.pay is called, so a
 * reload or crash mid-payment can never lead to paying the same minute twice: the controller first
 * asks the node about the stored hash. localStorage is used because
 * its writes are synchronous; IndexedDB would leave a window between "decided to pay" and "stored".
 */
import { KEYS, readJson, writeJson, type KeyValue } from "../storage";

export type PaymentRecordState = "sending" | "inflight" | "success" | "failed";

export interface PaymentRecord {
  paymentHash: string;
  slug: string;
  minute: number;
  sessionId: string;
  invoice: string;
  state: PaymentRecordState;
  updatedAt: number;
}

const KEEP_SETTLED_MS = 7 * 86_400_000;

export class PaymentStore {
  constructor(private readonly kv: KeyValue) {}

  private all(): Record<string, PaymentRecord> {
    return readJson<Record<string, PaymentRecord>>(this.kv, KEYS.payments, {});
  }

  get(paymentHash: string): PaymentRecord | null {
    return this.all()[paymentHash] ?? null;
  }

  /** Throws if storage is unavailable, which aborts the payment before any money moves. */
  put(rec: PaymentRecord): void {
    const all = this.all();
    all[rec.paymentHash] = rec;
    writeJson(this.kv, KEYS.payments, all);
  }

  update(paymentHash: string, state: PaymentRecordState, now: number): void {
    const all = this.all();
    const rec = all[paymentHash];
    if (!rec) return;
    // Never downgrade a terminal state with a stale read.
    if (rec.state === "success") return;
    all[paymentHash] = { ...rec, state, updatedAt: now };
    writeJson(this.kv, KEYS.payments, all);
  }

  remove(paymentHash: string): void {
    const all = this.all();
    delete all[paymentHash];
    writeJson(this.kv, KEYS.payments, all);
  }

  /** Unsettled records for a game: these are reconciled with the node before anything is paid. */
  open(slug: string): PaymentRecord[] {
    return Object.values(this.all()).filter((r) => r.slug === slug && (r.state === "sending" || r.state === "inflight"));
  }

  prune(now: number): void {
    const all = this.all();
    let changed = false;
    for (const [k, r] of Object.entries(all))
      if ((r.state === "success" || r.state === "failed") && now - r.updatedAt > KEEP_SETTLED_MS) {
        delete all[k];
        changed = true;
      }
    if (changed) writeJson(this.kv, KEYS.payments, all);
  }
}
