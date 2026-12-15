/**
 * Live check of play tokens on a deployed site: the real play page, the real shim inside the game frame and the real
 * API. The game asks for tokens through the SDK (`window.ownd.onPlayToken`), as a multiplayer game would; the token it
 * receives is verified offline against the key the API publishes, as a game server would.
 * Usage: tsx src/harness/play-token-live.ts [baseUrl] [apiUrl] [slug]
 */
import { chromium } from "playwright";
import { verifyPlayToken } from "@ownd/play-token";

const BASE = (process.argv[2] ?? "https://ownd-rose.vercel.app").replace(/\/$/, "");
const API = (process.argv[3] ?? "https://api.35-224-0-63.sslip.io").replace(/\/$/, "");
const SLUG = process.argv[4] ?? "cube-composer";

const key = (await (await fetch(`${API}/api/play-token/key`)).json()) as { publicKey: string; net: string; ttlMs: number };
const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
let ok = false;
try {
  await page.goto(`${BASE}/g/${SLUG}`);
  await page.getByLabel(/18 or older/).check();
  await page.getByTestId("play-button").click();
  await page.waitForURL(new RegExp(`/play/${SLUG}`));
  const frame = page.frameLocator('[data-testid="game-frame"]');
  await frame.locator("body").waitFor();
  const handle = await page.locator('[data-testid="game-frame"]').elementHandle();
  // The frame starts at about:blank and redirects to the pinned build: wait for the shim's SDK.
  let game = await handle!.contentFrame();
  for (let i = 0; i < 60; i++) {
    game = await handle!.contentFrame();
    if (game && (await game.evaluate(() => typeof (window as unknown as { ownd?: unknown }).ownd === "object").catch(() => false))) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.log(`game frame: ${game?.url()}`);
  // The game subscribes like a multiplayer client would, and waits for its first token.
  const token = await game!.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const w = window as unknown as { ownd?: { onPlayToken(cb: (t: string | null) => void): () => void } };
        if (!w.ownd) return reject(new Error("no window.ownd in the game"));
        w.ownd.onPlayToken((t) => t && resolve(t));
        setTimeout(() => reject(new Error("no play token within 60 s")), 60_000);
      }),
  );
  const result = verifyPlayToken(token, { publicKey: key.publicKey, game: SLUG, network: key.net, now: Date.now() });
  console.log(JSON.stringify({ tokenBytes: token.length, ttlMs: key.ttlMs, result }, null, 2));
  ok = result.ok;
  // A forged token is refused by the same check.
  const forged = token.slice(0, -4) + (token.endsWith("AAAA") ? "BBBB" : "AAAA");
  const bad = verifyPlayToken(forged, { publicKey: key.publicKey, game: SLUG, network: key.net, now: Date.now() });
  console.log(`forged token: ${JSON.stringify(bad)}`);
  ok = ok && !bad.ok;
  await page.getByTestId("quit-button").click();
} catch (err) {
  console.log(`FAIL: ${(err as Error).message}`);
} finally {
  await browser.close();
  console.log(ok ? "PASS" : "FAIL");
  process.exitCode = ok ? 0 : 1;
}
