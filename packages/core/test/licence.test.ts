import { describe, expect, it } from "vitest";
import { SPORE_OVERHEAD_BYTES, bare, decodeLicence, encodeLicence, licenceDepositCkb, licenceMessage } from "../src";

const c = {
  v: 1 as const,
  g: "cube-composer",
  p: "ab".repeat(32),
  n: "30000000000",
  t: 1797117643,
  s: "cd".repeat(65),
};

describe("licence content", () => {
  it("is compact enough for a sub-500 CKB Spore", () => {
    const content = encodeLicence(c);
    expect(content.length).toBeLessThan(300);
    expect(licenceDepositCkb(content)).toBeLessThanOrEqual(470);
    expect(licenceDepositCkb(content)).toBe(SPORE_OVERHEAD_BYTES + content.length);
  });
  it("round-trips and rejects extra or malformed fields", () => {
    expect(decodeLicence(encodeLicence(c))).toEqual(c);
    expect(() => decodeLicence(JSON.stringify({ ...c, extra: 1 }))).toThrow();
    expect(() => decodeLicence(JSON.stringify({ ...c, p: "0x" + c.p }))).toThrow();
  });
  it("signs a stable message", () => {
    expect(licenceMessage(c)).toBe(`ownd-licence:v1:cube-composer:${"ab".repeat(32)}:30000000000:1797117643`);
    expect(bare("0xABCD")).toBe("abcd");
  });
});
