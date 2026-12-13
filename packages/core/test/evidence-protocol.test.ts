import { describe, expect, it } from "vitest";
import {
  canonicalEvidence,
  decodeEvidenceRecord,
  encodeEvidenceRecord,
  evidenceHash,
  gameOrigin,
  invoiceDescription,
  parseGameMessage,
  storeCopy,
  type Evidence,
} from "../src";

const ev: Evidence = {
  v: 1,
  session: "s_123",
  game: "cube-composer",
  minute: 10,
  active_s: 645,
  last_input_at: 1797117643000,
  level: 3,
  prev_payment_hash: null,
};

describe("evidence", () => {
  it("serializes canonically regardless of key order", () => {
    const shuffled = { prev_payment_hash: null, level: 3, last_input_at: 1797117643000, active_s: 645, minute: 10, game: "cube-composer", session: "s_123", v: 1 } as Evidence;
    expect(canonicalEvidence(shuffled)).toBe(canonicalEvidence(ev));
    expect(canonicalEvidence(ev)).toBe(
      '{"v":1,"session":"s_123","game":"cube-composer","minute":10,"active_s":645,"last_input_at":1797117643000,"level":3,"prev_payment_hash":null}',
    );
  });

  it("hashes with SHA-256", () => {
    expect(evidenceHash("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("round-trips through custom record 0x1 and stays under 2,048 bytes", () => {
    const canonical = canonicalEvidence({ ...ev, prev_payment_hash: "0x" + "ab".repeat(32) });
    const sig = "0x" + "cd".repeat(65);
    const hex = encodeEvidenceRecord(canonical, sig);
    expect((hex.length - 2) / 2).toBeLessThan(2048);
    const back = decodeEvidenceRecord(hex);
    expect(back.canonical).toBe(canonical);
    expect(back.signature).toBe(sig);
  });

  it("refuses oversized records and malformed evidence", () => {
    expect(() => encodeEvidenceRecord(canonicalEvidence(ev), "x".repeat(3000))).toThrow(RangeError);
    expect(() => canonicalEvidence({ ...ev, minute: -1 })).toThrow();
  });

  it("builds the invoice description", () => {
    expect(invoiceDescription("g", "s", 4, "aa")).toBe("ownd:g:s:4:aa");
  });
});

describe("shim protocol", () => {
  it("accepts only well-formed ownd/1 messages", () => {
    expect(parseGameMessage({ proto: "ownd/1", type: "ready", shim: "1" })).toEqual({ proto: "ownd/1", type: "ready", shim: "1" });
    expect(parseGameMessage({ proto: "ownd/1", type: "level", n: 2 })).not.toBeNull();
    expect(parseGameMessage({ proto: "ownd/2", type: "ready", shim: "1" })).toBeNull();
    expect(parseGameMessage({ type: "ready" })).toBeNull();
    expect(parseGameMessage("ready")).toBeNull();
    expect(parseGameMessage({ proto: "ownd/1", type: "eval", code: "x" })).toBeNull();
  });

  it("derives one origin per game and rejects unsafe slugs", () => {
    expect(gameOrigin("cube-composer", "http://games.localhost:43002")).toBe("http://cube-composer.games.localhost:43002");
    expect(gameOrigin("a", "https://ownd-games.example")).toBe("https://a.ownd-games.example");
    expect(() => gameOrigin("evil.example.com", "https://g.example")).toThrow();
    expect(() => gameOrigin("UPPER", "https://g.example")).toThrow();
    expect(() => gameOrigin("-x", "https://g.example")).toThrow();
  });
});

describe("store copy", () => {
  it("has two arms", () => {
    const c = { price: "$2.99", rate: "2c", freeMinutes: 10 };
    expect(storeCopy("A", c).headline).toBe("Own it for $2.99");
    expect(storeCopy("B", c).headline).toBe("2c per minute, capped at $2.99");
  });
});
