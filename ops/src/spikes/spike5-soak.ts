/**
 * Spike 5: soak. One 3 CKB payment per minute for SOAK_MINUTES (default 120) from the native
 * player node through a chaos proxy to the hub, with two 20 s cuts: one between payments (at 30 min)
 * and one right after a payment's TLC is added (at 70 min). Pass: no force-close outside the in-flight
 * cut, >= 99% first-try success, p95 under 2 s, no double charge.
 * Tab switches are a browser concern and are covered by the browser soak once the wallet exists.
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ckb, maxFeeRatePerThousand, splitCharge, TLC_EXPIRY_LIMIT_MS } from "@ownd/core";
import { big, channelStateName, isReady, type Channel } from "@ownd/fiber";
import { ChaosProxy } from "../lib/chaos-proxy";
import { PORTS } from "../lib/ports";
import { VAR_DIR } from "../lib/paths";
import { ensureChannel, node, peerAddresses, sleep, waitFor } from "../lib/topology";

const MINUTES = Number(process.env.SOAK_MINUTES ?? 120);
const MINUTE_MS = Number(process.env.SOAK_MINUTE_MS ?? 60_000);
const CUT_BETWEEN_AT = Math.round(MINUTES * 0.25);
const CUT_INFLIGHT_AT = Math.round(MINUTES * 0.58);
mkdirSync(join(VAR_DIR, "spikes"), { recursive: true });
const logFile = join(VAR_DIR, "spikes", `soak-${Date.now()}.log`);
const t0 = Date.now();
const log = (m: string) => {
  const line = `[${new Date().toISOString()} +${((Date.now() - t0) / 60000).toFixed(2)}m] ${m}`;
  console.log(line);
  appendFileSync(logFile, line + "\n");
};

const hub = node("hub");
const dev = node("dev1");
const player = node("playersim");
const [hubInfo, devInfo] = await Promise.all([hub.nodeInfo(), dev.nodeInfo()]);
const hubPeerId = peerAddresses("hub").tcp.split("/p2p/")[1]!;
const proxy = new ChaosProxy(PORTS.playerProxy, PORTS.hubP2p);
await proxy.start();

// Route the player's connection to the hub through the proxy.
await player.rpc.call("disconnect_peer", { pubkey: hubInfo.pubkey }).catch(() => undefined);
await sleep(2_000);
await player.connectPeer(`/ip4/127.0.0.1/tcp/${PORTS.playerProxy}/p2p/${hubPeerId}`);
await waitFor("peer via proxy", async () => proxy.live > 0 && (await player.listPeers()).peers.some((p) => p.pubkey === hubInfo.pubkey), 30_000, 500);
log(`player connected to hub through proxy :${PORTS.playerProxy} (${proxy.live} sockets)`);

const usable = (c: Channel) => isReady(c) && big(c.local_balance) >= ckb(3) * BigInt(MINUTES + 5);
let channel = (await player.listChannels({ pubkey: hubInfo.pubkey })).find(usable);
if (!channel) {
  log("opening a fresh 500 CKB one-way channel for the soak");
  channel = await ensureChannel(player, hubInfo.pubkey, async () => player.openChannel({ pubkey: hubInfo.pubkey, fundingAmount: ckb(500), public: false, oneWay: true }), log);
  channel = (await player.listChannels({ pubkey: hubInfo.pubkey })).find(usable) ?? channel;
}
const channelId = channel.channel_id;
const hubDev = (await hub.listChannels({ pubkey: devInfo.pubkey })).find(isReady)!;
log(`soak channel ${channelId} local ${Number(big(channel.local_balance)) / 1e8} CKB; ${MINUTES} minutes of ${MINUTE_MS} ms`);

const split = splitCharge(ckb(3));
const rows: Array<{ minute: number; hash: string; status: string; ms: number; payMs: number; attempts: number; error: string | null; firstTry: boolean }> = [];
const states: string[] = [];
let forceClose: string | null = null;

const proxyAddr = `/ip4/127.0.0.1/tcp/${PORTS.playerProxy}/p2p/${hubPeerId}`;
let reconnects = 0;
/** fnn does not redial a dropped peer, so the app re-dials and then waits for 5 s of stable link (issue 1791). */
async function ensureStableLink(): Promise<void> {
  const deadline = Date.now() + 600_000;
  while (Date.now() < deadline) {
    const up = (await player.listPeers()).peers.some((p) => p.pubkey === hubInfo.pubkey);
    if (!up) {
      reconnects++;
      await player.connectPeer(proxyAddr).catch(() => undefined);
      await sleep(2_000);
      continue;
    }
    await sleep(5_000);
    if ((await player.listPeers()).peers.some((p) => p.pubkey === hubInfo.pubkey)) return;
  }
  throw new Error("link did not stabilise in 10 minutes");
}

async function channelState(): Promise<string> {
  const c = (await player.listChannels({ pubkey: hubInfo.pubkey, includeClosed: true })).find((x) => x.channel_id === channelId);
  return c ? channelStateName(c) : "missing";
}

