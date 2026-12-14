import { IS_MOCK } from "../env";
import { browserStore, KEYS, readJson } from "../storage";
import { HttpApi } from "./http";
import { MockApi, type MockConfig } from "./mock";
import type { OwndApi } from "./types";

export type { OwndApi } from "./types";
export { OwndApiError, describeError, isApiError } from "./errors";

let api: OwndApi | null = null;

/** Mock-mode knobs (minute length, seeded progress, latency) live in localStorage so tests can set them before load. */
export function readMockConfig(): MockConfig {
  return { latencyMs: 120, ...readJson<MockConfig>(browserStore(), KEYS.mockConfig, {}) };
}

/**
 * The page-wide API client: MockApi in mock development builds, HttpApi everywhere else.
 * IS_MOCK is a build-time constant that is always false in production builds.
 */
export function getApi(): OwndApi {
  if (api) return api;
  api = IS_MOCK ? new MockApi(browserStore(), readMockConfig(), { persist: true }) : new HttpApi();
  return api;
}
