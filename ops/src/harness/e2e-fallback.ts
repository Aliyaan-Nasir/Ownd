/**
 * Live drill: developer node offline. With dev2 stopped, a player pays two Elevator Saga
 * minutes; the API must route them to the hub (fallback) and queue the developer's 90%. After dev2 is
 * back, the payout reconciler keysends the owed amount and the dashboard's "owed" returns to zero.
 * Requires e2e-api and harness running. Usage: tsx src/harness/e2e-fallback.ts
 */
import { chromium, type Page } from "playwright";
import { authMessage } from "@ownd/core";
import { big, isReady } from "@ownd/fiber";
import { signer, testnetClient } from "../lib/ckb";
import { PORTS } from "../lib/ports";
import { node, sleep } from "../lib/topology";
import { startDetached, stopRecorded } from "../lib/procs";
import { FNN_BIN, fnnPassword, nodeDir } from "../lib/fnn";
import { join } from "node:path";

const API = `http://127.0.0.1:${PORTS.e2eApi}`;
const t0 = Date.now();
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
type H = Record<string, (...a: unknown[]) => Promise<unknown>>;
const call = <T>(page: Page, fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as unknown as { harness: H }).harness[f as string]!(...(a as unknown[])), [fn, args] as const) as Promise<T>;

async function devDashboard(): Promise<{ owed: string; paidMinutes: number }> {
  const dev = signer("dev2", testnetClient());
  const { nonce } = (await (await fetch(`${API}/api/dev/auth/nonce`, { method: "POST" })).json()) as { nonce: string };
  const sig = await dev.signMessage(authMessage(nonce, "developer"));
  const auth = (await (await fetch(`${API}/api/dev/auth`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nonce, address: await dev.getRecommendedAddress(), signature: { signature: sig.signature, identity: sig.identity, signType: String(sig.signType) } }) })).json()) as { token: string };
  const games = (await (await fetch(`${API}/api/dev/games`, { headers: { authorization: `Bearer ${auth.token}` } })).json()) as { games: Array<{ id: string; slug: string }> };
  const es = games.games.find((g) => g.slug === "elevator-saga")!;
  const d = (await (await fetch(`${API}/api/dev/games/${es.id}/dashboard`, { headers: { authorization: `Bearer ${auth.token}` } })).json()) as { totals: { owed: string; paidMinutes: number } };
  return d.totals;
}

const hub = node("hub");
const dev2 = node("dev2");
const dev2Pub = (await dev2.nodeInfo()).pubkey;
const before = big((await hub.listChannels({ pubkey: dev2Pub })).find(isReady)!.remote_balance);
log(`dev2 balance on the hub channel before: ${Number(before) / 1e8} CKB; dashboard ${JSON.stringify(await devDashboard())}`);

const dir = nodeDir("dev2");
log(`stopping dev2: ${await stopRecorded("fnn-dev2", dir)}`);
const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext()).newPage();
page.on("console", (m) => { const t = m.text(); if (/paid minute|session |ERROR/.test(t)) log(`page: ${t.slice(0, 200)}`); });

try {
  await page.goto(`http://localhost:${PORTS.harness}/?profile=fallback-${Date.now()}&funding=api`);
  await page.waitForFunction(() => "harness" in window);
  await call(page, "init");
  await call(page, "start");
  const journey = await call(page, "journey", "elevator-saga", 2, 1000);
  log(`journey with dev2 offline: ${JSON.stringify(journey).slice(0, 300)}`);
  log(`dashboard while offline: ${JSON.stringify(await devDashboard())}`);
} finally {
  await call(page, "stop").catch(() => undefined);
  await browser.close();
  startDetached({ name: "fnn-dev2", command: FNN_BIN, args: ["-c", join(dir, "config.yml"), "-d", dir], cwd: dir, env: { FIBER_SECRET_KEY_PASSWORD: fnnPassword() }, logFile: join(dir, "fnn.log"), marker: dir });
  log("dev2 restarted");
}
for (let i = 0; i < 80; i++) {
  await sleep(10_000);
  const d = await devDashboard().catch(() => null);
  const after = big((await hub.listChannels({ pubkey: dev2Pub })).find(isReady)?.remote_balance ?? "0x0");
  log(`owed ${d?.owed} paidMinutes ${d?.paidMinutes} dev2 balance ${Number(after) / 1e8} CKB`);
  if (d && d.owed === "0" && after > before) {
    log(`PASS: developer paid ${Number(after - before) / 1e8} CKB by keysend after reconnecting`);
    process.exit(0);
  }
}
log("FAIL: owed amount not paid out within the window");
process.exit(1);
