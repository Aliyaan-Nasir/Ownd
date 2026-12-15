import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockSetup, SCREENS, shot } from "./mock";

/**
 * Fit-to-screen play: games with a design viewport (mock seed: Cube Composer 820 x 816, Elevator Saga
 * 1240 x 500, Lantern Drift responsive) are scaled down to fit phones and shown unscaled on desktop.
 * Chromium only (WebKit hangs on the development Mac); the iPhone sizes use Chromium with touch.
 */
const DESIGN = { "cube-composer": { width: 820, height: 816 }, "elevator-saga": { width: 1240, height: 500 } } as const;

const SIZES = [
  { name: "desktop", viewport: { width: 1440, height: 900 }, touch: false },
  { name: "pixel7", viewport: { width: 412, height: 915 }, touch: true, dpr: 2.625 },
  { name: "iphone", viewport: { width: 390, height: 844 }, touch: true, dpr: 3 },
  { name: "iphone-se", viewport: { width: 375, height: 667 }, touch: true, dpr: 2 },
  { name: "pixel7-landscape", viewport: { width: 915, height: 412 }, touch: true, dpr: 2.625 },
  { name: "iphone-se-landscape", viewport: { width: 667, height: 375 }, touch: true, dpr: 2 },
  { name: "small-landscape", viewport: { width: 640, height: 360 }, touch: true, dpr: 2 },
  { name: "laptop", viewport: { width: 1366, height: 650 }, touch: false },
] as const;

type Pt = { x: number; y: number };
type Input = { taps: Pt[]; drags: { from: Pt; to: Pt }[]; size: { width: number; height: number } | null };

async function gameInput(page: Page, slug: string): Promise<Input> {
  const frame = page.frames().find((f) => f.url().includes(`/mock-game/${slug}`));
  if (!frame) throw new Error("game frame not found");
  return frame.evaluate(() => (window as unknown as { __owndInput: Input }).__owndInput);
}

async function stageSize(page: Page): Promise<{ width: number; height: number; top: number }> {
  return page.getByTestId("stage").evaluate((el) => ({ width: el.clientWidth, height: el.clientHeight, top: el.getBoundingClientRect().top }));
}

/** The element's box lies inside the viewport (half a pixel of rounding allowed). */
async function expectInViewport(page: Page, loc: Locator, what: string, slack = 0.5): Promise<void> {
  const box = await loc.boundingBox();
  const vp = page.viewportSize()!;
  expect(box, what).not.toBeNull();
  expect(box!.x, `${what} left`).toBeGreaterThanOrEqual(-0.5);
  expect(box!.y, `${what} top`).toBeGreaterThanOrEqual(-0.5);
  expect(box!.x + box!.width, `${what} right`).toBeLessThanOrEqual(vp.width + slack);
  expect(box!.y + box!.height, `${what} bottom`).toBeLessThanOrEqual(vp.height + slack);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const o = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, win: window.innerWidth }));
  expect(o.doc).toBeLessThanOrEqual(o.win);
  expect(o.body).toBeLessThanOrEqual(o.win);
}

