/**
 * Browser spikes against the local testnet hub, with the real fiber-js node in Chromium:
 * - spike 1b: a browser node pays a developer invoice through its one-way channel and the hub.
 * - spike 3: a passkey (WebAuthn PRF, CDP virtual authenticator) wraps the existing keys mid-session
 *   without restarting the node; a reload unlocks the same node pubkey and channel.
 * - two tabs: a second tab on the same profile is refused by the Web Lock.
 * Requires src/harness/server.ts running. Usage: tsx src/harness/spike-browser.ts [profile]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { PORTS } from "../lib/ports";
import { VAR_DIR } from "../lib/paths";

const profile = process.argv[2] ?? `spike-${Date.now()}`;
const url = `http://localhost:${PORTS.harness}/?profile=${profile}`;
const results: Record<string, unknown> = { profile, startedAt: new Date().toISOString() };
const t0 = Date.now();
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
type H = Record<string, (...a: unknown[]) => Promise<unknown>>;
const call = <T>(page: Page, fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as unknown as { harness: H }).harness[f as string]!(...(a as unknown[])), [fn, args] as const) as Promise<T>;

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
const page = await context.newPage();
page.on("console", (m) => { if (/error|panic|warn/i.test(m.type()) || /status|requesting|node /.test(m.text())) log(`page: ${m.text().slice(0, 200)}`); });
const cdp = await context.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true },
});

try {
  await page.goto(url);
  await page.waitForFunction(() => "harness" in window);
  results.crossOriginIsolated = await call<boolean>(page, "crossOriginIsolated");
  await call(page, "init");
  let t = Date.now();
  await call(page, "start");
  results.startMs = Date.now() - t;
  const s1 = await call<{ nodePubkey: string; ckbAddress: string; phase: string; passkey: string }>(page, "status");
  log(`node ${s1.nodePubkey} addr ${s1.ckbAddress} phase ${s1.phase} passkey ${s1.passkey}`);
  results.nodePubkey = s1.nodePubkey;

  t = Date.now();
  await call(page, "ensureChannel");
  results.channelReadyMs = Date.now() - t;
  const s2 = await call<{ channel: { channelId: string; spendable: string } }>(page, "status");
  log(`channel ${s2.channel.channelId} spendable ${s2.channel.spendable} after ${results.channelReadyMs} ms`);
  results.channelId = s2.channel.channelId;

  const p1 = await call<{ status: string; ms: number; devStatus: string; fee: string }>(page, "payOne", 10);
  log(`payment 1: ${JSON.stringify(p1)}`);
  results.payment1 = p1;

  // Spike 3: passkey mid-session, no restart.
  t = Date.now();
  await call(page, "registerPasskey");
  results.passkeyRegisterMs = Date.now() - t;
  const s3 = await call<{ passkey: string; nodePubkey: string; phase: string }>(page, "status");
  log(`after passkey: ${s3.passkey} node ${s3.nodePubkey} phase ${s3.phase}`);
  const p2 = await call<{ status: string; ms: number; devStatus: string }>(page, "payOne", 11);
  log(`payment 2 (after passkey, same node): ${JSON.stringify(p2)}`);
  results.payment2 = p2;

  await page.reload();
  await page.waitForFunction(() => "harness" in window);
  await call(page, "init");
  await call(page, "start");
  const s4 = await call<{ phase: string }>(page, "status");
  log(`after reload: ${s4.phase}`);
  results.phaseAfterReload = s4.phase;
  await call(page, "unlock");
  const s5 = await call<{ nodePubkey: string; channel: { channelId: string } | null; phase: string }>(page, "status");
  log(`after unlock: node ${s5.nodePubkey} channel ${s5.channel?.channelId} phase ${s5.phase}`);
  results.samePubkey = s5.nodePubkey === s1.nodePubkey;
  results.sameChannel = s5.channel?.channelId === s2.channel.channelId;
  await call(page, "ensureChannel");
  const p3 = await call<{ status: string; ms: number; devStatus: string }>(page, "payOne", 12);
  log(`payment 3 (after reload and unlock): ${JSON.stringify(p3)}`);
  results.payment3 = p3;

  // Two tabs on one profile.
  const tab2 = await context.newPage();
  await tab2.goto(url);
  await tab2.waitForFunction(() => "harness" in window);
  await call(tab2, "init");
  await call(tab2, "start");
  results.secondTabPhase = (await call<{ phase: string }>(tab2, "status")).phase;
  log(`second tab: ${results.secondTabPhase}`);
  await tab2.close();

  results.pass =
    results.crossOriginIsolated === true &&
    p1.status === "Success" && p1.devStatus === "Paid" &&
    p2.status === "Success" && p3.status === "Success" &&
    results.phaseAfterReload === "locked" && results.samePubkey === true && results.sameChannel === true &&
    results.secondTabPhase === "other-tab";
} catch (e) {
  results.error = (e as Error).message;
  log(`ERROR ${(e as Error).message}`);
} finally {
  await call(page, "stop").catch(() => undefined);
  await browser.close();
}
console.log(JSON.stringify(results, null, 2));
mkdirSync(join(VAR_DIR, "spikes"), { recursive: true });
writeFileSync(join(VAR_DIR, "spikes", `spike-browser-${Date.now()}.json`), JSON.stringify(results, null, 2));
process.exit(results.pass ? 0 : 1);
