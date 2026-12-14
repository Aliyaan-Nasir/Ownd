/**
 * Browser soak (spike 5, browser half): the real fiber-js node in Chromium pays one 3 CKB minute per
 * minute for SOAK_MINUTES (default 120). Every 10 minutes the tab is hidden for one minute by bringing
 * another tab to the front (background throttling). Two 20 s network cuts through a chaos proxy in front
 * of the hub's WebSocket: one between payments, one right after a payment starts.
 * Requires src/harness/server.ts. Usage: tsx src/harness/soak-browser.ts
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { ChaosProxy } from "../lib/chaos-proxy";
import { PORTS } from "../lib/ports";
import { VAR_DIR } from "../lib/paths";

const MINUTES = Number(process.env.SOAK_MINUTES ?? 120);
const MINUTE_MS = Number(process.env.SOAK_MINUTE_MS ?? 60_000);
const CUT_BETWEEN_AT = Math.round(MINUTES * 0.33);
const CUT_INFLIGHT_AT = Math.round(MINUTES * 0.66);
const profile = `bsoak-${Date.now()}`;
mkdirSync(join(VAR_DIR, "spikes"), { recursive: true });
const logFile = join(VAR_DIR, "spikes", `browser-soak-${Date.now()}.log`);
const t0 = Date.now();
const log = (m: string) => {
  const line = `[${new Date().toISOString()} +${((Date.now() - t0) / 60000).toFixed(2)}m] ${m}`;
  console.log(line);
  appendFileSync(logFile, line + "\n");
};
type H = Record<string, (...a: unknown[]) => Promise<unknown>>;
const call = <T>(page: Page, fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as unknown as { harness: H }).harness[f as string]!(...(a as unknown[])), [fn, args] as const) as Promise<T>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const proxy = new ChaosProxy(PORTS.hubWsProxy, PORTS.hubP2p);
await proxy.start();
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
const page = await context.newPage();
const other = await context.newPage();
page.on("console", (m) => { if (/error|panic/i.test(m.type())) log(`page ${m.type()}: ${m.text().slice(0, 200)}`); });
await page.bringToFront();
await page.goto(`http://localhost:${PORTS.harness}/?profile=${profile}&proxy=${PORTS.hubWsProxy}`);
await page.waitForFunction(() => "harness" in window);
await call(page, "init");
await call(page, "start");
await call(page, "ensureChannel");
const st = await call<{ channel: { channelId: string; spendable: string } }>(page, "status");
log(`browser soak ${profile}: channel ${st.channel.channelId} spendable ${st.channel.spendable}`);

const rows: Array<{ minute: number; status: string; ms: number; devStatus: string; hidden: boolean; error: string | null }> = [];
let forceClose: string | null = null;
for (let minute = 1; minute <= MINUTES && !forceClose; minute++) {
  const tickStart = Date.now();
  const hide = minute % 10 === 5;
  if (hide) {
    await other.bringToFront();
    const vis = await page.evaluate(() => document.visibilityState);
    log(`minute ${minute}: tab hidden (${vis})`);
  }
  if (minute === CUT_BETWEEN_AT) {
    log(`CUT between payments at minute ${minute}`);
    proxy.cut(20_000);
    await sleep(25_000);
  }
  let row: (typeof rows)[number];
  try {
    if (minute === CUT_INFLIGHT_AT) setTimeout(() => { log(`CUT during payment of minute ${minute}`); proxy.cut(20_000); }, 60);
    const r = await call<{ status: string; ms: number; devStatus: string; error: string | null }>(page, "payOne", minute);
    row = { minute, status: r.status, ms: Math.round(r.ms), devStatus: r.devStatus, hidden: hide, error: r.error };
  } catch (e) {
    row = { minute, status: "error", ms: 0, devStatus: "?", hidden: hide, error: (e as Error).message.slice(0, 300) };
  }
  rows.push(row);
  if (hide) await page.bringToFront();
  const s = await call<{ channel: { state: string } | null; linkUp: boolean }>(page, "status").catch(() => null);
  if (minute % 10 === 0 || row.status !== "Success" || hide) log(`minute ${minute}: ${row.status} ${row.ms} ms dev ${row.devStatus} hidden=${hide} link=${s?.linkUp} channel=${s?.channel?.state} ${row.error ?? ""}`);
  if (s && s.channel && !/channel_?ready/i.test(s.channel.state)) forceClose = `channel ${s.channel.state} at minute ${minute}`;
  const wait = MINUTE_MS - (Date.now() - tickStart);
  if (wait > 0) await sleep(wait);
}
const ok = rows.filter((r) => r.status === "Success" && r.devStatus === "Paid");
const measured = rows.filter((r) => r.minute !== CUT_BETWEEN_AT && r.minute !== CUT_INFLIGHT_AT);
const ms = measured.filter((r) => r.status === "Success").map((r) => r.ms).sort((a, b) => a - b);
const results = {
  minutes: rows.length,
  success: ok.length,
  firstTryRate: measured.filter((r) => r.status === "Success").length / Math.max(1, measured.length),
  hiddenMinutesOk: rows.filter((r) => r.hidden && r.status === "Success").length + "/" + rows.filter((r) => r.hidden).length,
  p50ms: ms[Math.floor(ms.length / 2)],
  p95ms: ms[Math.floor(ms.length * 0.95)],
  forceClose,
  cuts: { betweenAt: CUT_BETWEEN_AT, inflightAt: CUT_INFLIGHT_AT, cutRows: rows.filter((r) => r.minute === CUT_BETWEEN_AT || r.minute === CUT_INFLIGHT_AT) },
  failures: rows.filter((r) => r.status !== "Success"),
  pass: !forceClose && ok.length >= rows.length - 2 && (ms[Math.floor(ms.length * 0.95)] ?? 99_999) < 2000,
};
log(JSON.stringify(results, null, 2));
writeFileSync(join(VAR_DIR, "spikes", `browser-soak-${Date.now()}.json`), JSON.stringify({ results, rows }, null, 2));
await call(page, "stop").catch(() => undefined);
await browser.close();
await proxy.stop();
process.exit(0);
