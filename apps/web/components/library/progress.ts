import type { ProgressDto } from "@ownd/core";

/** Metered minutes of a game: the free ones used plus the paid ones (unit-free, unlike activeMs). */
export function minutesPlayed(p: ProgressDto): number {
  return Math.floor(p.freeMinutesUsed) + p.paidMinutes;
}

/** True once the player has chosen to pay for a game, or owns one. */
export function isPaying(rows: ProgressDto[]): boolean {
  return rows.some((p) => p.paidMinutes > 0 || p.ownedAt !== null);
}
