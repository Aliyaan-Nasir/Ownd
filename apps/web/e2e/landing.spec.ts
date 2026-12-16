import { expect, test } from "@playwright/test";
import { mockSetup } from "./mock";

/** The landing at /, its header and footer, and the not-found page. */
test.describe("landing", () => {
  test("hero, the example journey, the how section and the way into the library", async ({ page }) => {
    await mockSetup(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Play first. Own it as you play.");
    await expect(page.getByText("You never pay more than the price.", { exact: true })).toBeVisible();
    await expect(page.getByText("On Fiber Network and Nervos CKB testnet")).toBeVisible();

    const journey = page.getByTestId("hero-journey");
    await expect(journey.getByText("Example", { exact: true })).toBeVisible();
    await expect(journey.getByText("40% owned")).toBeVisible();
    await expect(journey.getByText("44 of 110 minutes: 10 free, 34 paid")).toBeVisible();
    await expect(journey.getByRole("img", { name: "Example: 40% owned" })).toBeVisible();
    await expect(journey.locator("li[data-lit=true]")).toHaveCount(4); // every stage lights once, then stays

    const hero = page.locator("section", { has: page.getByRole("heading", { level: 1 }) });
    await expect(hero.getByRole("link", { name: "How it works" })).toHaveAttribute("href", "/about");
    await hero.getByRole("link", { name: "How a minute is paid" }).click();
    await expect(page).toHaveURL(/#how$/);
    await expect(page.getByRole("heading", { name: "How a minute is paid" })).toBeInViewport();

    await expect(page.getByRole("heading", { name: "A licence you hold, on CKB" })).toBeVisible();
    const cell = page.getByRole("figure", { name: "A licence cell on CKB" });
    await expect(cell.getByText("Your key", { exact: true }).first()).toBeVisible();
    await expect(cell.getByRole("definition").filter({ hasText: "Spore" })).toBeVisible();
    for (const link of await page.getByRole("link", { name: "List your game" }).all()) await expect(link).toHaveAttribute("href", "/dev");

    await hero.getByRole("link", { name: "Play free" }).click();
    await expect(page).toHaveURL(/\/library$/);
  });

  test("testnet needs no setup: the note links the live pilot dashboard and a licence a player's key minted", async ({ page }) => {
    await mockSetup(page);
    await page.goto("/");
    const note = page.getByTestId("testnet-note");
    await expect(note).toContainText("Nothing to set up on testnet. Ownd's testnet sponsor funds your wallet when you press Play");
    await expect(note.getByRole("link", { name: /Live pilot dashboard/ })).toHaveAttribute("href", "/dev/pilot/cube-composer");
    await expect(note.getByRole("link", { name: /A licence a player's key minted/ })).toHaveAttribute(
      "href",
      "https://testnet.explorer.nervos.org/transaction/0xb6d8b2c580d6f30c266f1f8bdc35c48f5bf608295b674effd663cd98547e885d",
    );
  });

  test("the live figures are read from the API, game by game", async ({ page }) => {
    await mockSetup(page);
    await page.goto("/");
    const figures = page.getByTestId("live-figures");
    await figures.scrollIntoViewIfNeeded();
    await expect(figures.getByText("Games listed")).toBeVisible();
    await expect(figures.getByText("Mock data in this build, read like the live API")).toBeVisible();
    await expect(figures.getByRole("link", { name: /Elevator Saga/ })).toHaveAttribute("href", "/dev/pilot/elevator-saga");
    await expect(figures).toContainText(/the totals of the \d+ games with a public dashboard, out of \d+ listed/);
  });

  test("lists the live games with their licence and credit, each linking to its game page", async ({ page }) => {
    await mockSetup(page);
    await page.goto("/");
    const card = page.getByTestId("game-card-elevator-saga");
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("href", "/g/elevator-saga");
    await expect(card.getByText("MIT licence")).toBeVisible();
    await expect(card.getByText("By Magnus Wolffelt")).toBeVisible();
    await expect(card.getByText("Own it for $3")).toBeVisible();
    await expect(page.getByTestId("game-card-cube-composer")).toBeVisible();
    await expect(page.getByText("Prices settle in testnet CKB")).toBeVisible();
    await card.click();
    await expect(page).toHaveURL(/\/g\/elevator-saga$/);
  });

  test("header and footer links, and the mock and network note", async ({ page }) => {
    await mockSetup(page);
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav.getByRole("link", { name: "Games" })).toHaveAttribute("href", "/library");
    await expect(nav.getByRole("link", { name: "How it works" })).toHaveAttribute("href", "/about");
    await expect(nav.getByRole("link", { name: "Developers" })).toHaveAttribute("href", "/dev");
    await expect(page.getByRole("banner").getByRole("link", { name: "Open app" })).toHaveAttribute("href", "/library");
    await expect(page.getByRole("banner").getByText("Testnet - 1 CKB shown as 1 cent")).toBeVisible();

    const footer = page.getByRole("contentinfo");
    await expect(footer.getByText(/Ownd is for adults \(18\+\)\. This is Ownd on CKB testnet: test CKB is shown in dollars at 1 CKB = 1 cent/)).toBeVisible();
    await expect(footer.getByText(/this build uses mock data and a stand-in wallet/)).toBeVisible();
    for (const [name, href] of [
      ["Library", "/library"],
      ["Developers", "/dev"],
      ["llms.txt", "/llms.txt"],
    ] as const)
      await expect(footer.getByRole("link", { name, exact: true })).toHaveAttribute("href", href);
    await expect(footer.locator("a[href*='github']")).toHaveCount(0);
    // The footer's Open app matches the header's: the same size, with the arrow.
    const [head, foot] = [page.getByRole("banner").getByRole("link", { name: "Open app" }), footer.getByRole("link", { name: "Open app" })];
    expect((await foot.boundingBox())?.height).toBe((await head.boundingBox())?.height);
    await expect(foot.locator("svg")).toHaveCount(1);

    await page.goto("/about");
    await expect(nav.getByRole("link", { name: "How it works" })).toHaveAttribute("aria-current", "page");
    // Its own heading, and the network named by the header's switch (and the footer's), not again in the page.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("How Ownd works");
    await expect(page.getByRole("banner").getByText("Testnet - 1 CKB shown as 1 cent")).toHaveCount(1);
    await expect(page.getByRole("main").getByText("Testnet - 1 CKB shown as 1 cent")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "From Play to owning the game" })).toBeVisible();
    await expect(page.getByText("Funded for you. Ownd's testnet treasury")).toBeVisible();
  });

  for (const { w, h } of [
    { w: 375, h: 812 },
    { w: 768, h: 1024 },
    { w: 1440, h: 900 },
  ])
    test(`no sideways scroll at ${w} px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await mockSetup(page);
      for (const path of ["/", "/about", "/no-such-page"]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), path).toBe(0);
      }
    });

  test("phones get a menu with the links, the network and Open app; Escape closes it", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await mockSetup(page);
    await page.goto("/");
    await expect(page.getByRole("navigation", { name: "Main" })).toBeHidden();
    await page.getByRole("button", { name: "Open menu" }).click();
    const menu = page.getByRole("navigation", { name: "Menu" });
    await expect(menu.getByRole("link", { name: "Games" })).toBeVisible();
    await expect(menu.getByRole("link", { name: "Developers" })).toHaveAttribute("href", "/dev");
    await expect(page.locator("#site-menu").getByText("Testnet - 1 CKB shown as 1 cent")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.locator("#site-menu").getByRole("link", { name: "How it works" }).click();
    await expect(page).toHaveURL(/\/about$/);
    await expect(page.locator("#site-menu")).toHaveCount(0);
  });

  test("not found offers the library, in the landing's look", async ({ page }) => {
    await mockSetup(page);
    for (const path of ["/no-such-page", "/play/elevator-saga/extra"]) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(404);
    }
    await expect(page.getByRole("heading", { name: "Nothing here" })).toBeVisible();
    await expect(page.getByRole("banner").getByRole("link", { name: "Ownd home" })).toBeVisible();
    await page.getByRole("link", { name: "Back to the library" }).click();
    await expect(page).toHaveURL(/\/library$/);
  });
});
