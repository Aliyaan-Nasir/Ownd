import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { sampleBuild } from "../test/zipfixture";

const SCREENS = fileURLToPath(new URL("../test-results/screens/", import.meta.url));

async function shot(page: Page, name: string, fullPage = true) {
  // Top of the page, nothing focused: sticky header and aside sit where a reader first sees them.
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  await page.mouse.move(0, 0);
  await page.waitForTimeout(800); // let the ring and transitions settle
  await page.screenshot({ path: `${SCREENS}${name}.png`, fullPage });
}

async function demoSignIn(page: Page) {
  await page.goto("/dev");
  await page.getByTestId("demo-sign-in").click();
  await expect(page.getByRole("heading", { name: "Your games" })).toBeVisible();
}

test("developer landing and sign-in", async ({ page }) => {
  await page.goto("/dev");
  await expect(page.getByRole("heading", { name: /Earn from every minute/ })).toBeVisible();
  await expect(page.getByTestId("ccc-connect")).toBeVisible();
  await expect(page.getByTestId("demo-sign-in")).toBeVisible();
  await expect(page.getByTestId("pilot-dashboards").getByRole("link", { name: "Elevator Saga" })).toHaveAttribute("href", "/dev/pilot/elevator-saga");
  await shot(page, "dev-signin-1440");
  await page.setViewportSize({ width: 375, height: 812 });
  await shot(page, "dev-signin-375");
});

test("a pilot dashboard, read by anyone, names the developer rather than the reader, and states the display rate", async ({ page }) => {
  await page.goto("/dev/pilot/elevator-saga");
  await expect(page.getByTestId("dashboard-title")).toHaveText("Elevator Saga");
  await expect(page.getByText("Figures are testnet CKB, 1 CKB shown as 1 cent.")).toBeVisible();
  await expect(page.getByText("Revenue to the developer", { exact: true })).toBeVisible();
  await expect(page.getByText("Owed to the developer", { exact: true })).toBeVisible();
  await expect(page.getByText(/to you/i)).toHaveCount(0);
});

