import { describe, expect, it } from "vitest";
import { SHIM_PROTOCOL, parseGameMessage, parseParentMessage as coreParse } from "@ownd/core";
import { MAX_ERROR_LENGTH, isValidLevel, parseParentMessage, truncateCodePoints } from "../src/validate";

const P = SHIM_PROTOCOL;

/** Inputs the shim's hand-written validator must judge exactly like core's zod schema. */
const CASES: unknown[] = [
  { proto: P, type: "pause", reason: "payment" },
  { proto: P, type: "pause", reason: "" },
  { proto: P, type: "pause", reason: "x".repeat(64) },
  { proto: P, type: "pause", reason: "x".repeat(65) },
  { proto: P, type: "pause", reason: "é".repeat(64) },
  { proto: P, type: "pause", reason: "😀".repeat(32) },
  { proto: P, type: "pause", reason: "😀".repeat(33) },
  { proto: P, type: "pause" },
  { proto: P, type: "pause", reason: 1 },
  { proto: P, type: "pause", reason: null },
  { proto: P, type: "pause", reason: "idle", extra: { deep: true } },
  { proto: P, type: "resume" },
  { proto: P, type: "resume", reason: "ignored" },
  { proto: P, type: "hello", parentOrigin: "http://localhost:43000" },
  { proto: P, type: "hello", parentOrigin: 5 },
  { proto: P, type: "hello" },
  { proto: P, type: "ready", shim: "1" },
  { proto: P, type: "frame" },
  { proto: P, type: "Pause", reason: "x" },
  { proto: P },
  { proto: "ownd/2", type: "resume" },
  { proto: "OWND/1", type: "resume" },
  { type: "resume" },
  { proto: P, type: ["resume"] },
  [{ proto: P, type: "resume" }],
  [],
  {},
  null,
  undefined,
  0,
  "resume",
  true,
  Object.assign(Object.create(null) as object, { proto: P, type: "resume" }),
  { proto: P, type: "play-token", token: "eyJ2IjoxfQ.c2ln" },
  { proto: P, type: "play-token", token: "a.b" },
  { proto: P, type: "play-token", token: null },
  { proto: P, type: "play-token", token: `a.${"b".repeat(2046)}` },
  { proto: P, type: "play-token", token: `a.${"b".repeat(2047)}` },
  { proto: P, type: "play-token", token: "a.b.c" },
  { proto: P, type: "play-token", token: "a+b.c" },
  { proto: P, type: "play-token", token: "a.b=" },
  { proto: P, type: "play-token", token: ".b" },
  { proto: P, type: "play-token", token: "" },
  { proto: P, type: "play-token", token: 5 },
  { proto: P, type: "play-token" },
  { proto: P, type: "play-token", token: "é.b" },
  { proto: P, type: "play-token-request" },
];

describe("parseParentMessage twin", () => {
  it.each(CASES.map((c, i) => [i, c]))("agrees with core on case %i", (_i, input) => {
    expect(parseParentMessage(input, P)).toEqual(coreParse(input));
  });
});

describe("outgoing limits", () => {
  it("accepts the same levels as core", () => {
    for (const n of [0, 1, 99_999, 100_000, 100_001, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(isValidLevel(n)).toBe(parseGameMessage({ proto: P, type: "level", n }) !== null);
    }
  });

  it("trims errors to the length core accepts without splitting characters", () => {
    expect(parseGameMessage({ proto: P, type: "error", message: "x".repeat(MAX_ERROR_LENGTH) })).not.toBeNull();
    expect(parseGameMessage({ proto: P, type: "error", message: "x".repeat(MAX_ERROR_LENGTH + 1) })).toBeNull();
    for (const s of ["😀".repeat(600), `a${"😀".repeat(600)}`, "short"]) {
      const cut = truncateCodePoints(s, MAX_ERROR_LENGTH);
      expect(parseGameMessage({ proto: P, type: "error", message: cut })).not.toBeNull();
      expect(cut).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      expect(s.startsWith(cut)).toBe(true);
    }
  });
});
