/**
 * A game's design viewport: the smallest screen, in CSS pixels, on which the whole game shows.
 * The play page gives the game frame at least this size and scales it down to fit smaller screens.
 * `null` means the game is responsive and simply fills the stage.
 */
import { z } from "zod";

export const VIEWPORT_LIMITS = {
  width: { min: 320, max: 2560 },
  height: { min: 240, max: 1600 },
} as const;

export const viewportSchema = z.object({
  width: z.number().int().min(VIEWPORT_LIMITS.width.min).max(VIEWPORT_LIMITS.width.max),
  height: z.number().int().min(VIEWPORT_LIMITS.height.min).max(VIEWPORT_LIMITS.height.max),
});
export type Viewport = z.infer<typeof viewportSchema>;

/** Readable problems with a design viewport, for forms. */
export function viewportErrors(width: number, height: number): string[] {
  const errors: string[] = [];
  const { width: w, height: h } = VIEWPORT_LIMITS;
  if (!Number.isInteger(width) || width < w.min || width > w.max) errors.push(`Width must be ${w.min}-${w.max} px.`);
  if (!Number.isInteger(height) || height < h.min || height > h.max) errors.push(`Height must be ${h.min}-${h.max} px.`);
  return errors;
}
