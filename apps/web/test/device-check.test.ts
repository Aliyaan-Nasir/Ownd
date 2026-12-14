import { describe, expect, it } from "vitest";
import { verdictOf } from "../components/check/DeviceCheck";

const st = (name: string, ok = true) => ({ name, ok, detail: "", ms: 1 });
const all = ["Browser", "Secure context", "Cross-origin isolated", "SharedArrayBuffer", "Web Workers", "Web Locks", "IndexedDB", "Storage estimate", "Passkey with PRF", "WebAssembly", "Start a Fiber node", "Reach the Ownd hub"];

describe("device check verdict", () => {
  it("is ready when everything passed", () => expect(verdictOf(all.map((n) => st(n)))).toBe("ready"));
  it("runs without a passkey when only PRF failed", () => expect(verdictOf(all.map((n) => st(n, n !== "Passkey with PRF")))).toBe("no-passkey"));
  it("is blocked by any required failure, and by an unreachable API", () => {
    for (const bad of ["Cross-origin isolated", "SharedArrayBuffer", "Start a Fiber node", "Reach the Ownd hub"]) expect(verdictOf(all.map((n) => st(n, n !== bad)))).toBe("blocked");
    expect(verdictOf([st("Reach the Ownd API", false), ...all.map((n) => st(n))])).toBe("blocked");
  });
  it("decides without the hub step, which mock data never runs", () => expect(verdictOf(all.filter((n) => n !== "Reach the Ownd hub").map((n) => st(n)))).toBe("ready"));
  it("tolerates optional failures (Web Locks, storage estimate)", () => expect(verdictOf(all.map((n) => st(n, n !== "Web Locks" && n !== "Storage estimate")))).toBe("ready"));
});
