import { expect, test } from "@playwright/test";
import { mockSetup } from "./mock";

/** Every page runs under the nonce CSP without a single violation; only /play and /wallet are cross-origin isolated. */
const PAGES = ["/", "/library", "/licences", "/settings", "/g/elevator-saga", "/about", "/dev", "/dev/new", "/wallet", "/play/elevator-saga", "/no-such-page"];

test("every page carries the nonce CSP and loads its scripts, fonts and images without a violation", async ({ page }) => {
  await mockSetup(page, { adult: true });
  await page.addInitScript(() => {
    const w = window as unknown as { __cspViolations: string[] };
    w.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => w.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const consoleCsp: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy/i.test(m.text())) consoleCsp.push(`${page.url()}: ${m.text()}`);
  });
  for (const path of PAGES) {
    const res = await page.goto(path);
    const h = res?.headers() ?? {};
    expect(h["content-security-policy"], path).toMatch(/script-src 'self' 'nonce-/);
    const isolated = path === "/wallet" || path.startsWith("/play/");
    expect(h["cross-origin-opener-policy"], path).toBe(isolated ? "same-origin" : undefined);
    expect(h["cross-origin-embedder-policy"], path).toBe(isolated ? "require-corp" : undefined);
    // Hydrated: client components rendered (scripts ran) and the self-hosted fonts loaded.
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => document.fonts.status), path).toBe("loaded");
    expect(await page.evaluate(() => [...document.fonts].some((f) => f.status === "loaded")), path).toBe(true);
    const violations = await page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations);
    expect(violations, path).toEqual([]);
  }
  // The landing's structured data is in the page and, being a data block, raised no violation above.
  await page.goto("/");
  const ld = JSON.parse((await page.locator('script[type="application/ld+json"]').textContent()) ?? "{}") as { "@graph": Array<{ "@type": string }> };
  expect(ld["@graph"][0]?.["@type"]).toBe("WebApplication");
  await page.goto("/library");
  await expect(page.getByTestId("game-card-elevator-saga")).toBeVisible(); // rendered by the client from the API
  const covers = await page.locator("img").evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).naturalWidth));
  expect(covers.length).toBeGreaterThan(0);
  expect(covers.every((w) => w > 0)).toBe(true);
  await page.goto("/dev");
  await expect(page.getByTestId("ccc-connect")).toBeVisible(); // the CCC connector loaded under the policy
  await page.getByTestId("ccc-connect").click();
  await page.waitForTimeout(1_000);
  expect(await page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations)).toEqual([]);
  expect(consoleCsp).toEqual([]);
});
