/**
 * The mainnet journey under mainnet rules, in a real browser: real fiber-js wallet, a CDP virtual passkey with PRF,
 * the real API, game host, hub, developer node and watchtower. No sponsor anywhere: the player protects the wallet
 * with a passkey, the page shows its address, and the CKB arrives from outside (here: an operator treasury, playing
 * the player sending from their own wallet).
 *
 *   landing -> game page -> adult check -> play -> "Add CKB" -> protect with passkey (backup stored) -> address and QR ->
 *   deposit lands -> channel opens -> minute-10 prompt -> paid minutes -> owned -> licence minted with the player's
 *   own key -> /wallet -> "Send to my own wallet" returns the rest -> checks on chain.
 *
 * At the end, and after any failure once CKB was sent, it cashes out the channel and sends every on-chain CKB the
 * wallet holds to the return address, so no money is left behind in a browser that is about to close. If that fails
 * too, the browser stays open (E2E_HOLD_MIN, default 30) for a person to recover by hand: that browser is the only way
 * back in. The virtual passkey is saved to var/e2e-deposit/ for the record, but it cannot reopen the wallet: Chrome's
 * virtual authenticator does not carry a credential's PRF secret through an export, so a restore cannot unwrap the keys.
 * Usage: tsx src/harness/e2e-deposit.ts <baseUrl> <fundingRole> <depositCkb> [returnAddress]
 *   E2E_GAME: the game to play (default cube-composer).
 *   E2E_MINUTE_MS: the deployment's minute length (default 3000; 60000 on mainnet), to size the wait for ownership.
 *   e.g. tsx src/harness/e2e-deposit.ts http://localhost:43086 treasury 1500
 * Screenshots in var/e2e-deposit/.
 */
import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { ccc } from "@ckb-ccc/core";
import { formatVerification, mainnetClient, testnetClient, verifyLicence } from "@ownd/chain";
import type { Role } from "../lib/keys";
import { signer, transfer } from "../lib/ckb";
import { VAR_DIR } from "../lib/paths";

const BASE = (process.argv[2] ?? "http://localhost:43086").replace(/\/$/, "");
const FUNDER = (process.argv[3] ?? "treasury") as Role;
const DEPOSIT = process.argv[4] ?? "1500";
const MINUTE_MS = Number(process.env.E2E_MINUTE_MS ?? 3000);
/** E2E_GAME: the game to play (default cube-composer). */
const GAME = process.env.E2E_GAME ?? "cube-composer";
const HOLD_MIN = Number(process.env.E2E_HOLD_MIN ?? 30);
const OUT = join(VAR_DIR, process.env.E2E_OUT ?? "e2e-deposit");
mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);
const snap = (page: Page, name: string) => page.screenshot({ path: join(OUT, `${name}.png`) });
const results: Record<string, unknown> = { base: BASE };

const funder = signer(FUNDER);
const RETURN_TO = process.argv[5] ?? (await funder.getRecommendedAddress());
const mainnet = RETURN_TO.startsWith("ckb1");

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const errors: string[] = [];
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text().slice(0, 300));
});
page.on("pageerror", (e) => errors.push(`pageerror: ${String(e).slice(0, 300)}`));
/** The in-page node's own watchtower lines (any level), to check its channel updates reach the watchtower. */
const watchLines: string[] = [];
page.on("console", (m) => {
  if (/watchtower|RevokeAndAck/i.test(m.text())) watchLines.push(`${m.type()}: ${m.text().replace(/%c/g, "").slice(0, 240)}`);
});
// Every console line of the page (the in-page node logs there), written as it happens, for diagnosis.
page.on("console", (m) => appendFileSync(join(OUT, "console.log"), `${new Date().toISOString()} ${m.type()} ${m.text().replace(/%c/g, "").slice(0, 600)}\n`));
/** E2E_DIAGNOSE=<seconds>: stop that long after the minute-10 approval (diagnosis), skipping ownership; funds are still recovered. */
const DIAGNOSE_S = Number(process.env.E2E_DIAGNOSE ?? 0);
const cdp = await context.newCDPSession(page);
await cdp.send("WebAuthn.enable");
const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true },
});
// Real play: input keeps the idle timer from pausing the game.
let wiggle = true;
const player = (async () => {
  for (let x = 0; wiggle; x++) {
    await page.mouse.move(500 + (x % 40), 450).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 1500));
  }
})();
const until = async (what: string, ms: number, fn: () => Promise<boolean>) => {
  const end = Date.now() + ms;
  while (!(await fn().catch(() => false))) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
};

