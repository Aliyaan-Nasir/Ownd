import { expect, test, type Page } from "@playwright/test";
import { mockSetup, SCREENS } from "./mock";

/** The library, game page and licences for a guest and for an owner, at phone, tablet and desktop widths. */
const WIDTHS = [
  { w: 375, h: 812 },
  { w: 768, h: 1024 },
  { w: 1440, h: 900 },
] as const;

async function shots(page: Page, name: string): Promise<void> {
  for (const { w, h } of WIDTHS) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(350);
    await page.screenshot({ path: `${SCREENS}/${name}-${w}.png`, fullPage: true });
  }
}

test.describe("library and licences (mock mode)", () => {
  test("a guest: free-minute figures, the guest card, every game, and no wallet made on load", async ({ page }) => {
    await mockSetup(page);
    await page.goto("/library");
    await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
    await expect(page.getByTestId("game-card-elevator-saga")).toBeVisible();

    await expect(page.locator("dl > div", { hasText: "Paid so far" })).toContainText("Nothing");
    await expect(page.locator("dl > div", { hasText: "Free to start" })).toContainText("10 min");

    const guest = page.getByTestId("guest-card");
    await expect(guest.getByRole("heading", { name: "The first 10 minutes of every game are free" })).toBeVisible();
    await expect(guest).toContainText("the testnet sponsor funds it in the background: no faucet");
    await expect(guest.getByRole("link", { name: "Restore your wallet with your passkey" })).toHaveAttribute("href", "/wallet");

    const card = page.getByTestId("game-card-elevator-saga");
    await expect(card).toContainText("Own it for $3");
    await expect(card).toContainText("Not started");
    await expect(card).toContainText("licence");
    await shots(page, "library-guest");

    // Opening the library never makes a wallet or a player.
    expect(await page.evaluate(() => localStorage.getItem("ownd:player-token"))).toBeNull();

    // The whole card opens the game page: the title's link lies over the Play pill and the ring, so a click there
    // (at the pill's own coordinates, past Playwright's check that the pill itself takes it) lands on the link.
    await card.getByText("Play", { exact: true }).click({ force: true });
    await page.waitForURL("**/g/elevator-saga");
    await page.goBack();
    await card.getByRole("img", { name: "Not started" }).click({ force: true });
    await page.waitForURL("**/g/elevator-saga");
    await expect(page.getByTestId("store-headline")).toHaveText("Own it for $3");
    await expect(page.locator("#main").getByRole("link", { name: "Library" })).toHaveAttribute("href", "/library");
    // A new visitor: the adults-only question, how the wallet is made, and the restore hint.
    await expect(page.getByLabel(/18 or older/)).not.toBeChecked();
    await expect(page.getByTestId("play-fine")).toContainText("No sign-up. A testnet wallet is created in this browser when you press Play.");
    await expect(page.getByTestId("restore-hint")).toBeVisible();
    await shots(page, "game-guest");

    // The four facts stay on one line each, from phones to the widest layout.
    for (const width of [375, 768, 1000, 1100, 1200, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const values = await page.locator("dl[aria-label='Price and terms'] dt + dd").evaluateAll((els) =>
        els.map((e) => ({ text: e.textContent, lines: Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight)), overflow: e.scrollWidth > e.clientWidth })),
      );
      expect(values.map((v) => v.text)).toEqual(["$3", "10 min", "3c", "110 min"]);
      for (const v of values) expect(v, `${v.text} at ${width}`).toMatchObject({ lines: 1, overflow: false });
    }
  });

  test("a game that is not here: the not-found panel with the way back", async ({ page }) => {
    await mockSetup(page);
    await page.goto("/g/no-such-game");
    await expect(page.getByRole("heading", { name: "That game isn't here", level: 1 })).toBeVisible();
    await page.getByRole("link", { name: "Back to the library" }).click();
    await page.waitForURL("**/library");
  });

  test("licences: a guest sees none, with the way back to the library", async ({ page }) => {
    await mockSetup(page);
    await page.goto("/licences");
    const empty = page.getByTestId("licences-empty");
    await expect(empty.getByText("No licences yet")).toBeVisible();
    await shots(page, "licences-empty");
    await empty.getByRole("link", { name: /Go to the Library/ }).click();
    await page.waitForURL("**/library");
  });

  test("an owner: figures, the Owned badge, progress on the game page, and the licence with its explorer link", async ({ page }) => {
    // Cube Composer: $1, 35 paid minutes to own; the player has paid 34 already.
    await mockSetup(page, { adult: true, progress: { "cube-composer": { paidMinutes: 34, activeMinutes: 43.6 } } });
    await page.goto("/play/cube-composer");
    const celebration = page.getByTestId("celebration");
    await expect(celebration).toBeVisible({ timeout: 30_000 });
    // Owned but not minted yet: the licence row says so and points back to the game.
    const before = await page.context().newPage();
    await before.goto("/licences");
    const unminted = before.getByTestId("licence-cube-composer");
    await expect(unminted).toContainText("Not minted");
    await expect(unminted.getByRole("link", { name: "the game" })).toHaveAttribute("href", "/play/cube-composer");
    await before.close();

    await celebration.getByTestId("mint-button").click();
    await expect(celebration.getByTestId("mint-done")).toBeVisible({ timeout: 15_000 });

    await page.goto("/library");
    const card = page.getByTestId("game-card-cube-composer");
    await expect(card.getByText("Owned", { exact: true })).toBeVisible();
    await expect(card).toContainText("100% owned");
    await expect(card.getByTestId("play-cube-composer")).toHaveAttribute("href", "/play/cube-composer");
    await expect(page.getByTestId("guest-card")).toHaveCount(0);
    // The badge sits at the cover's top right (covers carry their own art at the top left), and every card's foot lines up
    // whichever button it has.
    for (const width of [1440, 768]) {
      await page.setViewportSize({ width, height: 900 });
      const badge = await card.getByText("Owned", { exact: true }).boundingBox();
      const cover = await card.locator("img").first().boundingBox();
      expect(badge!.x + badge!.width / 2).toBeGreaterThan(cover!.x + cover!.width / 2);
      const feet = await page.locator("[data-testid^=game-card-] > div:last-child").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ top: Math.round(r.top), height: Math.round(r.height) })));
      const rows = new Map<number, number[]>();
      for (const f of feet) rows.set(f.top, [...(rows.get(f.top) ?? []), f.height]);
      expect(new Set(feet.map((f) => f.height)).size, `foot heights at ${width}`).toBe(1);
      if (width === 1440) expect(rows.size, "one row of feet at 1440").toBe(1);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator("dl > div", { hasText: "Games owned" }).locator("dd").first()).toHaveText("1");
    await shots(page, "library-owner");

    await page.goto("/g/cube-composer");
    await expect(page.getByText("You own this game")).toBeVisible();
    await expect(page.getByTestId("store-headline")).toHaveCount(0);
    // An owner who already said they are 18 or older is not asked again, and is not told a wallet will be made.
    await expect(page.getByText("Yours to keep")).toBeVisible();
    await expect(page.getByTestId("play-button")).toHaveText("Play");
    await expect(page.getByLabel(/18 or older/)).toHaveCount(0);
    await expect(page.getByTestId("play-fine")).not.toContainText("No sign-up");
    await expect(page.getByTestId("restore-hint")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "See your licence" })).toHaveAttribute("href", "/licences");
    await shots(page, "game-owner");

    // A game they have not started: their wallet here pays it too.
    await page.goto("/g/elevator-saga");
    await expect(page.getByTestId("play-fine")).toContainText("Your wallet in this browser pays after the free minutes, and never more than the price.");
    await expect(page.getByLabel(/18 or older/)).toHaveCount(0);

    await page.goto("/licences");
    const row = page.getByTestId("licence-cube-composer");
    await expect(row).toContainText("Cube Composer");
    await expect(row).toContainText("Confirmed");
    await expect(row.getByTestId("licence-explorer")).toHaveAttribute("href", /^https:\/\/testnet\.explorer\.nervos\.org\/transaction\/0x[0-9a-f]{64}$/);
    await expect(row.getByRole("button", { name: "Copy hash" })).toHaveCount(2);
    await shots(page, "licences-owner");
  });
});
