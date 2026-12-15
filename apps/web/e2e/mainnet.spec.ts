import { expect, test, type Page } from "@playwright/test";
import { mockSetup, shot } from "./mock";

/**
 * The mainnet build (playwright.mainnet.config.ts): real-CKB wording and rate, the Testnet | Mainnet switch, the deposit
 * flow (passkey and backup before any address, then the player's own CKB), the admission gate, withdraw and the
 * mainnet-only limits on developer sign-in. Screenshots land in test-results/screens/mainnet-*.png.
 */
type Knobs = { deposit(ckb: number): void };
const deposit = (page: Page, ckb: number) => page.evaluate((n) => (window as unknown as { __owndWallet: Knobs }).__owndWallet.deposit(n), ckb);

test.describe("mainnet build", () => {
  test("library, game page and about speak mainnet, at the market rate, with a switch to testnet", async ({ page }) => {
    await mockSetup(page);
    await page.goto("/library");
    await expect(page.getByTestId("game-card-elevator-saga")).toBeVisible();
    const sw = page.getByRole("navigation", { name: "Network" });
    await expect(sw.getByText("Mainnet")).toHaveAttribute("aria-current", "true");
    await expect(page.getByTestId("network-switch")).toHaveAttribute("href", "https://ownd-rose.vercel.app/library");
    await expect(page.getByText("Prices settle in CKB on mainnet")).toBeVisible();
    await expect(page.getByTestId("guest-card")).toContainText("the free minutes need no CKB");
    await expect(page.getByTestId("guest-card")).toContainText("protect your wallet with a passkey and add your own CKB");
    // No "try it on testnet" card on mainnet: there is no sponsor and nothing free to try with.
    await expect(page.getByTestId("try-testnet")).toHaveCount(0);
    await shot(page, "mainnet-library");
    await page.goto("/licences");
    await expect(page.getByTestId("licences-empty")).toBeVisible();
    await expect(page.getByTestId("try-testnet")).toHaveCount(0);
    await page.goto("/g/elevator-saga");
    await expect(page.getByText(/protect it with a passkey and add your own CKB/)).toBeVisible();
    await expect(page.getByTestId("network-switch")).toHaveAttribute("href", "https://ownd-rose.vercel.app/g/elevator-saga");
    await shot(page, "mainnet-game");
    await page.goto("/about");
    await expect(page.getByRole("heading", { name: "Running on mainnet" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Running on testnet" })).toHaveCount(0);
    // The passkey comes before the deposit on mainnet, so minute 10 is one tap.
    await expect(page.getByText("One tap to approve; after that there is nothing to confirm each minute.")).toBeVisible();
    await expect(page.getByText(/One passkey approval protects your wallet;/)).toHaveCount(0);
    await expect(page.getByText("Paid a minute twice before the game is yours? Your next minute is free, automatically.")).toBeVisible();
    await page.screenshot({ path: "test-results/screens/mainnet-about-full.png", fullPage: true });
    // The landing: mainnet wording, and none of testnet's try-it-free extras (the sponsor note, the example licence).
    await page.goto("/");
    await expect(page.getByText("On Fiber Network and Nervos CKB mainnet")).toBeVisible();
    await expect(page.getByText("Prices settle in CKB on mainnet")).toBeVisible();
    await expect(page.getByTestId("testnet-note")).toHaveCount(0);
    await expect(page.locator("a[href*='testnet.explorer']")).toHaveCount(0);
    await expect(page.getByText(/testnet sponsor/i)).toHaveCount(0);
    // A minute costs a few cents on mainnet too ($1 over 35 paid minutes is 2.9c).
    await expect(page.getByText(/fraction of a cent/i)).toHaveCount(0);
    await expect(page.getByText(/pays a few cents toward the price/)).toBeVisible();
    // Mainnet's pilot dashboards are listed on the developer portal.
    await expect(page.getByRole("contentinfo").getByRole("link", { name: "Pilot dashboard" })).toHaveAttribute("href", "/dev");
  });

  test("deposit: protect first, then the address and QR; the CKB lands and play goes on to paying", async ({ page }) => {
    await mockSetup(page, { adult: true });
    await page.goto("/play/elevator-saga");
    const banner = page.getByTestId("deposit-banner");
    await expect(banner).toBeVisible();
    await expect(page.getByTestId("status-line")).toContainText("add CKB to keep playing after");
    await shot(page, "mainnet-play-banner");
    await page.getByTestId("deposit-open").click();
    const card = page.getByTestId("overlay-deposit");
    await expect(card).toBeVisible();
    await expect(page.getByTestId("deposit-address-text")).toHaveCount(0);
    await shot(page, "mainnet-deposit-protect");
    await page.getByTestId("deposit-protect-button").click();
    const address = page.getByTestId("deposit-address-text");
    await expect(address).toHaveText(/^ckb1/);
    await expect(card.getByRole("img", { name: /QR code/ })).toBeVisible();
    await expect(card).toContainText("Send at least 1,002 CKB");
    await shot(page, "mainnet-deposit-address");
    await deposit(page, 1500);
    await expect(card).toHaveCount(0);
    await expect(page.getByTestId("status-line")).toContainText(/Wallet ready|free minute/i, { timeout: 30_000 });
    await expect(page.getByTestId("consent-prompt")).toBeVisible({ timeout: 60_000 });
    await shot(page, "mainnet-consent");
    await page.getByTestId("approve").click();
    await expect(page.getByTestId("status-line")).toContainText(/Paying as you go|Paying for the next minute/, { timeout: 30_000 });
  });

  test("after the free minutes: the one approval (the passkey), then the card waits for CKB and nothing is charged", async ({ page }) => {
    await mockSetup(page, { adult: true, progress: { "elevator-saga": { activeMinutes: 9.8 } } });
    await page.goto("/play/elevator-saga");
    const prompt = page.getByTestId("consent-prompt");
    await expect(prompt).toBeVisible({ timeout: 30_000 });
    await expect(prompt).not.toContainText("of CKB");
    await shot(page, "mainnet-consent-unfunded");
    await page.getByTestId("approve").click();
    const card = page.getByTestId("overlay-deposit");
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText("Your free minutes are used up");
    await expect(page.getByTestId("deposit-close")).toHaveCount(0);
    // The approval registered the passkey and stored the backup, so the address shows at once.
    await expect(page.getByTestId("deposit-address-text")).toHaveText(/^ckb1/);
    await shot(page, "mainnet-deposit-after-free");
  });

  test("no address while new wallets are paused", async ({ page }) => {
    await mockSetup(page, { adult: true, admitting: false });
    await page.goto("/play/elevator-saga");
    await page.getByTestId("deposit-open").click();
    await expect(page.getByTestId("deposit-paused")).toBeVisible();
    await expect(page.getByTestId("deposit-protect-button")).toHaveCount(0);
    await expect(page.getByTestId("deposit-address-text")).toHaveCount(0);
    await shot(page, "mainnet-deposit-paused");
  });

  test("the wallet page sends the on-chain balance to the player's own mainnet address only", async ({ page }) => {
    await mockSetup(page, { adult: true });
    await page.goto("/play/elevator-saga");
    await page.getByTestId("deposit-open").click();
    await page.getByTestId("deposit-protect-button").click();
    await expect(page.getByTestId("deposit-address-text")).toBeVisible();
    await deposit(page, 1500);
    await expect(page.getByTestId("overlay-deposit")).toHaveCount(0);
    await page.getByTestId("quit-button").click();
    await page.goto("/wallet");
    // A passkey-protected wallet starts locked in a new page.
    await page.getByTestId("unlock-button").click();
    const form = page.getByTestId("withdraw");
    await expect(form).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("withdraw-address").fill("ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqfwtel5v6fhp5qa5aerrgdv4vr5pwc83hsm3gds4");
    await expect(form).toContainText("That is a testnet address");
    await expect(page.getByTestId("withdraw-start")).toBeDisabled();
    await page.getByTestId("withdraw-address").fill("ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqfwtel5v6fhp5qa5aerrgdv4vr5pwc83hsm3gds4");
    await page.getByTestId("withdraw-start").click();
    await shot(page, "mainnet-withdraw-confirm");
    await page.getByTestId("withdraw-confirm").click();
    await expect(page.getByTestId("withdraw-done")).toBeVisible();
    await shot(page, "mainnet-withdraw-done");

    // Settings name the network and its rate, and link to the same page on testnet.
    await page.goto("/settings");
    const network = page.getByTestId("settings-network");
    await expect(network).toContainText("Real CKB on CKB mainnet");
    await expect(network).toContainText("1 CKB = $0.00125 (2026-12-15)");
    await expect(network.getByRole("link", { name: /Go to testnet/ })).toHaveAttribute("href", "https://ownd-rose.vercel.app/settings");
    await expect(page.getByTestId("settings-protection")).toContainText("Protected");
    await shot(page, "mainnet-settings");
  });

  test("a channel a cleared browser lost: shown with the whole share, and brought back on the wallet's own signature", async ({ page }) => {
    // 791.43 CKB of balance plus the 100 CKB opener reserve, as the API reports it.
    await mockSetup(page, { adult: true, lostChannels: [{ channelId: "0x" + "cd".repeat(32), playerBalance: "89142857143" }] });
    await page.goto("/play/elevator-saga");
    await page.getByTestId("deposit-open").click();
    await page.getByTestId("deposit-protect-button").click();
    await expect(page.getByTestId("deposit-address-text")).toBeVisible();
    await deposit(page, 1500);
    await expect(page.getByTestId("overlay-deposit")).toHaveCount(0);
    await page.getByTestId("quit-button").click();
    await page.goto("/wallet");
    await page.getByTestId("unlock-button").click();

    const card = page.getByTestId("lost-channels");
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText("891.43 CKB");
    await expect(card).toContainText("counting the 100 CKB reserve set aside when it opened");
    await expect(card).toContainText("Until it is back, playing on needs a new channel, funded by a new deposit.");
    await expect(card.getByTestId("recovery-off")).toHaveCount(0);
    await card.scrollIntoViewIfNeeded();
    await shot(page, "mainnet-lost-channel");
    await card.getByTestId("recover-button").click();
    await expect(card.getByTestId("recovery-status")).toContainText(/891.43 CKB is on its way back to this wallet, in about [45] hours/);
    await shot(page, "mainnet-lost-channel-recovering");
  });

  test("developer amounts follow the market rate: price range, CKB, the price editor and revenue per 1,000 minutes", async ({ page }) => {
    await mockSetup(page);
    await page.goto("/dev");
    // $1 is 800 CKB at $0.00125; mainnet's 880 CKB cap is $1.10.
    await expect(page.getByText(/A price of \$1-1\.10 \(800-880 CKB\)\./)).toBeVisible();
    await page.getByTestId("demo-sign-in").click();
    await expect(page.getByRole("heading", { name: "Your games" })).toBeVisible();

    // A new listing starts inside the range, and the panel shows the CKB behind the dollars.
    await page.getByTestId("new-game").click();
    const price = page.getByLabel("Price", { exact: true });
    await expect(price).toHaveValue("1.10");
    await expect(page.getByText("$1-1.10 (800-880 CKB)", { exact: true })).toBeVisible();
    const plan = page.getByTestId("plan-panel");
    await expect(plan).toContainText("$1.10 (880 CKB)");
    await price.fill("1.00");
    await expect(plan).toContainText("$1.00 (800 CKB)");
    // Cube Composer's mainnet price over 35 paid minutes: 2.9c a minute, 90% to the developer.
    await page.getByLabel("Typical playthrough").fill("60");
    await expect(page.getByTestId("plan-rate")).toHaveText("2.9c a minute");
    await expect(plan).toContainText("2.6c a minute (90%)");
    await price.fill("3.00");
    await expect(plan).toContainText("Price must be between $1 and $1.10 (800-880 CKB).");
    await shot(page, "mainnet-dev-new-price");

    // The price editor reads the stored price at the market rate: Cube Composer's 100 CKB is $0.13, not $1.00.
    await page.goto("/dev");
    await page.getByTestId("dev-game-cube-composer").getByRole("link", { name: /Dashboard/ }).click();
    await expect(page.getByTestId("dashboard-title")).toHaveText("Cube Composer");

    // Revenue per 1,000 minutes: the chart, the table and the ratio all read the same dollars.
    const revenue = page.getByTestId("chart-revenue");
    const label = (await revenue.getByRole("img").getAttribute("aria-label")) ?? "";
    const chartDollars = Number(/: \$([\d.]+) on Ownd/.exec(label)?.[1]);
    expect(chartDollars).toBeGreaterThan(0);
    const ratio = (await revenue.getByText(/the top of the ads range|In the range ads pay/).textContent()) ?? "";
    await revenue.getByRole("button", { name: "Table" }).click();
    const tableDollars = Number(((await revenue.locator("table td").nth(1).textContent()) ?? "").replace(/[$,]/g, ""));
    expect(Math.abs(chartDollars - tableDollars)).toBeLessThan(0.01);
    // Against a $1-3 ads range: a ratio above the top, or "in the range".
    if (tableDollars / 3 >= 1.05) expect(ratio).toContain(`${tableDollars / 3 >= 10 ? Math.round(tableDollars / 3) : (tableDollars / 3).toFixed(1)}x`);
    else expect(ratio).toBe("In the range ads pay.");

    await page.getByRole("navigation", { name: "Game pages" }).getByRole("link", { name: "Price and length" }).click();
    await expect(price).toHaveValue("0.13");
    await expect(page.getByText("$1-1.10 (800-880 CKB)", { exact: true })).toBeVisible();
    await expect(page.getByTestId("price-save")).toBeDisabled();
    await price.fill("1.00");
    await page.getByTestId("price-save").click();
    await expect(page.getByRole("status")).toContainText("Saved. New players see the new price now.");
    await page.reload();
    await expect(price).toHaveValue("1.00");
    await expect(page.getByTestId("plan-panel")).toContainText("$1.00 (800 CKB)");
    await shot(page, "mainnet-dev-price");
  });

  test("developers sign in with a wallet only (no key kept in the browser on mainnet)", async ({ page }) => {
    await mockSetup(page);
    await page.goto("/dev");
    await expect(page.getByRole("heading", { name: /Earn from every minute/ })).toBeVisible();
    await expect(page.getByTestId("ccc-connect")).toBeVisible();
    await expect(page.getByTestId("browser-key-sign-in")).toHaveCount(0);
    // The testnet ways in (a live dashboard beside sign-in, the one-click browser key) are testnet only.
    await expect(page.getByTestId("live-dashboard-link")).toHaveCount(0);
    await expect(page.getByTestId("browser-key-note")).toHaveCount(0);
    // A pilot dashboard speaks real CKB on mainnet.
    await page.getByTestId("pilot-dashboards").getByRole("link", { name: "Elevator Saga" }).click();
    await expect(page.getByTestId("dashboard-title")).toHaveText("Elevator Saga");
    await expect(page.getByText(/Figures are CKB, shown in dollars at 1 CKB = \$0.00125/)).toBeVisible();
  });
});
