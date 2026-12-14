/**
 * Diagnostic: one browser payment, then a 20 s cut through the chaos proxy that starts while the next
 * payment is being sent. Captures every page console line and per-second link and proxy state.
 * Usage: tsx src/harness/debug-cut.ts [cutDelayMs]
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { ChaosProxy } from "../lib/chaos-proxy";
import { PORTS } from "../lib/ports";
import { VAR_DIR } from "../lib/paths";

const cutDelay = Number(process.argv[2] ?? 60);
mkdirSync(join(VAR_DIR, "spikes"), { recursive: true });
const file = join(VAR_DIR, "spikes", `debug-cut-${Date.now()}.log`);
const t0 = Date.now();
const log = (m: string) => appendFileSync(file, `[+${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}\n`);
type H = Record<string, (...a: unknown[]) => Promise<unknown>>;
const call = <T>(page: Page, fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as unknown as { harness: H }).harness[f as string]!(...(a as unknown[])), [fn, args] as const) as Promise<T>;

const proxy = new ChaosProxy(PORTS.hubWsProxy, PORTS.hubP2p);
await proxy.start();
const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext()).newPage();
page.on("console", (m) => log(`console.${m.type()}: ${m.text().replace(/%c/g, "").replace(/color: [^;]+;?/g, "").slice(0, 400)}`));
await page.goto(`http://localhost:${PORTS.harness}/?profile=dbg-${Date.now()}&proxy=${PORTS.hubWsProxy}`);
await page.waitForFunction(() => "harness" in window);
await call(page, "init");
await call(page, "start");
await call(page, "ensureChannel");
log("READY; paying minute 1");
log(`minute 1: ${JSON.stringify(await call(page, "payOne", 1))}`);
await new Promise((r) => setTimeout(r, 6000));
log(`CUT in ${cutDelay} ms, paying minute 2`);
setTimeout(() => { log("CUT NOW"); proxy.cut(20_000); }, cutDelay);
const pay2 = call(page, "payOne", 2).then((r) => log(`minute 2 result: ${JSON.stringify(r)}`));
for (let i = 0; i < 70; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  const s = await call<{ linkUp: boolean; channel: { state: string; offeredTlcBalance: string } | null }>(page, "status").catch(() => null);
  log(`tick ${i}: link=${s?.linkUp} channel=${s?.channel?.state} offered=${s?.channel?.offeredTlcBalance} proxy live=${proxy.live} conns=${proxy.connections} refused=${proxy.refused}`);
}
await pay2.catch(() => undefined);
await browser.close();
await proxy.stop();
console.log(file);
process.exit(0);
