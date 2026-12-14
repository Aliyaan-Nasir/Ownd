/**
 * Live end-to-end journey on CKB testnet through the real API (3-second minutes), the real fiber-js
 * wallet in Chromium, the hub and both developer nodes:
 *  1. Cube Composer from the first paid minute to ownership, the Spore licence minted by the player's
 *     key and confirmed on chain by the API.
 *  2. Elevator Saga, a second developer's game, paid over the same channel with no new setup.
 *  3. The developer dashboard (signed in with the pilot developer's CKB key) shows the minutes.
 * Requires: fnn nodes, `svc.ts start e2e-api harness`. Usage: tsx src/harness/e2e-journey.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import { authMessage } from "@ownd/core";
import { chromium, type Page } from "playwright";
import { signer, testnetClient } from "../lib/ckb";
import { PORTS } from "../lib/ports";
import { VAR_DIR } from "../lib/paths";

const API = `http://127.0.0.1:${PORTS.e2eApi}`;
const t0 = Date.now();
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
type H = Record<string, (...a: unknown[]) => Promise<unknown>>;
const call = <T>(page: Page, fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as unknown as { harness: H }).harness[f as string]!(...(a as unknown[])), [fn, args] as const) as Promise<T>;
const results: Record<string, unknown> = {};

const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext()).newPage();
page.on("console", (m) => { const t = m.text(); if (/paid minute|progress|licence|session |requesting|ERROR/.test(t)) log(`page: ${t.replace(/%c/g, "").slice(0, 220)}`); });
try {
  await page.goto(`http://localhost:${PORTS.harness}/?profile=journey-${Date.now()}&funding=api`);
  await page.waitForFunction(() => "harness" in window);
  await call(page, "init");
  await call(page, "start");

  const a = await call<{ paid: Array<{ ms: number; fee: string }>; ownedAt: number | null; licence: { txHash: string; sporeId: string; depositCkb: number } | null; receipt: unknown }>(page, "journey", "cube-composer", "all");
  const ms = a.paid.map((p) => p.ms).sort((x, y) => x - y);
  results.cubeComposer = { paidMinutes: a.paid.length, p50ms: ms[Math.floor(ms.length / 2)], p95ms: ms[Math.floor(ms.length * 0.95)], ownedAt: a.ownedAt, licence: a.licence, receipt: a.receipt };
  log(`cube-composer: ${a.paid.length} paid minutes, owned ${a.ownedAt}, licence ${JSON.stringify(a.licence)}`);

  const b = await call<{ paid: Array<{ ms: number }>; ownedAt: number | null; receipt: unknown }>(page, "journey", "elevator-saga", 3, 1000);
  results.elevatorSaga = { paidMinutes: b.paid.length, receipt: b.receipt };
  log(`elevator-saga: ${b.paid.length} paid minutes over the same channel`);

  // Developer dashboard as pilot developer one (Cube Composer), signed with that developer's CKB key.
  const dev = signer("dev1", testnetClient());
  const { nonce } = (await (await fetch(`${API}/api/dev/auth/nonce`, { method: "POST" })).json()) as { nonce: string };
  const sig = await dev.signMessage(authMessage(nonce, "developer"));
  const auth = (await (await fetch(`${API}/api/dev/auth`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nonce, address: await dev.getRecommendedAddress(), signature: { signature: sig.signature, identity: sig.identity, signType: String(sig.signType) } }) })).json()) as { token: string };
  const games = (await (await fetch(`${API}/api/dev/games`, { headers: { authorization: `Bearer ${auth.token}` } })).json()) as { games: Array<{ id: string; slug: string }> };
  const cc = games.games.find((g) => g.slug === "cube-composer")!;
  const dash = (await (await fetch(`${API}/api/dev/games/${cc.id}/dashboard`, { headers: { authorization: `Bearer ${auth.token}` } })).json()) as { totals: Record<string, unknown>; recentPayments: unknown[] };
  results.dashboard = { totals: dash.totals, recentPayments: dash.recentPayments.length };
  log(`dashboard: ${JSON.stringify(dash.totals)}`);

  // Wait for the API's licence confirmer to see the Spore on chain under the player's lock.
  let confirmed = false;
  for (let i = 0; i < 60 && !confirmed; i++) {
    const me = await call<{ progress: Array<{ slug: string; sporeId: string | null; licenceTxHash: string | null }> }>(page, "me");
    const p = me.progress.find((x) => x.slug === "cube-composer");
    confirmed = !!p?.sporeId && !!p.licenceTxHash;
    if (!confirmed) await new Promise((r) => setTimeout(r, 5000));
  }
  results.licenceConfirmedByApi = confirmed;
  if (a.licence) {
    const tx = await testnetClient().getTransaction(a.licence.txHash);
    results.licenceTxStatus = tx?.status;
  }
  results.pass = a.paid.length === 35 && !!a.ownedAt && !!a.licence && b.paid.length === 3 && confirmed;
} catch (e) {
  results.error = (e as Error).message;
  log(`ERROR ${(e as Error).message}`);
} finally {
  await call(page, "stop").catch(() => undefined);
  await browser.close();
}
console.log(JSON.stringify(results, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
mkdirSync(join(VAR_DIR, "spikes"), { recursive: true });
writeFileSync(join(VAR_DIR, "spikes", `e2e-journey-${Date.now()}.json`), JSON.stringify(results, null, 2));
void ccc;
process.exit(results.pass ? 0 : 1);
