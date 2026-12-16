import { expect, test, type Page } from "@playwright/test";
import { mockSetup, shot } from "./mock";

/**
 * Screenshots of every player-facing screen at desktop and phone sizes, for review by eye
 * (saved under test-results/screens/). Each state is reached quickly with seeded mock progress.
 */
const SIZES = [
  { w: 1440, h: 900 },
  { w: 375, h: 812 },
] as const;

type Wallet = { setLink(up: boolean): void };
const wallet = (page: Page) => page.evaluate(() => (window as unknown as { __owndWallet: Wallet }).__owndWallet.setLink(false));

for (const { w, h } of SIZES) {
  test.describe(`screens at ${w}x${h}`, () => {
    test.use({ viewport: { width: w, height: h } });

    test("library, game page, about, not found", async ({ page }) => {
      await mockSetup(page);
      await page.goto("/library");
      await expect(page.getByTestId("game-card-elevator-saga")).toBeVisible();
      await expect(page.getByTestId("guest-card")).toBeVisible();
      await shot(page, `library-${w}`);
      await page.screenshot({ path: `test-results/screens/library-full-${w}.png`, fullPage: true });
      await page.goto("/g/elevator-saga");
      await expect(page.getByTestId("store-headline")).toBeVisible();
      await shot(page, `game-${w}`);
      await page.screenshot({ path: `test-results/screens/game-full-${w}.png`, fullPage: true });
      await page.goto("/about");
      await expect(page.getByRole("heading", { name: "Who controls the money" })).toBeVisible();
      await page.screenshot({ path: `test-results/screens/about-full-${w}.png`, fullPage: true });
      await page.goto("/g/no-such-game");
      await expect(page.getByText("That game isn't here")).toBeVisible();
      await shot(page, `game-missing-${w}`);
    });

    test("play: free minutes, prompt, paying, drawer, pause, receipt", async ({ page }) => {
      await mockSetup(page, { adult: true, progress: { "elevator-saga": { activeMinutes: 9.6 } } });
      await page.goto("/play/elevator-saga");
      await expect(page.getByTestId("status-line")).toContainText(/setting up your wallet|Wallet ready/);
      await shot(page, `play-free-${w}`);
      await expect(page.getByTestId("consent-prompt")).toBeVisible({ timeout: 30_000 });
      await shot(page, `play-consent-${w}`);
      await page.getByTestId("approve").click();
      await expect(page.getByTestId("drawer-toggle")).toContainText("2", { timeout: 30_000 });
      await shot(page, `play-paying-${w}`);
      await page.getByTestId("drawer-toggle").click();
      await expect(page.getByTestId("arrived").first()).toBeVisible({ timeout: 10_000 });
      await shot(page, `play-drawer-${w}`);
      await page.keyboard.press("Escape");
      await page.getByTestId("pause-button").click();
      await expect(page.getByTestId("overlay-user")).toBeVisible();
      await shot(page, `play-paused-${w}`);
      await page.getByTestId("resume-button").click();
      await page.getByTestId("quit-button").click();
      await expect(page.getByTestId("receipt-line")).toBeVisible();
      await shot(page, `play-receipt-${w}`);
      await page.screenshot({ path: `test-results/screens/play-receipt-full-${w}.png`, fullPage: true });

      // The wallet page after playing: channel, balances, budget, games in progress.
      // The passkey now protects the keys, so a new page starts locked.
      await page.goto("/wallet");
      await expect(page.getByTestId("wallet-channel")).toBeVisible();
      await expect(page.getByTestId("unlock-button")).toBeVisible();
      await shot(page, `wallet-locked-${w}`);
      await page.getByTestId("unlock-button").click();
      await expect(page.getByTestId("wallet-channel")).toContainText("Open", { timeout: 10_000 });
      // The reserve is named, and cashing out counts it: what comes back is the balance plus the reserve.
      const channel = page.getByTestId("wallet-channel");
      await expect(channel).toContainText("of it is a reserve set aside when the channel opened; it comes back to you when the channel closes");
      // Balances in one row: the open channel keeps its 100 CKB reserve locked.
      const balances = page.getByRole("definition").filter({ hasText: "100 CKB reserve" });
      await expect(balances).toBeVisible();
      await shot(page, `wallet-${w}`);
      await channel.getByRole("button", { name: "Cash out" }).click();
      await expect(channel).toContainText("That is the balance plus the 100 CKB reserve, minus a small network fee.");
      const send = Number(/send ([\d,.]+) CKB back/.exec((await channel.innerText()).replace(/\n/g, " "))?.[1]?.replace(/,/g, ""));
      const spendable = Number(/([\d,.]+) CKB spendable/.exec(await channel.innerText())?.[1]?.replace(/,/g, ""));
      expect(send).toBeCloseTo(spendable + 100, 2);
      await shot(page, `wallet-cash-out-${w}`);
      await channel.getByRole("button", { name: "Keep it open" }).click();
      await page.screenshot({ path: `test-results/screens/wallet-full-${w}.png`, fullPage: true });

      // The budget lives in Settings; the wallet shows today's use and links there.
      await page.getByRole("link", { name: "Change it in Settings" }).click();
      await page.waitForURL("**/settings");
      const budget = page.getByTestId("settings-budget");
      await budget.getByRole("radio", { name: "$3" }).click();
      await expect(budget.getByRole("radio", { name: "$3" })).toHaveAttribute("aria-checked", "true");
      await expect(page.getByTestId("settings-protection")).toContainText("Protected");
      await shot(page, `settings-${w}`);
      await page.getByTestId("settings-protection").getByRole("link", { name: "Open the wallet" }).click();
      await page.waitForURL("**/wallet");
      await expect(page.getByText(/of \$3\.00 used today/)).toBeVisible();
    });

    test("play: lost connection and the daily budget", async ({ page }) => {
      await mockSetup(page, { adult: true, dailyBudgetCents: 3, progress: { "elevator-saga": { paidMinutes: 1, activeMinutes: 10.6 } } });
      await page.goto("/play/elevator-saga");
      await expect(page.getByTestId("overlay-budget")).toBeVisible({ timeout: 30_000 });
      await shot(page, `play-budget-${w}`);
      await page.getByTestId("raise-300").click();
      await expect(page.getByTestId("overlay-budget")).toBeHidden({ timeout: 15_000 });
      await wallet(page);
      await expect(page.getByTestId("overlay-connection")).toBeVisible({ timeout: 15_000 });
      await shot(page, `play-connection-${w}`);
    });

    test("play: ownership celebration and licence", async ({ page }) => {
      await mockSetup(page, { adult: true, progress: { "cube-composer": { paidMinutes: 34, activeMinutes: 43.6 } } });
      await page.goto("/play/cube-composer");
      await expect(page.getByTestId("celebration")).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(1_200); // let the one-time burst finish
      await shot(page, `play-celebration-${w}`);
      await page.getByTestId("mint-button").click();
      await expect(page.getByTestId("mint-done")).toBeVisible({ timeout: 15_000 });
      await shot(page, `play-minted-${w}`);
      await page.getByTestId("keep-playing").click();
      await shot(page, `play-owned-${w}`);
      await page.goto("/wallet");
      await expect(page.getByTestId("wallet-licences")).toContainText("Cube Composer");
      await shot(page, `wallet-owned-${w}`);
    });

    test("wallet and settings before any play", async ({ page }) => {
      await mockSetup(page);
      await page.goto("/wallet");
      await expect(page.getByTestId("wallet-empty")).toBeVisible();
      await shot(page, `wallet-empty-${w}`);
      await page.goto("/settings");
      await expect(page.getByTestId("settings-budget-guest")).toContainText("You choose a budget the first time a game asks to pay");
      await expect(page.getByTestId("budget-presets")).toHaveCount(0);
      await expect(page.getByTestId("settings-network")).toContainText("1 CKB shown as 1 cent");
      await expect(page.getByTestId("settings-protection")).toContainText("No wallet in this browser");
      await shot(page, `settings-guest-${w}`);
    });
  });
}
