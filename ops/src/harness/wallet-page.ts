/** Shared steps on the /wallet page for the live drills. */
import type { Page } from "playwright";

/**
 * Sends every on-chain CKB the wallet holds to `to` with the page's own withdraw form (unlocking first if the
 * passkey asks); returns the explorer link of the transaction.
 */
export async function withdrawAll(page: Page, base: string, to: string, shot: (name: string) => Promise<unknown>): Promise<string> {
  await page.goto(base + "/wallet");
  await page.getByTestId("unlock-button").click({ timeout: 30_000 }).catch(() => undefined);
  await page.getByTestId("withdraw").waitFor({ timeout: 600_000 });
  // The page re-reads balances every 10 s: let it see everything that arrived.
  await new Promise((r) => setTimeout(r, 12_000));
  await page.getByTestId("withdraw-address").fill(to);
  await page.getByTestId("withdraw-start").click();
  await shot("withdraw-confirm");
  await page.getByTestId("withdraw-confirm").click();
  await page.getByTestId("withdraw-done").waitFor({ timeout: 120_000 });
  const href = String(await page.getByTestId("withdraw-done").locator("a").getAttribute("href"));
  await shot("withdrawn");
  return href;
}
