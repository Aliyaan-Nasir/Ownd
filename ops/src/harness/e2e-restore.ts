/**
 * Cleared-browser drill against the hosted testnet site (real 60-second minutes):
 * play past the free minutes, approve the passkey (CDP virtual passkey with PRF), pay N minutes, quit,
 * then clear all of the site's data (storage, IndexedDB, caches, cookies) while the passkey stays, as clearing a
 * real browser does, "Restore with passkey" on /wallet, and watch what happens to the channel the first browser opened:
 * what the restored wallet shows, and the hub's view of that channel over SSH.
 * Usage: tsx src/harness/e2e-restore.ts [baseUrl] [paidMinutes] [watchMinutes]
 * Then "Bring it back" on the lost channel, play on in the same browser (a new channel), and wait until the share
 * is back on the player's address, checked on chain to the shannon. watchMinutes 0 stops after showing the card.
 * Env: E2E_OUT (folder under var/, default e2e-restore), E2E_HUB_PORT (the hub's RPC port on the VM: 43011 testnet,
 * 43016 mainnet), E2E_RESTART_API=1 restarts the testnet API after the first
 * paid minute (the watchtower-link variant).
 * Mainnet rules (the rehearsal stack, no sponsor): E2E_DEPOSIT=<role>:<ckb> protects the wallet with the passkey and
 * deposits from that operator key; E2E_HUB_RPC reads the hub locally instead of over SSH; E2E_UNTIL=closed stops once
 * the lost channel is closed on chain (the share then comes back by itself after the commitment delay), skipping the
 * replay, which a restored mainnet wallet cannot fund until its share is back.
 * E2E_RETURN_TO=<address> (with E2E_DEPOSIT, live mainnet): skip the replay, send the restored wallet's on-chain CKB to
 * that address as soon as recovery starts, keep this browser open until the share is back (checked to the shannon) and
 * send that home too. This browser is the only way back into the wallet (an exported virtual passkey loses its PRF
 * secret), so after any failure once CKB was sent it tries to send everything home and otherwise stays open
 * (E2E_HOLD_MIN, default 600) for a person to finish by hand. Run it under caffeinate.
 * e.g. E2E_DEPOSIT=treasury:1500 E2E_HUB_RPC=http://127.0.0.1:43014 E2E_API=http://localhost:43087 E2E_UNTIL=closed \
 *      tsx src/harness/e2e-restore.ts http://localhost:43086 3
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type CDPSession, type Page } from "playwright";
import { ccc } from "@ckb-ccc/core";
import { clientForAddress, signer, transfer } from "../lib/ckb";
import type { Role } from "../lib/keys";
import { VAR_DIR } from "../lib/paths";
import { withdrawAll } from "./wallet-page";

const BASE = (process.argv[2] ?? "https://ownd-rose.vercel.app").replace(/\/$/, "");
const PAID = Number(process.argv[3] ?? 3);
const WATCH_MIN = Number(process.argv[4] ?? 5);
const OUT = join(VAR_DIR, process.env.E2E_OUT ?? "e2e-restore");
const API = process.env.E2E_API ?? "https://api.35-224-0-63.sslip.io";
/** Restart the testnet API (as a deploy does) after the first paid minute: every page's watchtower link drops. */
const RESTART_API = process.env.E2E_RESTART_API === "1";
const [DEPOSIT_ROLE, DEPOSIT_CKB] = (process.env.E2E_DEPOSIT ?? "").split(":");
const HUB_RPC = process.env.E2E_HUB_RPC ?? "";
const HUB_PORT = process.env.E2E_HUB_PORT ?? "43011";
const UNTIL_CLOSED = process.env.E2E_UNTIL === "closed";
const RETURN_TO = process.env.E2E_RETURN_TO ?? "";
const HOLD_MIN = Number(process.env.E2E_HOLD_MIN ?? 600);
mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const log = (m: string) => {
  const line = `[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`;
  console.log(line);
  appendFileSync(join(OUT, "run.log"), line + "\n");
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: Record<string, unknown> = { base: BASE, paid: PAID, restartApi: RESTART_API };
const save = () => writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));

