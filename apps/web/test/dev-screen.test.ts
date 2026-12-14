import { describe, expect, it } from "vitest";
import { readScreen, screenDraft } from "../components/dev/ScreenFields";

describe("developer screen field", () => {
  it("round-trips a listing's viewport", () => {
    expect(screenDraft(null)).toEqual({ mode: "fill", width: "", height: "" });
    expect(screenDraft({ width: 820, height: 788 })).toEqual({ mode: "fixed", width: "820", height: "788" });
    expect(readScreen(screenDraft({ width: 820, height: 788 }))).toEqual({ viewport: { width: 820, height: 788 }, error: null });
  });

  it("sends null for a game that fills any screen, whatever was typed before", () => {
    expect(readScreen({ mode: "fill", width: "12", height: "x" })).toEqual({ viewport: null, error: null });
  });

  it("explains a missing or out-of-range size", () => {
    expect(readScreen({ mode: "fixed", width: "", height: "600" }).error).toBe("Width must be 320-2560 px.");
    expect(readScreen({ mode: "fixed", width: "800", height: "2000" }).error).toBe("Height must be 240-1600 px.");
    expect(readScreen({ mode: "fixed", width: "800.5", height: "600" }).error).toBe("Width must be 320-2560 px.");
    expect(readScreen({ mode: "fixed", width: " 1240 ", height: "500" })).toEqual({ viewport: { width: 1240, height: 500 }, error: null });
  });
});
