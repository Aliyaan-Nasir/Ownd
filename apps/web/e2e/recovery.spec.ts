import { expect, test } from "@playwright/test";
import { mockSetup, shot } from "./mock";

test.describe("a channel a cleared browser lost (mock mode)", () => {
  test("the wallet page shows the whole share, reserve included, and brings it back on one tap", async ({ page }) => {
    // The hub reports the player's whole share: a 391.43 CKB balance plus the 100 CKB opener reserve.
    await mockSetup(page, { adult: true, lostChannels: [{ channelId: "0x" + "ab".repeat(32), playerBalance: "49142857143" }] });
    await page.goto("/play/elevator-saga");
    await expect(page.getByTestId("status-line")).toContainText("Wallet ready", { timeout: 20_000 });
    await page.goto("/wallet");

    const card = page.getByTestId("lost-channels");
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card.getByRole("heading", { name: "Your earlier channel" })).toBeVisible();
    await expect(card).toContainText("491.43 CKB");
    await expect(card).toContainText("counting the 100 CKB reserve set aside when it opened");
    // The balances row counts the earlier channel as locked, next to the open channel's reserve.
    await expect(page.getByText("100 CKB reserve, 491.43 CKB in your earlier channel")).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await shot(page, "wallet-lost-channel");

    await card.getByTestId("recover-button").click();
    await expect(card.getByTestId("recovery-status")).toContainText(/491.43 CKB is on its way back to this wallet, in about [45] hours/);
    await expect(card.getByTestId("recover-button")).toHaveCount(0);
    await shot(page, "wallet-lost-channel-recovering");
  });
});