/** The hub's channels (the hub on the VM over SSH, or E2E_HUB_RPC locally); nothing is changed. */
function hubChannels(): Array<Record<string, unknown>> {
  const body = JSON.stringify({ id: 1, jsonrpc: "2.0", method: "list_channels", params: [{ include_closed: true }] });
  if (HUB_RPC) {
    const local = execFileSync("curl", ["-s", "-m", "20", "-H", "content-type: application/json", "-d", body, HUB_RPC], { encoding: "utf8", timeout: 60_000 });
    return (JSON.parse(local).result?.channels ?? []) as Array<Record<string, unknown>>;
  }
  const out = execFileSync(
    "ssh",
    ["-o", "ConnectTimeout=20", "-i", join(homedir(), ".ssh/ownd_gce"), "deploy@35.224.0.63", `curl -s -m 20 -H 'content-type: application/json' -d '${body}' http://127.0.0.1:${HUB_PORT}`],
    { encoding: "utf8", timeout: 60_000 },
  );
  return (JSON.parse(out).result?.channels ?? []) as Array<Record<string, unknown>>;
}

async function newContext(browser: Awaited<ReturnType<typeof chromium.launch>>, label: string) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on("console", (m) => appendFileSync(join(OUT, `console-${label}.log`), `${new Date().toISOString()} ${m.type()} ${m.text().slice(0, 600)}\n`));
  page.on("pageerror", (e) => appendFileSync(join(OUT, `console-${label}.log`), `${new Date().toISOString()} pageerror ${String(e).slice(0, 600)}\n`));
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true },
  });
  return { context, page, cdp, authenticatorId };
}

/** Saves the virtual passkey for the record (it cannot reopen the wallet: an exported virtual passkey loses its PRF secret). */
async function saveCredential(a: { cdp: CDPSession; authenticatorId: string }) {
  const { credentials } = await a.cdp.send("WebAuthn.getCredentials", { authenticatorId: a.authenticatorId });
  const credFile = join(OUT, `credential-${Date.now()}.json`);
  writeFileSync(credFile, JSON.stringify({ base: BASE, credentials }, null, 2), { mode: 0o600 });
  results.credentialFile = credFile;
  save();
}

const withdrawHome = async (page: Page, label: string) => {
  const href = await withdrawAll(page, BASE, RETURN_TO, (name) => page.screenshot({ path: join(OUT, `${label}-${name}.png`) }));
  log(`withdrawn (${label}) to ${RETURN_TO}: ${href}`);
  return href;
};

