/**
 * Spike 1: fee and route hint, with a native fnn "player".
 * player --one-way private 500 CKB--> hub --private 10,000 CKB, fee 111111 ppm--> dev1
 * dev1 issues an invoice for 0.9r; player pays with a hop hint for the private last hop,
 * max_fee_rate 112 and custom record 0x1. Pass: dev1 receives the invoice amount, the player pays
 * the charge exactly, custom records accepted, get_invoice reaches Paid.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalEvidence, encodeEvidenceRecord, maxFeeRatePerThousand, splitCharge, ckb } from "@ownd/core";
import { big, hex, type Channel } from "@ownd/fiber";
import { VAR_DIR } from "../lib/paths";
import { ensureChannel, ensurePeer, node, peerAddresses, sleep, waitFor } from "../lib/topology";

const hub = node("hub");
const dev = node("dev1");
const player = node("playersim");
const results: Record<string, unknown> = { startedAt: new Date().toISOString() };
const t0 = Date.now();
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);

const [hubInfo, devInfo, playerInfo] = await Promise.all([hub.nodeInfo(), dev.nodeInfo(), player.nodeInfo()]);
log(`hub ${hubInfo.pubkey.slice(0, 12)} dev1 ${devInfo.pubkey.slice(0, 12)} player ${playerInfo.pubkey.slice(0, 12)}`);

await ensurePeer(hub, peerAddresses("dev1").tcp, devInfo.pubkey);
await ensurePeer(player, peerAddresses("hub").tcp, hubInfo.pubkey);
log("peers connected");

const openStart = Date.now();
const [hubDev, playerHub] = await Promise.all([
  ensureChannel(hub, devInfo.pubkey, () => hub.openChannel({ pubkey: devInfo.pubkey, fundingAmount: ckb(10_000), public: false }), (m) => log(`hub->dev1 ${m}`)),
  ensureChannel(player, hubInfo.pubkey, () => player.openChannel({ pubkey: hubInfo.pubkey, fundingAmount: ckb(500), public: false, oneWay: true }), (m) => log(`player->hub ${m}`)),
]);
results.channelOpenSeconds = (Date.now() - openStart) / 1000;
log(`both channels ready after ${results.channelOpenSeconds}s`);
console.log(JSON.stringify({ hubDev, playerHub }, null, 1).slice(0, 3000));

const hubDevOnHub = (await hub.listChannels({ pubkey: devInfo.pubkey })).find((c) => c.channel_id === hubDev.channel_id) as Channel;
const snapshot = async () => {
  const [p] = await player.listChannels({ pubkey: hubInfo.pubkey });
  const [h] = await hub.listChannels({ pubkey: devInfo.pubkey });
  const [d] = await dev.listChannels({ pubkey: hubInfo.pubkey });
  return { playerLocal: big(p?.local_balance), hubToDevLocal: big(h?.local_balance), devLocal: big(d?.local_balance) };
};

const charge = ckb(3);
const split = splitCharge(charge);
const preimage = "0x" + randomBytes(32).toString("hex");
const evidence = canonicalEvidence({ v: 1, session: "spike1", game: "spike", minute: 10, active_s: 645, last_input_at: Date.now(), level: null, prev_payment_hash: null });
const record = encodeEvidenceRecord(evidence, "0x" + "00".repeat(65));
// First prove what happens without allow_trampoline_routing, then use the flag.
{
  const plain = await dev.newInvoice({ amount: split.invoiceAmount, currency: "Fibt", description: "ownd:spike:no-flag", expirySeconds: 300, paymentPreimage: "0x" + randomBytes(32).toString("hex") });
  try {
    const r = await player.sendPayment({ invoice: plain.invoice_address, hopHints: [{ pubkey: hubInfo.pubkey, channel_outpoint: hubDevOnHub.channel_outpoint!, fee_rate: hex(111_111n), tlc_expiry_delta: hubDevOnHub.tlc_expiry_delta ?? hex(14_400_000n) }], maxFeeRate: maxFeeRatePerThousand(), dryRun: true });
    results.withoutFlag = `dry run ok: ${r.status} fee ${big(r.fee)}`;
  } catch (e) {
    results.withoutFlag = `rejected: ${(e as Error).message}`;
  }
  await dev.cancelInvoice(plain.invoice.data.payment_hash).catch(() => undefined);
  log(`without allow_trampoline_routing: ${results.withoutFlag}`);
}
const inv = await dev.newInvoice({ amount: split.invoiceAmount, currency: "Fibt", description: "ownd:spike:spike1:10:test", expirySeconds: 300, paymentPreimage: preimage, allowTrampolineRouting: true });
const paymentHash = inv.invoice.data.payment_hash;
log(`invoice ${inv.invoice_address.slice(0, 24)}... amount ${split.invoiceAmount} hash ${paymentHash}`);

const hopHints = [
  {
    pubkey: hubInfo.pubkey,
    channel_outpoint: hubDevOnHub.channel_outpoint!,
    fee_rate: hex(111_111n),
    tlc_expiry_delta: hubDevOnHub.tlc_expiry_delta ?? hex(14_400_000n),
  },
];
const before = await snapshot();
const pay = { invoice: inv.invoice_address, hopHints, maxFeeRate: maxFeeRatePerThousand(), customRecords: { "0x1": record } };
try {
  const dry = await player.sendPayment({ ...pay, dryRun: true });
  log(`dry run: status ${dry.status} fee ${big(dry.fee)} (expected ${split.fee})`);
  results.dryRunFee = big(dry.fee).toString();
} catch (e) {
  log(`dry run failed: ${(e as Error).message}`);
  results.dryRunError = (e as Error).message;
}

const sendAt = Date.now();
const sent = await player.sendPayment(pay);
log(`send_payment -> ${sent.status}`);
const done = await waitFor("payment final", async () => {
  const p = await player.getPayment(paymentHash);
  return p.status === "Success" || p.status === "Failed" ? p : null;
}, 60_000, 200);
results.payMs = Date.now() - sendAt;
const invAfter = await waitFor("invoice paid", async () => {
  const i = await dev.getInvoice(paymentHash);
  return i.status === "Paid" || i.status === "Cancelled" ? i : null;
}, 30_000, 200);
results.invoicePaidMs = Date.now() - sendAt;
await sleep(1500);
const after = await snapshot();

results.payment = { status: done.status, fee: big(done.fee).toString(), failed_error: done.failed_error, preimageMatches: done.payment_preimage === preimage };
results.invoiceStatus = invAfter.status;
results.expected = { invoiceAmount: split.invoiceAmount.toString(), fee: split.fee.toString(), total: split.total.toString() };
results.deltas = {
  playerPaid: (before.playerLocal - after.playerLocal).toString(),
  devReceived: (after.devLocal - before.devLocal).toString(),
  hubToDevMoved: (before.hubToDevLocal - after.hubToDevLocal).toString(),
};
results.pass =
  done.status === "Success" &&
  invAfter.status === "Paid" &&
  before.playerLocal - after.playerLocal === split.total &&
  after.devLocal - before.devLocal === split.invoiceAmount &&
  big(done.fee) === split.fee;
log(JSON.stringify(results, null, 2));
mkdirSync(join(VAR_DIR, "spikes"), { recursive: true });
writeFileSync(join(VAR_DIR, "spikes", `spike1-${Date.now()}.json`), JSON.stringify(results, null, 2));