/** Saves the virtual passkey (with its private key) so this wallet can be reopened in a later browser. */
async function saveCredential(): Promise<void> {
  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
  const file = join(OUT, `credential-${Date.now()}.json`);
  writeFileSync(file, JSON.stringify({ base: BASE, credentials }, null, 2), { mode: 0o600 });
  chmodSync(file, 0o600);
  results.credentialFile = file;
}

/** Free CKB at an address, read from the chain. */
async function freeBalance(address: string): Promise<bigint> {
  const client = mainnet ? mainnetClient() : testnetClient();
  const { script } = await ccc.Address.fromString(address, client);
  return client.getCellsCapacity({ script, scriptType: "lock", scriptSearchMode: "exact", filter: { scriptLenRange: [0, 1], outputDataLenRange: [0, 1] } });
}

/** Cash out the channel (if open) and send all on-chain CKB to RETURN_TO, from the wallet page. */
async function recoverFunds(): Promise<void> {
  const walletAddress = String(results.depositAddress ?? "");
  await page.goto(BASE + "/wallet");
  const unlock = page.getByTestId("unlock-button");
  const channel = page.getByTestId("wallet-channel");
  await until("the wallet page", 60_000, async () => (await unlock.isVisible()) || (await channel.isVisible()));
  if (await unlock.isVisible()) await unlock.click();
  const cashOut = channel.getByRole("button", { name: "Cash out" });
  await until("the wallet to start", 120_000, async () => !(await unlock.isVisible()));
  await new Promise((r) => setTimeout(r, 5_000)); // the channel is read once the node runs
  if (await cashOut.isVisible().catch(() => false)) {
    const before = await freeBalance(walletAddress);
    await cashOut.click();
    await channel.getByRole("button", { name: "Close and cash out" }).click();
    await page.getByTestId("cash-out-started").waitFor({ timeout: 60_000 });
    results.cashOut = "started";
    log("cash out started; waiting for the closing transaction to pay the wallet");
    // The page drops the channel as soon as it starts closing; the CKB arrives with the closing transaction.
    await until("the channel's balance on chain", 900_000, async () => (await freeBalance(walletAddress)) > before);
    log(`channel closed: on-chain ${ccc.fixedPointToString(await freeBalance(walletAddress))} CKB`);
  }
  const form = page.getByTestId("withdraw");
  await until("CKB on chain to withdraw", 600_000, () => form.isVisible());
  // The page re-reads balances every 10 s: let it see everything that arrived.
  await new Promise((r) => setTimeout(r, 12_000));
  await page.getByTestId("withdraw-address").fill(RETURN_TO);
  await page.getByTestId("withdraw-start").click();
  await snap(page, "6-withdraw-confirm");
  await page.getByTestId("withdraw-confirm").click();
  await page.getByTestId("withdraw-done").waitFor({ timeout: 120_000 });
  results.withdrawTx = await page.getByTestId("withdraw-done").locator("a").getAttribute("href");
  await snap(page, "7-withdrawn");
  log(`withdrawn to ${RETURN_TO}: ${results.withdrawTx}`);
}