const browser = await chromium.launch({ headless: true });
let ok = false;
let first: { context: BrowserContext; page: Page } | null = null;
try {
  // 1. The first browser: play, approve the passkey, pay.
  const initial = new Set(hubChannels().map((c) => c.channel_id));
  const a = await newContext(browser, "first");
  first = a;
  const page = a.page;
  let wiggle = true;
  const player = (async () => {
    for (let x = 0; wiggle; x++) {
      await page.mouse.move(500 + (x % 40), 450).catch(() => undefined);
      await sleep(1500);
    }
  })();
  await page.goto(BASE + "/");
  await page.getByTestId("game-card-cube-composer").click();
  await page.getByTestId("play-button").click();
  await page.getByLabel(/18 or older/).check();
  await page.getByTestId("play-button").click();
  await page.waitForURL(/\/play\/cube-composer/);
  if (DEPOSIT_ROLE) {
    // Mainnet rules: protect with the passkey, then the player's own CKB arrives at the shown address.
    const banner = page.getByTestId("deposit-banner");
    const card = page.getByTestId("overlay-deposit");
    const end0 = Date.now() + 120_000;
    while (!(await banner.isVisible().catch(() => false)) && !(await card.isVisible().catch(() => false))) {
      if (Date.now() > end0) throw new Error("no deposit banner or card");
      await sleep(1000);
    }
    if (await banner.isVisible().catch(() => false)) await page.getByTestId("deposit-open").click();
    await page.getByTestId("deposit-protect-button").click();
    const addressEl = page.getByTestId("deposit-address-text");
    await addressEl.waitFor({ timeout: 60_000 });
    const depositAddress = ((await addressEl.textContent()) ?? "").trim();
    const fundTx = await transfer(signer(DEPOSIT_ROLE as Role), depositAddress, DEPOSIT_CKB ?? "1500");
    results.deposit = { address: depositAddress, tx: fundTx };
    log(`deposited ${DEPOSIT_CKB} CKB to ${depositAddress}: ${fundTx}`);
    await card.waitFor({ state: "hidden", timeout: 600_000 });
    const resume = page.getByTestId("resume-button");
    if (await resume.isVisible().catch(() => false)) await resume.click();
  }
  const prompt = page.getByTestId("consent-prompt");
  const end = Date.now() + 15 * 60_000;
  let last = "";
  while (!(await prompt.isVisible().catch(() => false))) {
    if (Date.now() > end) throw new Error("no minute-10 prompt in 15 minutes");
    const s = (await page.getByTestId("status-line").textContent().catch(() => "")) ?? "";
    if (s !== last) log(`status: ${s}`);
    last = s;
    await sleep(2000);
  }
  await prompt.getByTestId("approve").click();
  log("approved with passkey");
  await page.getByTestId("drawer-toggle").click();
  const arrived = page.getByTestId("arrived");
  const payEnd = Date.now() + (PAID + 4) * 60_000;
  let restarted = false;
  while ((await arrived.count()) < PAID) {
    if (RESTART_API && !restarted && (await arrived.count()) >= 1) {
      restarted = true;
      execFileSync("ssh", ["-o", "ConnectTimeout=20", "-i", join(homedir(), ".ssh/ownd_gce"), "deploy@35.224.0.63", "sudo systemctl restart --no-block ownd-api"], { timeout: 120_000 });
      results.apiRestartedAt = Date.now();
      log("restarted the testnet API (every page's watchtower link drops)");
    }
    if (Date.now() > payEnd) throw new Error(`only ${await arrived.count()} of ${PAID} paid minutes arrived`);
    await sleep(3000);
  }
  log(`${await arrived.count()} paid minutes arrived; ${await page.getByTestId("percent").textContent()}`);
  wiggle = false;
  await player;
  await saveCredential(a);
  await page.goto(BASE + "/wallet");
  await page.getByTestId("wallet-channel").waitFor({ timeout: 120_000 }).catch(() => undefined);
  results.firstWallet = (await page.locator("main").innerText()).slice(0, 2000);
  log("first browser's wallet page read; clearing all of the site's data (the passkey stays, as on a real device)");
  await page.screenshot({ path: join(OUT, "first-wallet.png") });
  await page.goto("about:blank");
  await sleep(2_000);
  await a.cdp.send("Storage.clearDataForOrigin", { origin: new URL(BASE).origin, storageTypes: "all" });
  await a.context.clearCookies();
  const before = hubChannels().filter((c) => !initial.has(c.channel_id));
  results.playerChannel = before.map((c) => ({ id: c.channel_id, peer: c.pubkey, state: c.state, local: c.local_balance, remote: c.remote_balance }));
  log(`the player's channel on the hub: ${JSON.stringify(results.playerChannel)}`);
  save();

  // 2. Same browser and passkey, no site data: restore.
  await page.goto(BASE + "/wallet");
  results.clearedWallet = (await page.locator("main").innerText().catch(() => "")).slice(0, 600);
  await page.getByTestId("restore-button").click({ timeout: 60_000 });
  log("restore clicked");
  const lost = page.getByTestId("lost-channels");
  await lost.waitFor({ timeout: 5 * 60_000 });
  results.lostCard = await lost.innerText();
  log(`lost channel shown:\n${results.lostCard as string}`);
  await page.screenshot({ path: join(OUT, "lost-channel.png") });
  if (WATCH_MIN === 0) {
    // Observe only: leave the channel as it is.
    ok = true;
    throw new Error("observe-only run (watch minutes 0): recovery not started");
  }

  // 3. Bring it back.
  const token = await page.evaluate(() => localStorage.getItem("ownd:player-token"));
  if (!token) throw new Error("no player token after restore");
  const api = async (path: string) => (await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } })).json() as Promise<Record<string, unknown>>;
  const me = await api("/api/me");
  const address = String(me.ckbAddress);
  const client = clientForAddress(address);
  const lock = (await ccc.Address.fromString(address, client)).script;
  const balanceBefore = await client.getBalance([lock]);
  results.address = address;
  results.onchainBefore = balanceBefore.toString();
  await page.getByTestId("recover-button").click();
  await page.getByTestId("recovery-status").first().waitFor({ timeout: 120_000 });
  log(`recovery started: ${await page.getByTestId("recovery-status").first().innerText()}`);
  await page.screenshot({ path: join(OUT, "recovery-started.png") });
  const closing = ((await api("/api/me/channels")).channels as Array<Record<string, unknown>>).filter((c) => c.recovery);
  results.recovering = closing;
  const expected = closing.reduce((a, c) => a + BigInt(String(c.playerBalance)), 0n);
  log(`expecting ${expected} shannons back for ${closing.length} channel(s)`);
  save();
  if (RETURN_TO) {
    // A restored mainnet wallet has too little on chain for a new channel: send what it holds home now.
    results.withdrawNow = await withdrawHome(page, "now");
    save();
  }

  if (UNTIL_CLOSED) {
    // The close on chain is the last step the API takes; the claim and the forward follow the commitment delay.
    const ids = new Set(closing.map((c) => String(c.channelId)));
    const endClose = Date.now() + 15 * 60_000;
    let st = "";
    for (;;) {
      const rec = ((await api("/api/me/channels")).channels as Array<Record<string, unknown>>).filter((c) => ids.has(String(c.channelId)));
      st = rec.map((c) => `${String(c.state)}/${String((c.recovery as Record<string, unknown> | null)?.status)}`).join(",");
      if (rec.length && rec.every((c) => (c.recovery as Record<string, unknown> | null)?.status === "waiting")) break;
      if (Date.now() > endClose) throw new Error(`not closed on chain in 15 minutes (${st})`);
      await sleep(10_000);
    }
    const hub = hubChannels().filter((c) => ids.has(String(c.channel_id)));
    results.closedOnHub = hub.map((c) => ({ id: c.channel_id, state: c.state, shutdown: c.shutdown_transaction_hash }));
    log(`closed on chain: ${st}; hub ${JSON.stringify(results.closedOnHub)}`);
    await page.reload();
    await page.getByTestId("unlock-button").click({ timeout: 30_000 }).catch(() => undefined);
    await page.getByTestId("recovery-status").first().waitFor({ timeout: 120_000 });
    results.waitingCard = await page.getByTestId("lost-channels").innerText();
    log(`wallet page: ${String(results.waitingCard).replace(/\n/g, " | ")}`);
    await page.screenshot({ path: join(OUT, "recovery-waiting.png") });
    save();
    ok = true;
    throw new Error("stopped once closed on chain (E2E_UNTIL=closed): the share follows after the commitment delay");
  }

  // 4. Keep playing in the restored browser: a new channel opens while the old one closes.
  if (!RETURN_TO) {
    const paidRows = async () => ((await api("/api/minutes?slug=cube-composer")).rows as Array<{ status: string }>).filter((r) => r.status === "paid").length;
    const paidBefore = await paidRows();
    const oldChannelIds = new Set(closing.map((c) => String(c.channelId)));
    await page.goto(BASE + "/g/cube-composer");
    // Clearing the site's data also cleared the adult confirmation.
    await page.getByTestId("play-button").waitFor({ timeout: 60_000 });
    const adult = page.getByLabel(/18 or older/);
    if (!(await adult.isChecked().catch(() => true))) await adult.check();
    await page.getByTestId("play-button").click();
    await page.waitForURL(/\/play\/cube-composer/);
    let wiggle2 = true;
    const player2 = (async () => {
      for (let x = 0; wiggle2; x++) {
        await page.mouse.move(500 + (x % 40), 450).catch(() => undefined);
        await sleep(1500);
      }
    })();
    try {
      const consent = page.getByTestId("consent-prompt");
      const unlock = page.getByTestId("unlock-button");
      await page.getByTestId("drawer-toggle").click({ timeout: 120_000 }).catch(() => undefined);
      const end2 = Date.now() + 12 * 60_000;
      let last2 = "";
      // A minute paid after the restore, counted on the server (the drawer also lists the minutes paid before it).
      while ((await paidRows()) <= paidBefore) {
        if (Date.now() > end2) throw new Error("the restored browser paid no minute in 12 minutes");
        if (await consent.isVisible().catch(() => false)) await consent.getByTestId("approve").click().catch(() => undefined);
        if (await unlock.isVisible().catch(() => false)) await unlock.click().catch(() => undefined);
        const st = (await page.getByTestId("status-line").textContent().catch(() => "")) ?? "";
        if (st !== last2) log(`restored play: ${st}`);
        last2 = st;
        await sleep(3000);
      }
      const mine = ((await api("/api/me/channels")).channels as Array<{ channelId: string; state: string }>).filter((c) => !oldChannelIds.has(c.channelId));
      if (!mine.some((c) => /ready/i.test(c.state))) throw new Error("no new ready channel with the hub after the restore");
      log(`the restored browser paid minute ${(await paidRows())} on a new channel ${mine[0]!.channelId.slice(0, 12)}... while the old one closes`);
      results.restoredPaid = { paidBefore, paidAfter: await paidRows(), newChannel: mine[0]!.channelId };
    } finally {
      wiggle2 = false;
      await player2;
    }
    await page.goto(BASE + "/");
    save();
  }

  // 5. Wait for the share to come back (the commitment delay, about 4 hours), then check it on chain.
  const deadline = Date.now() + 9 * 3600_000;
  let status = "";
  let returned: Record<string, unknown> | null = null;
  while (Date.now() < deadline) {
    const chans = ((await api("/api/me/channels").catch((e: Error) => (log(`channels read failed: ${e.message}`), { channels: [] }))).channels ?? []) as Array<
      Record<string, unknown>
    >;
    const rec = chans.filter((c) => c.recovery).map((c) => c.recovery as Record<string, unknown>);
    const st = rec.map((r) => r.status).join(",");
    if (st !== status) log(`recovery: ${st} ${JSON.stringify(rec)}`);
    status = st;
    if (rec.length && rec.every((r) => r.status === "returned")) {
      returned = rec[0]!;
      break;
    }
    await sleep(60_000);
  }
  if (!returned) throw new Error(`not returned within 9 hours (last status ${status})`);
  const tx = await client.getTransaction(String(returned.returnedTxHash));
  const toPlayer = (tx?.transaction.outputs ?? []).filter((o) => o.lock.eq(lock)).reduce((a, o) => a + o.capacity, 0n);
  results.returned = { ...returned, toPlayer: toPlayer.toString(), expected: expected.toString() };
  log(`returned ${toPlayer} shannons to the player's address in ${String(returned.returnedTxHash)}; expected ${expected}`);
  if (toPlayer !== expected) throw new Error(`returned ${toPlayer}, expected ${expected}`);
  await page.goto(BASE + "/wallet");
  await page.getByTestId("unlock-button").click({ timeout: 60_000 }).catch(() => undefined);
  await page.getByTestId("recovery-status").first().waitFor({ timeout: 180_000 }).catch(() => undefined);
  await page.screenshot({ path: join(OUT, "returned.png") });
  results.returnedCard = await page.getByTestId("lost-channels").innerText().catch(() => "");
  save();
  if (RETURN_TO) results.withdrawReturned = await withdrawHome(page, "returned");
  save();
  ok = true;
} catch (err) {
  log(`${ok ? "STOP" : "FAIL"}: ${(err as Error).message}`);
  for (const ctx of browser.contexts()) for (const pg of ctx.pages()) await pg.screenshot({ path: join(OUT, "failure.png") }).catch(() => undefined);
  results.error = (err as Error).message;
  save();
  const pg = first?.page;
  if (!ok && RETURN_TO && results.deposit && pg && !pg.isClosed()) {
    // Real CKB may still be in this browser's wallet: send what is on chain home, then hold the browser open.
    try {
      results.withdrawOnFailure = await withdrawHome(pg, "failure");
    } catch (e) {
      log(`sending home after the failure failed: ${(e as Error).message}`);
    }
    save();
    log(`holding the browser open ${HOLD_MIN} min: it is the only way back into this wallet`);
    await sleep(HOLD_MIN * 60_000);
  }
} finally {
  if (first) await first.context.close().catch(() => undefined);
  await browser.close();
  log(ok ? "DONE" : "FAIL");
  process.exitCode = ok ? 0 : 1;
}
