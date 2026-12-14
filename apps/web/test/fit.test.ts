import { describe, expect, it } from "vitest";
import { fitFrame, LANDSCAPE_BAR_PX, ROTATE_HINT_BELOW, wantsLandscape } from "../lib/play/fit";

const CUBE = { width: 820, height: 816 };
const ELEVATOR = { width: 1240, height: 500 };

describe("fitFrame", () => {
  it("fills the stage unscaled when the game is responsive", () => {
    expect(fitFrame({ width: 412, height: 860 }, null)).toEqual({ scale: 1, width: 412, height: 860, scaled: false });
  });

  it("fills the stage unscaled when the stage is at least the design size (desktop as before)", () => {
    expect(fitFrame({ width: 1440, height: 836 }, CUBE)).toEqual({ scale: 1, width: 1440, height: 836, scaled: false });
    expect(fitFrame({ width: 1240, height: 500 }, ELEVATOR)).toEqual({ scale: 1, width: 1240, height: 500, scaled: false });
  });

  it("never scales up", () => {
    expect(fitFrame({ width: 3000, height: 2000 }, CUBE).scale).toBe(1);
  });

  it("scales a narrow stage by its width and gives the spare height to the game", () => {
    const f = fitFrame({ width: 412, height: 860 }, CUBE);
    expect(f.scale).toBeCloseTo(412 / 820, 10);
    expect(f.width).toBe(820);
    expect(f.height).toBe(Math.ceil(860 / (412 / 820)));
    expect(f.scaled).toBe(true);
  });

  it("scales a short stage by its height and gives the spare width to the game", () => {
    const f = fitFrame({ width: 915, height: 368 }, CUBE);
    expect(f.scale).toBeCloseTo(368 / 816, 10);
    expect(f.height).toBe(816);
    expect(f.width).toBeGreaterThan(820);
  });

  it("always shows the whole design area and covers the stage exactly", () => {
    for (const vp of [CUBE, ELEVATOR, { width: 320, height: 240 }, { width: 2560, height: 1600 }])
      for (const stage of [
        { width: 375, height: 603 },
        { width: 667, height: 331 },
        { width: 412, height: 851 },
        { width: 915, height: 368 },
        { width: 1024, height: 700 },
        { width: 1440, height: 836 },
        { width: 2560, height: 1380 },
      ]) {
        const f = fitFrame(stage, vp);
        expect(f.scale).toBeGreaterThan(0);
        expect(f.scale).toBeLessThanOrEqual(1);
        // The frame's layout is never smaller than the design viewport, so nothing of it is cut off.
        expect(f.width + 1e-6).toBeGreaterThanOrEqual(vp.width);
        expect(f.height + 1e-6).toBeGreaterThanOrEqual(vp.height);
        expect(f.scaled).toBe(f.scale < 1);
        // Whole-pixel layout that covers the stage, overhanging it by less than one screen pixel.
        expect(Number.isInteger(f.width) && Number.isInteger(f.height)).toBe(true);
        expect(f.width * f.scale).toBeGreaterThanOrEqual(stage.width - 1e-6);
        expect(f.width * f.scale).toBeLessThan(stage.width + 1);
        expect(f.height * f.scale).toBeGreaterThanOrEqual(stage.height - 1e-6);
        expect(f.height * f.scale).toBeLessThan(stage.height + 1);
      }
  });

  it("treats an unmeasured stage as unscaled", () => {
    expect(fitFrame({ width: 0, height: 0 }, CUBE)).toEqual({ scale: 1, width: 0, height: 0, scaled: false });
  });
});

describe("wantsLandscape", () => {
  const pixel7 = { width: 412, height: 915 };
  const portraitStage = { width: 412, height: 851 };

  it("suggests turning sideways when that shows the game clearly larger", () => {
    expect(fitFrame(portraitStage, ELEVATOR).scale).toBeLessThan(ROTATE_HINT_BELOW);
    expect(wantsLandscape(pixel7, portraitStage, ELEVATOR, true)).toBe(true);
  });

  it("stays quiet when landscape would not help (Cube Composer is height-bound sideways)", () => {
    const sideways = fitFrame({ width: 915, height: 412 - LANDSCAPE_BAR_PX }, CUBE).scale;
    expect(sideways).toBeLessThan(fitFrame(portraitStage, CUBE).scale * 1.15);
    expect(wantsLandscape(pixel7, portraitStage, CUBE, true)).toBe(false);
  });

  it("stays quiet for responsive games, mouse screens, landscape screens and big enough fits", () => {
    expect(wantsLandscape(pixel7, portraitStage, null, true)).toBe(false);
    expect(wantsLandscape(pixel7, portraitStage, ELEVATOR, false)).toBe(false);
    expect(wantsLandscape({ width: 915, height: 412 }, { width: 915, height: 368 }, ELEVATOR, true)).toBe(false);
    expect(wantsLandscape({ width: 820, height: 1180 }, { width: 820, height: 1116 }, { width: 640, height: 480 }, true)).toBe(false);
  });
});
