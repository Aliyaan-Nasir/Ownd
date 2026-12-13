/**
 * Spike 4: spendable balance. Pays 3 CKB minutes over the player's 500 CKB one-way
 * channel until a payment fails. Pass at 390 CKB or more. Records the exact failure text.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ckb, maxFeeRatePerThousand, splitCharge, TLC_EXPIRY_LIMIT_MS } from "@ownd/core";
import { big, isReady } from "@ownd/fiber";
import { VAR_DIR } from "../lib/paths";
import { node, waitFor } from "../lib/topology";

const hub = node("hub");
const dev = node("dev1");
const player = node("playersim");
const [hubInfo, devInfo] = await Promise.all([hub.nodeInfo(), dev.nodeInfo()]);
const hubDev = (await hub.listChannels({ pubkey: devInfo.pubkey })).find(isReady)!;
const chan = async () => (await player.listChannels({ pubkey: hubInfo.pubkey })).find(isReady)!;
const startLocal = big((await chan()).local_balance);
const split = splitCharge(ckb(3));
let paid = 0n;
let count = 0;
let failure: string | null;
const latencies: number[] = [];
for (;;) {
  const inv = await dev.newInvoice({ amount: split.invoiceAmount, currency: "Fibt", description: `ownd:spike4:${count}`, expirySeconds: 300, paymentPreimage: "0x" + randomBytes(32).toString("hex"), allowTrampolineRouting: true });
  const hash = inv.invoice.data.payment_hash;
  const t = Date.now();
  try {
    await player.sendPayment({
      invoice: inv.invoice_address,
      hopHints: [{ pubkey: hubInfo.pubkey, channel_outpoint: hubDev.channel_outpoint!, fee_rate: hubDev.tlc_fee_proportional_millionths!, tlc_expiry_delta: hubDev.tlc_expiry_delta! }],
      maxFeeRate: maxFeeRatePerThousand(),
      tlcExpiryLimitMs: TLC_EXPIRY_LIMIT_MS,
    });
    const p = await waitFor("final", async () => {
      const r = await player.getPayment(hash);
      return r.status === "Success" || r.status === "Failed" ? r : null;
    }, 60_000, 100);
    if (p.status !== "Success") {
      failure = `Failed: ${p.failed_error}`;
      await dev.cancelInvoice(hash).catch(() => undefined);
      break;
    }
    latencies.push(Date.now() - t);
    paid += split.total;
    count++;
  } catch (e) {
    failure = `rejected: ${(e as Error).message}`;
    await dev.cancelInvoice(hash).catch(() => undefined);
    break;
  }
}
latencies.sort((a, b) => a - b);
const endLocal = big((await chan()).local_balance);
const results = {
  at: new Date().toISOString(),
  startLocalCkb: Number(startLocal) / 1e8,
  paymentsBeforeFailure: count,
  paidCkb: Number(paid) / 1e8,
  endLocalCkb: Number(endLocal) / 1e8,
  failure,
  p50ms: latencies[Math.floor(latencies.length / 2)],
  p95ms: latencies[Math.floor(latencies.length * 0.95)],
  // Earlier spike 1 already spent 3 CKB from this channel.
  spendableTotalCkb: Number(paid) / 1e8 + 3,
  pass: Number(paid) / 1e8 + 3 >= 390,
};
console.log(JSON.stringify(results, null, 2));
mkdirSync(join(VAR_DIR, "spikes"), { recursive: true });
writeFileSync(join(VAR_DIR, "spikes", `spike4-${Date.now()}.json`), JSON.stringify(results, null, 2));
