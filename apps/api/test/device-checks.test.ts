import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setup, type T } from "./helpers";

const step = (name: string, ok = true) => ({ name, ok, detail: ok ? "yes" : "missing", ms: 3 });
const body = { steps: [step("Browser"), step("Cross-origin isolated")], screen: { width: 390, height: 844, dpr: 3 }, verdict: "ready" as const };

describe("device checks", () => {
  let t: T;
  afterEach(async () => t?.app.close());

  it("gives the hub's public key and the address browsers dial", async () => {
    t = await setup();
    const r = await t.app.inject({ method: "GET", url: "/api/hub" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ pubkey: t.hub.pubkey, peerAddress: "/ip4/127.0.0.1/tcp/43010/ws/p2p/QmTestHub" });
  });

  it("stores a report without the IP and returns a code a person can read aloud", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "ownd-dc-")), "sub", "checks.jsonl");
    t = await setup({ env: { DEVICE_CHECKS_FILE: file } });
    const r = await t.app.inject({ method: "POST", url: "/api/device-checks", payload: body, headers: { "user-agent": "iPhone Safari", "x-forwarded-for": "203.0.113.9" } });
    expect(r.statusCode).toBe(200);
    const { code } = r.json() as { code: string };
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    const lines = readFileSync(file, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    const saved = JSON.parse(lines[0]!);
    expect(saved).toMatchObject({ code, userAgent: "iPhone Safari", verdict: "ready", screen: body.screen, steps: body.steps });
    expect(lines[0]).not.toContain("203.0.113.9");
  });

  it("refuses malformed reports", async () => {
    t = await setup({ env: { DEVICE_CHECKS_FILE: join(mkdtempSync(join(tmpdir(), "ownd-dc-")), "c.jsonl") } });
    for (const payload of [{ ...body, steps: [] }, { ...body, verdict: "great" }, { ...body, steps: [{ ...step("x"), detail: "d".repeat(401) }] }]) {
      expect((await t.app.inject({ method: "POST", url: "/api/device-checks", payload })).statusCode).toBe(400);
    }
  });
});