test("demo developer lists a new game: build check, live rate, payout, share link and badge", async ({ page }) => {
  await demoSignIn(page);
  await expect(page.getByText("Signed in as Ownd pilot", { exact: true })).toBeVisible();
  await expect(page.getByTestId("dev-game-elevator-saga")).toBeVisible();
  await expect(page.getByTestId("dev-game-cube-composer")).toBeVisible();
  // Minutes are written out in full on every row, never abbreviated on one and not another.
  for (const slug of ["elevator-saga", "cube-composer"])
    await expect(page.getByTestId(`dev-game-${slug}`).getByRole("cell").nth(3)).toContainText(/Minutes played\s*\d{1,3}(,\d{3})*\s*\d{1,3}(,\d{3})* paid/);
  // Minutes played and earnings come from each game's dashboard.
  await expect(page.getByTestId("dev-game-elevator-saga")).toContainText(/\$\d+\.\d\d/);
  await expect(page.getByTestId("dev-game-elevator-saga")).toContainText("paid");
  await expect(page.getByTestId("pilot-dashboards")).toBeVisible();
  await shot(page, "dev-home-1440");
  await page.setViewportSize({ width: 375, height: 812 });
  await shot(page, "dev-home-375");
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.getByTestId("new-game").click();
  await expect(page.getByRole("heading", { name: "Upload a game" })).toBeVisible();

  // Publishing an empty form points at what is missing.
  await page.getByTestId("publish").click();
  await expect(page.getByTestId("publish-error")).toContainText("Some fields need attention");
  await expect(page.getByText("Add a .zip of your build.", { exact: true })).toBeVisible();

  const zip = sampleBuild('fetch("https://fonts.googleapis.com/css?family=Inter");');
  await page.getByTestId("build-input").setInputFiles({ name: "starlight-courier.zip", mimeType: "application/zip", buffer: Buffer.from(zip) });
  const report = page.getByTestId("build-report");
  await expect(report).toContainText("Ready");
  await expect(report).toContainText("index.html");
  await expect(report).toContainText("Loads files from another site");
  await expect(report).toContainText("fonts.googleapis.com");

  // The title is guessed from the file name and the link follows it.
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Starlight Courier");
  await expect(page.getByLabel("Link", { exact: true })).toHaveValue("starlight-courier");

  await page.getByLabel("Short description").fill("Deliver letters across a sleeping city before the sun comes up.");
  await page.getByLabel("Author credit").fill("Made by Rin Calder");
  await page.getByLabel("Permission statement").fill("I am the author of this game and I list it on Ownd.");

  // The suggested rate follows the price and playthrough live.
  await expect(page.getByTestId("plan-sentence")).toHaveText("Players own it after 110 minutes: 100 paid minutes at about 3c a minute. They never pay more than $3.00.");
  // Testnet's price range, and the CKB behind the dollars (1 CKB shown as 1 cent).
  await expect(page.getByText("$1-5", { exact: true })).toBeVisible();
  await expect(page.getByTestId("plan-panel")).toContainText("$3.00 (300 CKB)");
  await page.getByLabel("Price", { exact: true }).fill("5.50");
  await expect(page.getByTestId("plan-panel")).toContainText("Price must be between $1 and $5.");
  await page.getByLabel("Price", { exact: true }).fill("2.50");
  await page.getByLabel("Typical playthrough").fill("120");
  await expect(page.getByTestId("plan-rate")).toHaveText("3.1c a minute");
  await expect(page.getByTestId("plan-sentence")).toContainText("Players own it after 90 minutes: 80 paid minutes");
  await page.getByLabel("Typical playthrough").fill("20");
  await expect(page.getByTestId("plan-panel")).toContainText("the rate must be 0.5-5c");
  await page.getByLabel("Typical playthrough").fill("120");

  // Screen: fills any screen by default; a set design size is checked against its limits.
  await expect(page.getByTestId("screen-fill")).toBeChecked();
  await page.getByTestId("screen-fixed").check();
  await page.getByTestId("screen-width").fill("200");
  await page.getByTestId("screen-height").fill("600");
  await page.getByTestId("publish").click();
  await expect(page.getByText("Width must be 320-2560 px.", { exact: true })).toBeVisible();
  await page.getByTestId("screen-width").fill("960");

  // Own node payout validates the public key.
  await page.getByTestId("payout-own").check();
  await page.getByLabel("Node public key").fill("not-a-key");
  await page.getByTestId("publish").click();
  await expect(page.getByText(/^A 33-byte compressed public key/)).toBeVisible();
  await page.getByTestId("payout-pilot").check();
  await shot(page, "dev-new-1440");

  await page.setViewportSize({ width: 375, height: 812 });
  await shot(page, "dev-new-375");
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.getByTestId("publish").click();
  await expect(page.getByTestId("publish-done")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Starlight Courier is live" })).toBeVisible();
  await expect(page.getByTestId("share-link")).toHaveText(/\/g\/starlight-courier$/);
  await expect(page.getByTestId("badge-preview").getByRole("link", { name: "Play on Ownd" })).toHaveAttribute("href", /\/g\/starlight-courier$/);
  await expect(page.getByTestId("badge-snippet")).toContainText("Play on Ownd</a>");
  await shot(page, "dev-published-1440");

  // The new game's dashboard starts empty, and the game is in the library.
  await page.getByRole("link", { name: "Open the dashboard" }).click();
  await expect(page.getByTestId("dashboard-title")).toHaveText("Starlight Courier");
  await expect(page.getByTestId("chart-dropoff")).toContainText("No plays yet");

  // The design size saved with the listing, editable without touching the price.
  const screen = page.getByTestId("screen-editor");
  await expect(screen.getByTestId("screen-fixed")).toBeChecked();
  await expect(screen.getByTestId("screen-width")).toHaveValue("960");
  await expect(screen.getByTestId("screen-height")).toHaveValue("600");
  await expect(screen.getByTestId("screen-save")).toBeDisabled();
  await screen.getByTestId("screen-height").fill("640");
  await screen.getByTestId("screen-save").click();
  await expect(screen.getByRole("status")).toContainText("Saved");
  await screen.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SCREENS}dev-screen-editor-1440.png` });
  await screen.getByTestId("screen-fill").check();
  await screen.getByTestId("screen-save").click();
  await expect(screen.getByRole("status")).toContainText("Saved");
  await expect(screen.getByTestId("screen-width")).toHaveCount(0);
  await page.goto("/library");
  await expect(page.getByTestId("game-card-starlight-courier")).toBeVisible();
});

test("dashboard of a live game: tiles, drop-off, revenue against ads, funnel by arm, arriving hashes", async ({ page }) => {
  await demoSignIn(page);
  await page.getByTestId("dev-game-elevator-saga").getByRole("link", { name: /Dashboard/ }).click();
  await expect(page.getByTestId("dashboard-title")).toHaveText("Elevator Saga");
  await expect(page.getByText("Developer nodes run by Ownd for the pilot")).toBeVisible();
  await expect(page.getByTestId("tile-minutes")).toHaveText(/^\d{1,3}(,\d{3})*$/);
  await expect(page.getByText("Revenue to you", { exact: true })).toBeVisible();
  await expect(page.getByTestId("tile-revenue")).toContainText("$");

  const dropOff = page.getByTestId("chart-dropoff");
  await expect(dropOff.getByRole("img")).toBeVisible();
  await expect(dropOff).toContainText("Free minutes end");
  await expect(dropOff).toContainText("Owned at 110 min");
  await dropOff.locator("svg").scrollIntoViewIfNeeded();
  const box = await dropOff.locator("svg").boundingBox();
  if (box) await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.5);
  await expect(dropOff.getByRole("status")).toContainText("still playing");

  await expect(page.getByTestId("chart-revenue")).toContainText("Ads, typical");
  const funnel = page.getByTestId("chart-funnel");
  await expect(funnel).toContainText("Own it for $3");
  await expect(funnel).toContainText("3c per minute, capped at $3");
  await funnel.getByRole("button", { name: "Table" }).click();
  await expect(funnel.getByRole("table")).toContainText("First paid minute");
  await funnel.getByRole("button", { name: "Chart" }).click();

  const payments = page.getByTestId("recent-payments");
  await expect(payments.getByText("Arrived").first()).toBeVisible();
  await page.mouse.move(0, 0);
  await shot(page, "dev-dashboard-1440");
  await page.setViewportSize({ width: 375, height: 812 });
  await shot(page, "dev-dashboard-375");
});

test("price and length: its own page for a game, with the live rate, saved for new players", async ({ page }) => {
  await demoSignIn(page);
  await page.getByTestId("dev-game-cube-composer").getByRole("link", { name: /Dashboard/ }).click();
  await expect(page.getByTestId("dashboard-title")).toHaveText("Cube Composer");
  await page.getByRole("navigation", { name: "Game pages" }).getByRole("link", { name: "Price and length" }).click();
  await expect(page).toHaveURL(/\/dev\/games\/[^/]+\/price$/);
  await expect(page.getByRole("link", { name: "Price and length" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("plan-panel")).toContainText("With this price");

  await page.getByLabel("Price", { exact: true }).fill("2.00");
  await page.getByLabel("Typical playthrough").fill("120");
  await expect(page.getByTestId("plan-sentence")).toContainText("Players own it after 90 minutes");
  await page.getByLabel("Typical playthrough").fill("5");
  await expect(page.getByTestId("price-save")).toBeDisabled();
  await page.getByLabel("Typical playthrough").fill("120");
  await page.getByTestId("price-save").click();
  await expect(page.getByRole("status")).toContainText("Saved. New players see the new price now.");
  await expect(page.getByText("owned after 90 min")).toBeVisible();
  await shot(page, "dev-price-1440");
  await page.setViewportSize({ width: 375, height: 812 });
  await shot(page, "dev-price-375");
});