/** Scrolls the overlay layer to its top and checks the card starts inside the stage. */
async function topOfLayer(page: Page, card: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  await card.evaluate((el) => el.parentElement?.scrollTo(0, 0));
  const stage = await stageSize(page);
  const box = (await card.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(stage.top - 0.5);
  return box;
}

/** The back link, the ownership ring and every action sit on the bar's first row (none wrapped below). */
async function expectBarActionsOnOneRow(page: Page): Promise<void> {
  const tops = await page.locator("header").evaluate((bar) =>
    ['a[href="/library"]', "[data-testid=pause-button]", "[data-testid=drawer-toggle]", "[data-testid=quit-button]"].map((q) => {
      const r = bar.querySelector(q)!.getBoundingClientRect();
      return r.top + r.height / 2;
    }),
  );
  for (const t of tops) expect(Math.abs(t - tops[0]!)).toBeLessThanOrEqual(2);
}

async function openRunning(page: Page, slug: string): Promise<void> {
  await page.goto(`/play/${slug}`);
  await expect(page.getByTestId("status-line")).toContainText("free minutes left", { timeout: 30_000 });
  await expect(page.getByTestId("game-frame")).toBeVisible();
  // Running: the frame is no longer blurred (it takes input).
  await expect(page.getByTestId("game-frame")).toHaveCSS("pointer-events", "auto");
}

for (const size of SIZES) {
  test.describe(`fit at ${size.name} ${size.viewport.width}x${size.viewport.height}`, () => {
    test.use({ viewport: size.viewport, hasTouch: size.touch, isMobile: size.touch, deviceScaleFactor: "dpr" in size ? size.dpr : 1 });

    test("the whole game is visible at the right scale and taps and drags reach it", async ({ page }) => {
      await mockSetup(page, { adult: true, minuteMs: 60_000 });
      for (const slug of ["cube-composer", "elevator-saga"] as const) {
        await openRunning(page, slug);
        const frame = page.getByTestId("game-frame");
        const stage = await stageSize(page);
        const design = DESIGN[slug];
        const expected = Math.min(1, stage.width / design.width, stage.height / design.height);
        const scale = Number(await frame.getAttribute("data-scale"));
        expect(scale).toBeCloseTo(expected, 5);
        if (size.name === "desktop") {
          expect(scale).toBe(1);
          await expect(frame).toHaveCSS("transform", "none");
        } else if (size.touch) expect(scale).toBeLessThan(1);

        // The frame covers the stage exactly and lies inside the viewport.
        // A scaled frame is laid out in whole pixels and overhangs the stage (which clips it) by under 1 px.
        await expectInViewport(page, frame, `${slug} frame`, 1);
        const box = (await frame.boundingBox())!;
        expect(box.width - stage.width).toBeGreaterThanOrEqual(-0.01);
        expect(box.width - stage.width).toBeLessThan(1);
        expect(box.height - stage.height).toBeGreaterThanOrEqual(-0.01);
        expect(box.height - stage.height).toBeLessThan(1);
        expect(box.y).toBeCloseTo(stage.top, 0);
        await expectNoHorizontalOverflow(page);

        // The game sees a screen at least its design size.
        const tap: Pt = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.45 };
        if (size.touch) await page.touchscreen.tap(tap.x, tap.y);
        else await page.mouse.click(tap.x, tap.y);
        await expect.poll(async () => (await gameInput(page, slug)).taps.length).toBeGreaterThan(0);
        const input = await gameInput(page, slug);
        expect(input.size!.width).toBeGreaterThanOrEqual(design.width - 1);
        expect(input.size!.height).toBeGreaterThanOrEqual(design.height - 1);
        const got = input.taps.at(-1)!;
        expect(Math.abs(got.x - (tap.x - box.x) / scale)).toBeLessThanOrEqual(2);
        expect(Math.abs(got.y - (tap.y - box.y) / scale)).toBeLessThanOrEqual(2);

        const from: Pt = { x: box.x + box.width * 0.2, y: box.y + box.height * 0.3 };
        const to: Pt = { x: box.x + box.width * 0.7, y: box.y + box.height * 0.6 };
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 8 });
        await page.mouse.up();
        await expect.poll(async () => (await gameInput(page, slug)).drags.length).toBeGreaterThan(0);
        const drag = (await gameInput(page, slug)).drags.at(-1)!;
        expect(Math.abs(drag.from.x - (from.x - box.x) / scale)).toBeLessThanOrEqual(2);
        expect(Math.abs(drag.to.y - (to.y - box.y) / scale)).toBeLessThanOrEqual(2);

        await shot(page, `fit-${slug}-${size.name}`);
      }

      // A responsive game simply fills the stage.
      await openRunning(page, "lantern-drift");
      expect(await page.getByTestId("game-frame").getAttribute("data-scale")).toBe("1");
      await expectInViewport(page, page.getByTestId("game-frame"), "lantern-drift frame");
    });

    test("the bar, the rotate hint and the fullscreen button", async ({ page }) => {
      await mockSetup(page, { adult: true, minuteMs: 60_000 });
      await openRunning(page, "elevator-saga");
      const bar = page.locator("header");
      await expectInViewport(page, bar, "bar");
      for (const id of ["pause-button", "drawer-toggle", "quit-button"]) await expectInViewport(page, page.getByTestId(id), id);
      await expectBarActionsOnOneRow(page);
      const landscape = size.viewport.width > size.viewport.height && size.touch;
      if (landscape) expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(44);

      // Elevator Saga is far smaller in portrait than sideways: suggest turning (touch portrait only).
      const hint = page.getByTestId("rotate-hint");
      if (size.touch && !landscape) {
        await expect(hint).toBeVisible();
        await expectInViewport(page, hint, "rotate hint");
        await shot(page, `fit-rotate-hint-${size.name}`);
        await page.getByTestId("rotate-hint-dismiss").click();
        await expect(hint).toBeHidden();
        await page.reload();
        await expect(page.getByTestId("status-line")).toContainText("free minutes left", { timeout: 30_000 });
        await expect(hint).toBeHidden();
      } else await expect(hint).toBeHidden();

      // Cube Composer is no bigger sideways on a phone, so no hint there.
      await openRunning(page, "cube-composer");
      await expect(hint).toBeHidden();

      // Chromium has the Fullscreen API: the button fills the screen with the whole play screen.
      const fs = page.getByTestId("fullscreen-button");
      await expect(fs).toBeVisible();
      await expectInViewport(page, fs, "fullscreen button");
      if (!size.touch) {
        await fs.click();
        await expect.poll(() => page.evaluate(() => document.fullscreenElement?.contains(document.querySelector("[data-testid=game-frame]")) ?? false)).toBe(true);
        await expect(fs).toHaveAttribute("aria-label", "Exit full screen");
        await fs.click();
        await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
      }
    });

    test("overlays fit: pause, consent at minute 10, receipts, celebration", async ({ page }) => {
      await mockSetup(page, { adult: true, progress: { "cube-composer": { activeMinutes: 8.5 } } });
      await page.goto("/play/cube-composer");
      await expect(page.getByTestId("game-frame")).toHaveCSS("pointer-events", "auto", { timeout: 30_000 });

      await page.getByTestId("pause-button").click();
      const paused = page.getByTestId("overlay-user");
      await expect(paused).toBeVisible();
      await expectInViewport(page, paused, "pause card");
      await shot(page, `fit-paused-${size.name}`);
      await page.getByTestId("resume-button").click();
      await expect(paused).toBeHidden();

      const prompt = page.getByTestId("consent-prompt");
      await expect(prompt).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(400);
      // Scrolled to its top, the card's top is inside the stage (never centred past the top edge);
      // anything below scrolls into view.
      const promptBox = await topOfLayer(page, prompt);
      expect(promptBox.x).toBeGreaterThanOrEqual(0);
      expect(promptBox.x + promptBox.width).toBeLessThanOrEqual(size.viewport.width + 0.5);
      await shot(page, `fit-consent-${size.name}`);
      const approve = page.getByTestId("approve");
      await approve.scrollIntoViewIfNeeded();
      await expectInViewport(page, approve, "approve button");
      await page.screenshot({ path: `${SCREENS}/fit-consent-bottom-${size.name}.png` });
      await approve.click();
      await expect(prompt).toBeHidden({ timeout: 15_000 });

      await page.getByTestId("drawer-toggle").click();
      const drawer = page.locator("#receipt-drawer");
      await expect(drawer).toBeVisible();
      await page.waitForTimeout(400);
      await expectInViewport(page, drawer, "receipt drawer");
      await shot(page, `fit-drawer-${size.name}`);
      await expectBarActionsOnOneRow(page);
      await page.keyboard.press("Escape");
      await expectNoHorizontalOverflow(page);
    });

    test("the ownership celebration fits", async ({ page }) => {
      await mockSetup(page, { adult: true, progress: { "cube-composer": { paidMinutes: 34, activeMinutes: 43.6 } } });
      await page.goto("/play/cube-composer");
      const celebration = page.getByTestId("celebration");
      await expect(celebration).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(1_200);
      const box = await topOfLayer(page, celebration);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.viewport.width + 0.5);
      await shot(page, `fit-celebration-${size.name}`);
      const mint = page.getByTestId("mint-button");
      await mint.scrollIntoViewIfNeeded();
      await expectInViewport(page, mint, "mint button");
      await mint.click();
      await expect(page.getByTestId("mint-done")).toBeVisible({ timeout: 15_000 });
      const keep = page.getByTestId("keep-playing");
      await keep.scrollIntoViewIfNeeded();
      await expectInViewport(page, keep, "keep playing");
      await shot(page, `fit-minted-${size.name}`);
      await expectBarActionsOnOneRow(page);
      await keep.click();
      await expect(celebration).toBeHidden();
    });
  });
}

test.describe("where the Fullscreen API is missing (iPhone Safari)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("no fullscreen button", async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(Document.prototype, "fullscreenEnabled", { get: () => false, configurable: true }));
    await mockSetup(page, { adult: true, minuteMs: 60_000 });
    await openRunning(page, "cube-composer");
    await expect(page.getByTestId("pause-button")).toBeVisible();
    await expect(page.getByTestId("fullscreen-button")).toHaveCount(0);
  });
});

test.describe("resizing", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the fit follows the window and the game keeps its place", async ({ page }) => {
    await mockSetup(page, { adult: true, minuteMs: 60_000 });
    await openRunning(page, "cube-composer");
    const frame = page.getByTestId("game-frame");
    await expect(frame).toHaveAttribute("data-scale", "1");
    await page.setViewportSize({ width: 600, height: 900 });
    await expect.poll(async () => Number(await frame.getAttribute("data-scale"))).toBeCloseTo(600 / 820, 4);
    await expectInViewport(page, frame, "frame after shrinking", 1);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(frame).toHaveAttribute("data-scale", "1");
    await expect(frame).toHaveCSS("transform", "none");
    await expect(frame).toHaveCSS("width", "1440px");
  });
});
