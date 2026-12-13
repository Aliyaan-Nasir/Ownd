import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { SHIM_PROTOCOL } from "@ownd/core";
import { buildShim, SHIM_VERSION } from "../src/index";
import { createHarness, msg, type Harness } from "./harness";

const PARENT = "https://play.ownd.test:8443";
let code: string;
let h: Harness | undefined;

beforeAll(async () => {
  code = await buildShim({ parentOrigin: PARENT });
});
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe("buildShim", () => {
  it("bakes the parent origin and protocol into one small IIFE without zod", () => {
    expect(code.startsWith(`/* ownd pause shim ${SHIM_VERSION} */`)).toBe(true);
    expect(code).toContain(JSON.stringify(PARENT));
    expect(code).toContain(SHIM_PROTOCOL);
    expect(code).not.toContain('"*"');
    expect(code).not.toMatch(/\bzod\b|ZodError|\bimport\s*\(|\brequire\(/);
    expect(code.length).toBeLessThan(16_000);
  });

  it("rejects anything that is not an exact http(s) origin", async () => {
    for (const bad of ["localhost:43000", "http://localhost:43000/", "http://localhost:43000/play", "javascript:alert(1)", "file:///x", "*"]) {
      await expect(buildShim({ parentOrigin: bad })).rejects.toThrow(/origin/i);
    }
  });

  it("runs in a page and talks only to the baked origin", () => {
    h = createHarness({ install: false });
    const run = new Function("window", code) as (w: unknown) => void;
    run(h.win);
    h.win.dispatchEvent(new h.win.Event("load"));
    expect(h.posted).toEqual([{ msg: { proto: SHIM_PROTOCOL, type: "ready", shim: SHIM_VERSION }, targetOrigin: PARENT }]);

    const cb = () => {};
    let ran = false;
    h.win.requestAnimationFrame(() => (ran = true));
    h.receive(msg.pause(), "http://localhost:43000"); // the default origin is not this build's parent
    h.receive(msg.pause(), PARENT);
    h.clock.run(100);
    expect(ran).toBe(false);
    h.receive(msg.resume(), PARENT);
    h.clock.run(16);
    expect(ran).toBe(true);
    expect(typeof (h.win as unknown as { ownd: { onPause: (f: () => void) => void } }).ownd.onPause(cb)).toBe("function");
  });
});
