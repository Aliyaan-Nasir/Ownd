import type { Page } from "@playwright/test";

/** Mock-mode knobs written to localStorage before the app loads (see lib/api/mock.ts MockConfig). */
export interface MockSetup {
  minuteMs?: number;
  idleTimeoutMs?: number;
  latencyMs?: number;
  arrivalDelayMs?: number;
  forceArm?: "A" | "B";
  dailyBudgetCents?: number;
  progress?: Record<string, { activeMinutes?: number; paidMinutes?: number; credits?: number }>;
  walletTimings?: Partial<Record<"starting" | "funding" | "connecting" | "opening", number>>;
  /** GET /api/network admits new wallets (mainnet rules); false shows the paused notice. */
  admitting?: boolean;
  /** Channels the mock hub holds that this browser does not know (as after cleared site data). */
  lostChannels?: Array<{ channelId: string; playerBalance: string; watched?: boolean }>;
  adult?: boolean;
}

export async function mockSetup(page: Page, cfg: MockSetup = {}): Promise<void> {
  const { adult, ...config } = cfg;
  const merged = {
    minuteMs: 3_000,
    idleTimeoutMs: 30 * 60_000,
    latencyMs: 40,
    arrivalDelayMs: 500,
    forceArm: "A",
    walletTimings: { starting: 250, funding: 400, connecting: 300, opening: 500 },
    ...config,
  };
  await page.addInitScript(
    ([c, a]) => {
      // Only the play origin: stand-in game frames run on <slug>.games.localhost.
      if (location.hostname !== "localhost") return;
      if (!localStorage.getItem("ownd:mock-config")) localStorage.setItem("ownd:mock-config", c as string);
      if (a) localStorage.setItem("ownd:adult", "1");
    },
    [JSON.stringify(merged), adult ?? false] as const,
  );
}

export const SCREENS = "test-results/screens";

export async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(350); // let transitions settle
  await page.screenshot({ path: `${SCREENS}/${name}.png` });
}
