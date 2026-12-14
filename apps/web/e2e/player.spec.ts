import { expect, test } from "@playwright/test";
import { mockSetup, shot } from "./mock";

test.describe("player journey (mock mode)", () => {
  test("library -> game page -> free minutes -> consent -> paid minutes -> drawer -> quit -> exit questions", async ({ page }) => {
    await mockSetup(page);
    // Record every status-line text from the first paint, so transient states can be asserted without races.
    await page.addInitScript(() => {
      const w = window as unknown as { __statuses: string[] };
      w.__statuses = [];
      const record = () => {
        const t = document.querySelector("[data-testid=status-line]")?.textContent;
        if (t && w.__statuses.at(-1) !== t) w.__statuses.push(t);
      };
      new MutationObserver(record).observe(document, { subtree: true, childList: true, characterData: true });
    });
    await page.goto("/library");
    await expect(page.getByTestId("game-card-elevator-saga")).toBeVisible();
    await shot(page, "library-1440");
    await page.getByTestId("game-card-elevator-saga").click();

    await expect(page.getByRole("heading", { name: "Elevator Saga" })).toBeVisible();
    await expect(page.getByTestId("store-headline")).toHaveText("Own it for $3");
    await expect(page.getByText("Not endorsed by the author")).toHaveCount(0);
    await expect(page.getByText(/You own it after about 2 hours of play/)).toBeVisible();
    await shot(page, "game-1440");

    // Play needs the adults-only confirmation.
    await page.getByTestId("play-button").click();
    await expect(page.getByText("Please confirm you're 18 or older to play.")).toBeVisible();
    await page.getByLabel(/18 or older/).check();
    await page.getByTestId("play-button").click();

    // The play page is cross-origin isolated (full document load) and the game runs on its own origin.
    await page.waitForURL("**/play/elevator-saga");
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
    const frame = page.frameLocator("[data-testid=game-frame]");
    await expect(frame.getByText(/Stand-in for Elevator Saga/)).toBeVisible();

    const status = page.getByTestId("status-line");
    await expect(status).toContainText("Wallet ready");
    // The setup status is transient (the mock wallet is fast), so assert it from the recorded history.
    const seen = await page.evaluate(() => (window as unknown as { __statuses?: string[] }).__statuses ?? []);
    expect(seen.some((t) => t.includes("Free for 10 minutes - setting up your wallet"))).toBe(true);
    await shot(page, "play-free-1440");

    // Ten accelerated free minutes, then the minute-10 prompt over the paused game.
    const prompt = page.getByTestId("consent-prompt");
    await expect(prompt).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("percent")).toHaveText("9%");
    await expect(prompt.getByText("Keep playing - pay as you go?")).toBeVisible();
    await expect(prompt.getByText("Never more than $3")).toBeVisible();
    await expect(prompt.getByText("3c a minute")).toBeVisible();
    await shot(page, "play-consent-1440");
    await prompt.getByTestId("budget-300").click();
    await prompt.getByTestId("approve").click();
    await expect(prompt).toBeHidden();

    // Paid minutes: the ring moves only on the page's own payment success.
    await expect(page.getByTestId("percent")).toHaveText("10%", { timeout: 15_000 });
    await expect(status).toContainText(/Paying as you go|Paying for the next minute/);
    await expect(page.getByTestId("drawer-toggle")).toContainText("3", { timeout: 30_000 });

    // Receipt drawer: index, CKB and dollars, fee, short hash, arrived tick, totals and the cap.
    await page.getByTestId("drawer-toggle").click();
    const drawer = page.getByTestId("receipt-drawer");
    await expect(drawer).toBeVisible();
    await expect(drawer.getByTestId("receipt-row").first()).toContainText(/Minute 1\d/);
    await expect(drawer.getByTestId("receipt-row").first()).toContainText("3 CKB");
    await expect(drawer.getByTestId("arrived").first()).toBeVisible({ timeout: 10_000 });
    await expect(drawer.getByText("Never more than $3")).toBeVisible();
    await expect(drawer.getByText(/fee 0\.3 CKB/).first()).toBeVisible();
    await shot(page, "play-drawer-1440");
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();

    // Pause and resume.
    await page.getByTestId("pause-button").click();
    await expect(page.getByTestId("overlay-user")).toBeVisible();
    await shot(page, "play-paused-1440");
    await page.getByTestId("resume-button").click();
    await expect(page.getByTestId("overlay-user")).toBeHidden();

    // Quit: the session receipt and the two exit questions.
    await page.getByTestId("quit-button").click();
    const receipt = page.getByTestId("receipt-line");
    await expect(receipt).toBeVisible();
    await expect(receipt).toHaveText(/^\d+ min played, \d+ paid, \d+c, \d+% owned, never more than \$3$/);
    // An ended session offers no Resume.
    await expect(page.getByTestId("pause-button")).toHaveAccessibleName("Pause");
    await expect(page.getByTestId("pause-button")).toBeDisabled();
    // The five rating buttons keep their gaps on the narrowest phones.
    for (const width of [375, 320]) {
      await page.setViewportSize({ width, height: 812 });
      const boxes = await page.locator("[data-testid^=stress-]").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ left: r.left, right: r.right })));
      expect(boxes).toHaveLength(5);
      for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.left - boxes[i - 1]!.right, `gap after button ${i} at ${width}`).toBeGreaterThanOrEqual(6);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId("stress-4").click();
    await page.getByTestId("fair-input").fill("2");
    await shot(page, "play-receipt-1440");
    await page.getByTestId("exit-submit").click();
    await expect(page.getByTestId("exit-thanks")).toBeVisible();
  });

  test("reaching the price: one celebration, the player's wallet mints the licence, then Owned", async ({ page }) => {
    // Cube Composer: $1, 35 paid minutes to own; the player has paid 34 already.
    await mockSetup(page, { adult: true, progress: { "cube-composer": { paidMinutes: 34, activeMinutes: 43.6 } } });
    await page.goto("/play/cube-composer");
    const celebration = page.getByTestId("celebration");
    await expect(celebration).toBeVisible({ timeout: 30_000 });
    await expect(celebration.getByText("You own Cube Composer")).toBeVisible();
    await shot(page, "play-celebration-1440");
    await celebration.getByTestId("mint-button").click();
    await expect(celebration.getByTestId("mint-done")).toBeVisible({ timeout: 15_000 });
    const explorer = celebration.getByTestId("explorer-link");
    await expect(explorer).toHaveAttribute("href", /^https:\/\/testnet\.explorer\.nervos\.org\/transaction\/0x[0-9a-f]{64}$/);
    await shot(page, "play-minted-1440");
    await celebration.getByTestId("keep-playing").click();
    await expect(page.getByTestId("ownership")).toContainText("Owned");
    await expect(page.getByTestId("status-line")).toContainText("Owned - no meter");

    // A returning owner: no meter, no second celebration.
    await page.reload();
    await expect(page.getByTestId("ownership")).toContainText("Owned");
    await expect(page.getByTestId("status-line")).toContainText("Owned - no meter");
    await page.waitForTimeout(1_500);
    await expect(page.getByTestId("celebration")).toBeHidden();
  });

  test("two tabs: the second offers to take over, and the first hands the wallet over", async ({ page, context }) => {
    await mockSetup(page, { adult: true });
    await page.goto("/play/elevator-saga");
    await expect(page.getByTestId("status-line")).toContainText("Wallet ready", { timeout: 20_000 });

    const second = await context.newPage();
    await second.goto("/play/elevator-saga");
    await expect(second.getByTestId("overlay-other-tab")).toBeVisible();
    await expect(second.getByRole("heading", { name: "Open in another tab" })).toBeVisible();
    await second.getByTestId("take-over").click();
    await expect(page.getByTestId("overlay-other-tab")).toBeVisible({ timeout: 20_000 });
    await expect(second.getByTestId("status-line")).toContainText(/Wallet ready|setting up your wallet/, { timeout: 20_000 });
    await expect(second.getByTestId("overlay-other-tab")).toBeHidden();

    // The wallet page hands over to a game tab too.
    const wallet = await context.newPage();
    await wallet.goto("/wallet");
    await expect(wallet.getByText(/open in another tab/i)).toBeVisible();
    await second.close();
    await wallet.reload();
    await expect(wallet.getByTestId("wallet-channel")).toBeVisible();
    await expect(wallet.getByText(/open in another tab/i)).toBeHidden();
    const third = await context.newPage();
    await third.goto("/play/elevator-saga");
    await third.getByTestId("take-over").click();
    await expect(wallet.getByText(/open in another tab/i)).toBeVisible({ timeout: 20_000 });
    await expect(third.getByTestId("status-line")).toContainText(/Wallet ready|setting up your wallet|Free for/, { timeout: 20_000 });
  });

  test("a lost connection pauses at the boundary and recovers without paying twice", async ({ page }) => {
    await mockSetup(page, { adult: true, progress: { "elevator-saga": { paidMinutes: 3, activeMinutes: 13.2 } } });
    await page.goto("/play/elevator-saga");
    await expect(page.getByTestId("status-line")).toContainText(/Paying as you go|Paying for the next minute/, { timeout: 20_000 });
    await page.evaluate(() => (window as unknown as { __owndWallet: { setLink(up: boolean): void } }).__owndWallet.setLink(false));
    await expect(page.getByTestId("overlay-connection")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "Connection lost - paused, you're not paying" })).toBeVisible();
    await page.evaluate(() => (window as unknown as { __owndWallet: { setLink(up: boolean): void } }).__owndWallet.setLink(true));
    await expect(page.getByTestId("overlay-connection")).toBeHidden({ timeout: 20_000 });
    const hashes = await page.evaluate(() => (window as unknown as { __owndWallet: { payCalls: { paymentHash: string }[] } }).__owndWallet.payCalls.map((p) => p.paymentHash));
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  test("phone check with mock data: the hub check is not run or counted, and a failure reads in plain words first", async ({ page }) => {
    // Web Locks is optional: without it the wallet still runs, so the verdict stays ready.
    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "locks", { get: () => undefined, configurable: true }));
    await page.goto("/play/diagnostics");
    const verdict = page.getByTestId("check-verdict");
    await expect(verdict).toBeVisible({ timeout: 60_000 });
    await expect(verdict).not.toHaveAttribute("data-verdict", "blocked");
    await expect(verdict).toContainText("the hub check needs a real deployment");
    await expect(page.getByTestId("check-hub-skipped")).toContainText("Not run with mock data");
    const steps = page.getByTestId("check-steps");
    await expect(steps).not.toContainText("failed to parse");
    const locks = steps.locator("li", { hasText: "Web Locks" });
    await expect(locks.getByText("This browser cannot keep two tabs from running one wallet.")).toBeVisible();
    await expect(locks).toContainText("missing (two tabs could run one wallet)");
  });
});
