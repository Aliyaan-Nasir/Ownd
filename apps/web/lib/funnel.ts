import type { Arm, FunnelStage } from "@ownd/core";
import type { OwndApi } from "./api/types";
import { KEYS, readJson, writeJson, type KeyValue } from "./storage";

/**
 * Records a funnel event once per visitor, game and stage. The page posts only the first
 * two stages; the server records the rest (channel ready, paid minutes, second session, cap).
 */
export function recordFunnel(api: OwndApi, kv: KeyValue, e: { visitorId: string; slug: string; arm: Arm; stage: Extract<FunnelStage, "opened" | "pressed_play"> }): Promise<void> {
  const key = `${e.visitorId}:${e.slug}:${e.stage}`;
  const seen = readJson<string[]>(kv, KEYS.funnel, []);
  if (seen.includes(key)) return Promise.resolve();
  writeJson(kv, KEYS.funnel, [...seen, key]);
  return api.funnel(e).catch(() => undefined);
}
