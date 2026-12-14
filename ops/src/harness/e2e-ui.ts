/**
 * Live UI end-to-end run on CKB testnet: the real web app (e2e stack, 3-second minutes), the real
 * fiber-js wallet, a CDP virtual passkey with PRF, the real API, game host, hub and developer nodes.
 *   landing -> game page -> adult check -> play -> free minutes while the wallet sets up -> minute-10
 *   prompt -> passkey -> paid minutes (ring and drawer) -> ownership -> mint the Spore licence ->
 *   "Owned - no meter" -> a second developer's game on the same channel -> quit -> receipt.
 * Requires: `pnpm ops src/svc.ts start e2e-api e2e-gamehost e2e-web`. Screenshots in var/e2e-ui/.
 * Usage: tsx src/harness/e2e-ui.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { PORTS } from "../lib/ports";
import { VAR_DIR } from "../lib/paths";

const BASE = `http://localhost:${PORTS.e2eWeb}`;
const OUT = join(VAR_DIR, "e2e-ui");
mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const results: Record<string, unknown> = {};
let shot = 0;
const snap = async (page: Page, name: string) => {
  const file = join(OUT, `${String(++shot).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path: file });
  log(`screenshot ${file}`);
};

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const consoleErrors: string[] = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 300)); });
page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${String(e).slice(0, 300)}`));
const cdp = await context.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true },
});

// Keep "playing": move the mouse over the game frame so the shim reports input.
let wiggle = true;
const player = (async () => {
  let x = 0;
  while (wiggle) {
    await page.mouse.move(500 + (x++ % 40), 450).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 1500));
  }
})();

const status = () => page.getByTestId("status-line").textContent().catch(() => "");
async function waitStatus(re: RegExp, timeoutMs: number, label: string): Promise<void> {
  const end = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < end) {
    const s = (await status()) ?? "";
    if (s !== last) log(`status: ${s}`);
    last = s;
    if (re.test(s)) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`timed out waiting for ${label}; last status "${last}"`);
}

try {
  await page.goto(BASE + "/");
  await page.getByTestId("game-card-cube-composer").waitFor();
  await snap(page, "landing");
  await page.getByTestId("game-card-cube-composer").click();
  await page.getByRole("heading", { name: "Cube Composer" }).waitFor();
  await snap(page, "game-page");
  await page.getByTestId("play-button").click();
  await page.getByLabel(/18 or older/).check();
  await page.getByTestId("play-button").click();
  await page.waitForURL(/\/play\/cube-composer/);
  const tPlay = Date.now();
  await page.waitForTimeout(4000);
  await snap(page, "play-free-minutes");
  results.firstStatus = await status();

  // The minute-10 prompt appears at the free-minute boundary (30 s of 3-second minutes).
  const prompt = page.getByTestId("consent-prompt");
  await prompt.waitFor({ timeout: 180_000 });
  results.secondsToPrompt = (Date.now() - tPlay) / 1000;
  results.percentAtPrompt = await page.getByTestId("percent").textContent();
  await snap(page, "consent-prompt");
  await prompt.getByTestId("budget-300").click().catch(() => log("no budget-300 preset"));
  await prompt.getByTestId("approve").click();
  log("approved with passkey");

  // The ring fills on each payment-success callback; wait until the game is owned.
  const celebration = page.getByTestId("celebration");
  let drawerShot = false;
  const end = Date.now() + 600_000;
  while (!(await celebration.isVisible().catch(() => false))) {
    if (Date.now() > end) throw new Error("did not reach ownership in 10 minutes");
    const pct = await page.getByTestId("percent").textContent().catch(() => "?");
    if (!drawerShot && /^([3-9]\d)%$/.test(pct ?? "")) {
      await page.getByTestId("drawer-toggle").click();
      await page.getByTestId("receipt-drawer").waitFor();
      await page.waitForTimeout(1500);
      await snap(page, "receipt-drawer");
      results.drawerRows = await page.getByTestId("receipt-row").count();
      results.arrivedTicks = await page.getByTestId("arrived").count();
      await page.getByTestId("drawer-toggle").click();
      drawerShot = true;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  results.secondsToOwnership = (Date.now() - tPlay) / 1000;
  await snap(page, "celebration");
  await celebration.getByTestId("mint-button").click();
  await celebration.getByTestId("mint-done").waitFor({ timeout: 240_000 });
  results.explorerLink = await celebration.getByTestId("explorer-link").getAttribute("href");
  await snap(page, "licence-minted");
  await celebration.getByTestId("keep-playing").click();
  await waitStatus(/Owned - no meter/, 30_000, "owned status");
  await snap(page, "owned");

  // A second developer's game over the same wallet channel.
  await page.goto(BASE + "/play/elevator-saga");
  const tSecond = Date.now();
  // A new page starts with the passkey-protected wallet locked: one passkey tap unlocks it.
  const unlock = page.getByTestId("unlock-button");
  const prompt2 = page.getByTestId("consent-prompt");
  const end2 = Date.now() + 300_000;
  while (Date.now() < end2) {
    if (await unlock.isVisible().catch(() => false)) {
      await snap(page, "second-game-unlock");
      await unlock.click();
      log("unlocked the wallet with the passkey");
      results.unlockedOnSecondGame = true;
    }
    if (await prompt2.isVisible().catch(() => false)) {
      await prompt2.getByTestId("approve").click();
      log("approved the second game");
    }
    const n = Number(((await page.getByTestId("drawer-toggle").textContent().catch(() => "0")) ?? "0").replace(/\D/g, "") || "0");
    if (n >= 3) break;
    await new Promise((r) => setTimeout(r, 1500));
  }
  results.secondGameSecondsToThreePaid = (Date.now() - tSecond) / 1000;
  await snap(page, "second-game-paying");
  await page.getByTestId("quit-button").click();
  const receipt = page.getByTestId("receipt-line");
  await receipt.waitFor({ timeout: 30_000 });
  results.secondGameReceipt = await receipt.textContent();
  await snap(page, "session-receipt");
  results.pass = !!results.explorerLink && !!results.secondGameReceipt;
} catch (e) {
  results.error = (e as Error).message;
  log(`ERROR ${(e as Error).message}`);
  await snap(page, "error").catch(() => undefined);
} finally {
  wiggle = false;
  await player;
  results.consoleErrors = consoleErrors.slice(0, 20);
  await browser.close();
}
console.log(JSON.stringify(results, null, 2));
writeFileSync(join(OUT, "result.json"), JSON.stringify(results, null, 2));
process.exit(results.pass ? 0 : 1);
