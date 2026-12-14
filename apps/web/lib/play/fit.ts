/**
 * Fit-to-screen for the game frame.
 *
 * A game with a design viewport W x H is promised a screen of at least W x H CSS pixels. When the stage
 * is smaller in either direction, the frame is laid out larger than the stage and scaled down with a
 * CSS transform so that it covers the stage exactly:
 *
 *   scale = min(1, stageW / W, stageH / H), layout = ceil(stage / scale) (so layout >= W x H)
 *
 * The whole design area is always visible, nothing is ever scaled above 1 (a big enough stage shows
 * the game exactly as a full-size frame), and the spare room in the free direction goes to the game
 * rather than to letterbox bars, which keeps scrolling pages (Elevator Saga) usable and lets fixed
 * layouts centre themselves the way they do in any browser window of that shape.
 */
import type { Viewport } from "@ownd/core";

export interface StageSize {
  width: number;
  height: number;
}

export interface FrameFit {
  /** CSS transform scale, in (0, 1]. */
  scale: number;
  /** The frame's layout size in CSS px before the transform; equal to the stage when `scale` is 1. */
  width: number;
  height: number;
  /** True when the frame is scaled down (the stage is smaller than the design viewport). */
  scaled: boolean;
}

/** Below this scale a portrait phone shows a hint to turn sideways. */
export const ROTATE_HINT_BELOW = 0.6;

export function fitFrame(stage: StageSize, viewport: Viewport | null): FrameFit {
  const sw = Math.max(0, stage.width);
  const sh = Math.max(0, stage.height);
  if (!viewport || sw === 0 || sh === 0) return { scale: 1, width: sw, height: sh, scaled: false };
  const scale = Math.min(1, sw / viewport.width, sh / viewport.height);
  if (scale >= 1) return { scale: 1, width: sw, height: sh, scaled: false };
  // Whole CSS pixels, rounded up: a fractional layout size leaves the game's own viewport a fraction of
  // a pixel taller than its frame, which makes the page scroll by a hair and flash a scrollbar. The
  // stage clips the sub-pixel overhang.
  return { scale, width: Math.ceil(sw / scale - 1e-6), height: Math.ceil(sh / scale - 1e-6), scaled: true };
}

/** Height of the compact play bar on a landscape phone (play.module.css, `max-height: 500px`). */
export const LANDSCAPE_BAR_PX = 44;

/**
 * Whether to suggest turning the phone sideways: a portrait touch screen where the game is shrunk
 * below ROTATE_HINT_BELOW and landscape (with its compact bar) would show it at least 15% larger.
 * `screen` is the whole window, `stage` the part left for the game under the bar.
 */
export function wantsLandscape(screen: StageSize, stage: StageSize, viewport: Viewport | null, coarsePointer: boolean): boolean {
  if (!viewport || !coarsePointer || screen.height <= screen.width) return false;
  const now = fitFrame(stage, viewport).scale;
  const sideways = fitFrame({ width: screen.height, height: screen.width - LANDSCAPE_BAR_PX }, viewport).scale;
  return now < ROTATE_HINT_BELOW && sideways >= now * 1.15;
}
