/**
 * Hosted smoke run against the deployed site (real 60-second minutes, CKB testnet): landing -> game page -> play ->
 * free minutes while the wallet sets up -> minute-10 passkey prompt (CDP virtual passkey with PRF) ->
 * N paid minutes, each with an "arrived" tick in the receipt drawer -> quit -> receipt.
 * Usage: tsx src/harness/e2e-hosted.ts [baseUrl] [paidMinutes]   (E2E_GAME=<slug>, default cube-composer)   Screenshots in var/e2e-hosted/.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { VAR_DIR } from "../lib/paths";

const BASE = (process.argv[2] ?? "https://ownd-rose.vercel.app").replace(/\/$/, "");
const PAID = Number(process.argv[3] ?? 2);
/** E2E_GAME: the game to play (default cube-composer). */
const GAME = process.env.E2E_GAME ?? "cube-composer";
const OUT = join(VAR_DIR, "e2e-hosted");
mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);
const snap = (page: Page, name: string) => page.screenshot({ path: join(OUT, `${name}.png`) });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const errors: string[] = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 300)); });
page.on("pageerror", (e) => errors.push(`pageerror: ${String(e).slice(0, 300)}`));
const cdp = await context.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true },
});
let wiggle = true;
const player = (async () => {
  for (let x = 0; wiggle; x++) {
    await page.mouse.move(500 + (x % 40), 450).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 1500));
  }
})();

let ok = false;
try {
  await page.goto(BASE + "/");
  await page.getByTestId(`game-card-${GAME}`).click();
  await page.getByTestId("play-button").click();
  await page.getByLabel(/18 or older/).check();
  await page.getByTestId("play-button").click();
  await page.waitForURL(new RegExp(`/play/${GAME}`));
  log(`isolated: ${await page.evaluate(() => crossOriginIsolated)}`);
  let last = "";
  const prompt = page.getByTestId("consent-prompt");
  const end = Date.now() + 15 * 60_000;
  while (!(await prompt.isVisible().catch(() => false))) {
    if (Date.now() > end) throw new Error("no minute-10 prompt in 15 minutes");
    const s = (await page.getByTestId("status-line").textContent().catch(() => "")) ?? "";
    if (s !== last) log(`status: ${s}`);
    last = s;
    await new Promise((r) => setTimeout(r, 2000));
  }
  await snap(page, "consent-prompt");
  await prompt.getByTestId("approve").click();
  log("approved with passkey");
  await page.getByTestId("drawer-toggle").click();
  const arrived = page.getByTestId("arrived");
  const payEnd = Date.now() + (PAID + 3) * 60_000;
  while ((await arrived.count()) < PAID) {
    if (Date.now() > payEnd) throw new Error(`only ${await arrived.count()} of ${PAID} paid minutes arrived`);
    await new Promise((r) => setTimeout(r, 3000));
  }
  log(`${await arrived.count()} paid minutes arrived; percent ${await page.getByTestId("percent").textContent()}`);
  await snap(page, "receipt-drawer");
  ok = true;
} catch (err) {
  log(`FAIL: ${(err as Error).message}`);
  await snap(page, "failure").catch(() => undefined);
} finally {
  wiggle = false;
  await player;
  if (errors.length) log(`console errors: ${JSON.stringify(errors.slice(0, 5))}`);
  await browser.close();
  log(ok ? "PASS" : "FAIL");
  process.exitCode = ok ? 0 : 1;
}
