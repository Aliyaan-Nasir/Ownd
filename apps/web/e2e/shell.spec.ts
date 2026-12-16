import { expect, test } from "@playwright/test";
import { mockSetup, shot } from "./mock";

/** The app frame (sidebar and its icon rail, search over games and pages, the phone bar) and the testnet ways in. */
test.describe("app shell (mock mode)", () => {
  test("the sidebar collapses to an icon rail and stays that way on the next page", async ({ page }) => {
    await mockSetup(page);
    await page.goto("/library");
    const sidebar = page.getByRole("complementary", { name: "App" });
    await expect(sidebar.getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");
    const wide = (await sidebar.boundingBox())!.width;
    await sidebar.getByRole("button", { name: "Collapse the menu" }).click();
    await expect(sidebar.getByRole("button", { name: "Expand the menu" })).toBeVisible();
    await expect.poll(async () => (await sidebar.boundingBox())!.width).toBeLessThan(wide / 2);
    await shot(page, "shell-rail-1440");
    await page.goto("/licences");
    await expect(page.getByRole("complementary", { name: "App" }).getByRole("button", { name: "Expand the menu" })).toBeVisible();
    // Every item keeps its name for a tooltip and assistive tech while only its icon shows.
    await expect(page.getByRole("complementary", { name: "App" }).getByRole("link", { name: "Licences" })).toHaveAttribute("title", "Licences");
    await page.getByRole("complementary", { name: "App" }).getByRole("button", { name: "Expand the menu" }).click();
    await expect.poll(async () => (await page.getByRole("complementary", { name: "App" }).boundingBox())!.width).toBeGreaterThan(wide - 2);
  });

  test("search finds a game by its title or author and opens its page; Escape closes it", async ({ page }) => {
    await mockSetup(page);
    await page.goto("/licences");
    await page.getByRole("button", { name: "Search games and pages" }).click();
    const dialog = page.getByRole("dialog", { name: "Search games and pages" });
    await expect(dialog.getByRole("option", { name: /Cube Composer/ })).toBeVisible();
    await shot(page, "shell-search-1440");
    await dialog.getByRole("combobox").fill("wolff");
    await expect(dialog.getByRole("option")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await page.waitForURL("**/g/elevator-saga");
    await expect(page.getByTestId("store-headline")).toBeVisible();

    await page.keyboard.press("ControlOrMeta+k");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("combobox").fill("settings");
    await page.keyboard.press("Enter");
    await page.waitForURL("**/settings");
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("phones get a bottom bar of the main pages and a sheet with all of them", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await mockSetup(page);
    await page.goto("/library");
    await expect(page.getByRole("complementary", { name: "App" })).toBeHidden();
    const bar = page.getByRole("navigation", { name: "App" });
    await expect(bar.getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");
    await expect(bar.getByRole("link", { name: "Wallet" })).toHaveAttribute("href", "/wallet");
    await bar.getByRole("button", { name: "More" }).click();
    const sheet = page.getByRole("dialog", { name: "All pages" });
    await expect(sheet.getByRole("link", { name: "Upload a game" })).toHaveAttribute("href", "/dev/new");
    await shot(page, "shell-sheet-375");
    await sheet.getByRole("link", { name: "How it works" }).click();
    await page.waitForURL("**/about");
  });
});

test.describe("try it on testnet (mock mode runs as testnet)", () => {
  test("library and licences say Play needs no faucet and link to the live dashboard and a real licence", async ({ page }) => {
    await mockSetup(page);
    await page.goto("/library");
    const card = page.getByTestId("try-testnet");
    await expect(card).toContainText("Play needs no faucet: the testnet sponsor funds the wallet");
    await expect(card.getByRole("link", { name: "Live pilot dashboard" })).toHaveAttribute("href", "/dev/pilot/cube-composer");
    await expect(card.getByRole("link", { name: /A real licence on the explorer/ })).toHaveAttribute(
      "href",
      "https://testnet.explorer.nervos.org/transaction/0xb6d8b2c580d6f30c266f1f8bdc35c48f5bf608295b674effd663cd98547e885d",
    );
    await page.goto("/licences");
    await expect(page.getByTestId("licences-empty")).toBeVisible();
    await expect(page.getByTestId("try-testnet").getByRole("link", { name: "Live pilot dashboard" })).toBeVisible();
    await page.getByTestId("try-testnet").getByRole("link", { name: "Live pilot dashboard" }).click();
    await page.waitForURL("**/dev/pilot/cube-composer");
    await expect(page.getByTestId("dashboard-title")).toHaveText("Cube Composer");
  });

  test("the developer home links to a live dashboard beside sign-in", async ({ page }) => {
    await mockSetup(page);
    await page.goto("/dev");
    const live = page.getByTestId("live-dashboard-link");
    await expect(live).toContainText("See a live dashboard");
    await expect(live).toHaveAttribute("href", "/dev/pilot/cube-composer");
  });
});