let ok = false;
let funded = false;
let recovered = false;
try {
  await page.goto(BASE + "/");
  await page.getByTestId(`game-card-${GAME}`).click();
  await page.getByTestId("play-button").click();
  await page.getByLabel(/18 or older/).check();
  await page.getByTestId("play-button").click();
  await page.waitForURL(new RegExp(`/play/${GAME}`));
  log(`isolated: ${await page.evaluate(() => crossOriginIsolated)}`);

  // During free minutes the wallet waits for the player's CKB: the banner offers "Add CKB".
  const banner = page.getByTestId("deposit-banner");
  const card = page.getByTestId("overlay-deposit");
  await until("the deposit banner or card", 120_000, async () => (await banner.isVisible()) || (await card.isVisible()));
  results.statusDuringFree = await page.getByTestId("status-line").textContent();
  if (await banner.isVisible()) await page.getByTestId("deposit-open").click();
  await card.waitFor();
  await snap(page, "1-deposit-protect");
  if (await page.getByTestId("deposit-address").isVisible()) throw new Error("address shown before the passkey");
  await page.getByTestId("deposit-protect-button").click();
  log("protecting the wallet with a passkey");
  const addressEl = page.getByTestId("deposit-address-text");
  await addressEl.waitFor({ timeout: 60_000 });
  const address = ((await addressEl.textContent()) ?? "").trim();
  results.depositAddress = address;
  await snap(page, "2-deposit-address");
  log(`deposit address ${address}`);
  if (mainnet !== address.startsWith("ckb1")) throw new Error("deposit address is on the wrong network");
  await saveCredential();

  funded = true;
  const fundTx = await transfer(funder, address, DEPOSIT);
  results.depositTx = fundTx;
  log(`deposited ${DEPOSIT} CKB from ${FUNDER}: ${fundTx}`);
  await until("the deposit card to close (channel opening)", 600_000, async () => !(await card.isVisible()));
  log(`deposit seen; status: ${await page.getByTestId("status-line").textContent()}`);
  const resume = page.getByTestId("resume-button");
  if (await resume.isVisible().catch(() => false)) await resume.click();

  const prompt = page.getByTestId("consent-prompt");
  await until("the minute-10 prompt", 900_000, () => prompt.isVisible());
  await snap(page, "3-consent");
  await prompt.getByTestId("approve").click();
  log("approved (the wallet already had its passkey)");
  if (DIAGNOSE_S > 0) {
    await new Promise((r) => setTimeout(r, DIAGNOSE_S * 1000));
    results.watchLines = watchLines.slice(-40);
    throw new Error(`diagnosis stop after ${DIAGNOSE_S} s of paid play`);
  }

  const celebration = page.getByTestId("celebration");
  const game = (await (await fetch(`${BASE}/api/games/${GAME}`)).json()) as { game: { minutesToOwn: number } };
  await until("ownership", game.game.minutesToOwn * MINUTE_MS * 1.3 + 600_000, () => celebration.isVisible());
  results.ownedAfterSeconds = Math.round((Date.now() - t0) / 1000);
  await snap(page, "4-owned");
  await celebration.getByTestId("mint-button").click();
  await celebration.getByTestId("mint-done").waitFor({ timeout: 300_000 });
  const explorer = await celebration.getByTestId("explorer-link").getAttribute("href");
  results.licenceExplorer = explorer;
  const licenceTx = explorer?.split("/").pop() ?? "";
  log(`licence minted: ${licenceTx}`);
  await snap(page, "5-licence");
  await celebration.getByTestId("keep-playing").click();
  await page.getByTestId("quit-button").click();
  await page.getByTestId("receipt-line").waitFor({ timeout: 30_000 });
  results.receipt = await page.getByTestId("receipt-line").textContent();

  // The mint was just sent: give it a few blocks to commit before checking it on chain.
  const client = mainnet ? mainnetClient() : testnetClient();
  let verified = await verifyLicence(client, licenceTx, { deadlineMs: 120_000 });
  for (let i = 0; !verified.ok && i < 36; i++) {
    await new Promise((r) => setTimeout(r, 5_000));
    verified = await verifyLicence(client, licenceTx, { deadlineMs: 120_000 });
  }
  results.licenceChecks = `${verified.checks.filter((c) => c.ok).length}/${verified.checks.length}`;
  log(formatVerification(verified));
  if (!verified.ok) throw new Error("the licence did not verify on chain");

  // Everything left (the channel's remainder and the on-chain change) goes back to an address the player owns.
  await recoverFunds();
  recovered = true;
  ok = true;
} catch (err) {
  log(`FAIL: ${(err as Error).message}`);
  results.error = (err as Error).message;
  await snap(page, "failure").catch(() => undefined);
  if (funded && !recovered) {
    try {
      log("recovering the wallet's CKB after the failure");
      await recoverFunds();
      recovered = true;
    } catch (e) {
      results.recoveryError = (e as Error).message;
      log(`RECOVERY FAILED: ${(e as Error).message}. The browser stays open ${HOLD_MIN} min; the passkey is saved in ${String(results.credentialFile)}.`);
      await new Promise((r) => setTimeout(r, HOLD_MIN * 60_000));
    }
  }
} finally {
  wiggle = false;
  await player;
  results.consoleErrors = errors.slice(0, 8);
  writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  await browser.close();
  log(ok ? "PASS" : "FAIL");
  process.exitCode = ok ? 0 : 1;
}
