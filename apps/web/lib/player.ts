"use client";

import { ownership, type GamePublic, type MeResponse, type ProgressDto } from "@ownd/core";
import { getApi } from "./api";
import { isApiError } from "./api/errors";
import { gamePlan } from "./format";
import { useAsync } from "./hooks";
import { browserStore, KEYS } from "./storage";

/** The player's account, if this browser has played before (null otherwise, never an error). */
export function usePlayerMe() {
  return useAsync<MeResponse | null>(async () => {
    if (!browserStore().get(KEYS.playerToken)) return null;
    try {
      return await getApi().me();
    } catch (e) {
      if (isApiError(e, "unauthorized")) return null;
      throw e;
    }
  }, []);
}

/** Whole-percent ownership of a game from stored progress (free minutes count toward it). */
export function progressPercent(game: GamePublic, p: ProgressDto | undefined, minuteMs = 60_000): { percent: number; owned: boolean; free: number; paid: number } | null {
  if (!p || (p.activeMs === 0 && p.paidMinutes === 0)) return null;
  const plan = gamePlan(game, p.lockedPriceShannons);
  const o = ownership(plan, p.freeMinutesUsed * minuteMs, minuteMs, p.ownedAt ? plan.paidMinutes : p.paidMinutes);
  return { percent: o.percent, owned: o.owned, free: o.freeFraction, paid: o.paidFraction };
}