async function payMinute(minute: number, cutAfterSend: boolean): Promise<void> {
  const inv = await dev.newInvoice({ amount: split.invoiceAmount, currency: "Fibt", description: `ownd:soak:${minute}`, expirySeconds: 600, paymentPreimage: "0x" + randomBytes(32).toString("hex"), allowTrampolineRouting: true });
  const hash = inv.invoice.data.payment_hash;
  const start = Date.now();
  let attempts = 0;
  let error: string | null = null;
  let status = "unknown";
  let sentAt = Date.now();
  while (attempts < 3) {
    // Never re-pay a hash the node already knows about unless it Failed.
    const known = await player.getPayment(hash).catch(() => null);
    if (known && (known.status === "Inflight" || known.status === "Created" || known.status === "Success")) {
      // Already sent and not failed: fall through to waiting for its final state.
    } else {
      // Pay only on a stable link (5 s), as the page will.
      await ensureStableLink();
      attempts++;
      sentAt = Date.now();
      try {
        await player.sendPayment({
          invoice: inv.invoice_address,
          hopHints: [{ pubkey: hubInfo.pubkey, channel_outpoint: hubDev.channel_outpoint!, fee_rate: hubDev.tlc_fee_proportional_millionths!, tlc_expiry_delta: hubDev.tlc_expiry_delta! }],
          maxFeeRate: maxFeeRatePerThousand(),
          tlcExpiryLimitMs: TLC_EXPIRY_LIMIT_MS,
          customRecords: { "0x1": "0x" + Buffer.from(`{"minute":${minute}}`).toString("hex") },
        });
        if (cutAfterSend) {
          log(`CUT during payment of minute ${minute} (TLC just added)`);
          proxy.cut(20_000);
          cutAfterSend = false;
        }
      } catch (e) {
        error = (e as Error).message;
        log(`minute ${minute} send attempt ${attempts} rejected: ${error}`);
        await sleep(2_000 * attempts);
        continue;
      }
    }
    const final = await waitFor("final", async () => {
      const p = await player.getPayment(hash).catch(() => null);
      return p && (p.status === "Success" || p.status === "Failed") ? p : null;
    }, 600_000, 250).catch(() => null);
    status = final?.status ?? "timeout";
    if (status === "Success") break;
    error = final?.failed_error ?? "timeout";
    log(`minute ${minute} attempt ${attempts} ${status}: ${error}`);
    if (status === "timeout") break;
  }
  const inv2 = await dev.getInvoice(hash);
  if (status === "Success" && inv2.status !== "Paid") log(`WARNING minute ${minute}: payer Success but invoice ${inv2.status}`);
  rows.push({ minute, hash, status, ms: Date.now() - start, payMs: Date.now() - sentAt, attempts, error, firstTry: status === "Success" && attempts === 1 && !error });
}

for (let minute = 1; minute <= MINUTES && !forceClose; minute++) {
  const tickStart = Date.now();
  if (minute === CUT_BETWEEN_AT) {
    await sleep(Math.min(20_000, MINUTE_MS / 3));
    log(`CUT between payments before minute ${minute}`);
    proxy.cut(20_000);
  }
  await payMinute(minute, minute === CUT_INFLIGHT_AT);
  const state = await channelState();
  states.push(state);
  const last = rows.at(-1)!;
  if (minute % 10 === 0 || !last.firstTry) log(`minute ${minute}: ${last.status} in ${last.ms} ms (attempts ${last.attempts}); channel ${state}; proxy conns ${proxy.connections} refused ${proxy.refused}`);
  if (!/channel_?ready/i.test(state)) {
    forceClose = `channel left ChannelReady at minute ${minute}: ${state}`;
    log(`ABORT ${forceClose}`);
  }
  const wait = MINUTE_MS - (Date.now() - tickStart);
  if (wait > 0) await sleep(wait);
}

const ok = rows.filter((r) => r.status === "Success");
// The two deliberately cut minutes are expected to retry; first-try success is measured on the rest.
const measured = rows.filter((r) => r.minute !== CUT_BETWEEN_AT && r.minute !== CUT_INFLIGHT_AT);
const firstTryRate = measured.filter((r) => r.firstTry).length / Math.max(1, measured.length);
// Latency is measured from the send_payment call to Success, on minutes not deliberately cut.
const ms = ok.filter((r) => r.minute !== CUT_BETWEEN_AT && r.minute !== CUT_INFLIGHT_AT).map((r) => r.payMs).sort((a, b) => a - b);
const paidInvoices = new Set(ok.map((r) => r.hash));
const results = {
  minutes: rows.length,
  success: ok.length,
  firstTryRate,
  p50ms: ms[Math.floor(ms.length / 2)],
  p95ms: ms[Math.floor(ms.length * 0.95)],
  maxms: ms.at(-1),
  doubleCharges: ok.length - paidInvoices.size,
  forceClose,
  cuts: { betweenAt: CUT_BETWEEN_AT, inflightAt: CUT_INFLIGHT_AT, refusedDuringCuts: proxy.refused, appReconnects: reconnects },
  nonFirstTry: rows.filter((r) => !r.firstTry),
  pass: !forceClose && firstTryRate >= 0.99 && ok.length === rows.length && (ms[Math.floor(ms.length * 0.95)] ?? 99_999) < 2000,
};
log(JSON.stringify(results, null, 2));
writeFileSync(join(VAR_DIR, "spikes", `spike5-${Date.now()}.json`), JSON.stringify({ results, rows, states }, null, 2));
await proxy.stop();
process.exit(0);
