import { afterEach, describe, expect, it } from "vitest";
import { SHIM_PROTOCOL } from "@ownd/core";
import { CONFIG, createHarness, msg, type Harness } from "./harness";
import { SHIM_VERSION } from "../src/version";

const NEW = "https://tryownd.site";
const OLD = "https://ownd-rose.vercel.app";
const OTHER = "https://evil.example";
const READY = { proto: SHIM_PROTOCOL, type: "ready", shim: SHIM_VERSION };

let h: Harness;
afterEach(async () => {
  // Never "*", never an origin outside the list.
  for (const p of h.posted) expect([NEW, OLD]).toContain(p.targetOrigin);
  await h.close();
});

const load = () => h.win.dispatchEvent(new h.win.Event("load"));
const start = () => {
  h = createHarness({ install: false });
  h.install({ ...CONFIG, parentOrigins: [NEW, OLD] });
  load();
};
const targets = () => h.posted.map((p) => p.targetOrigin);

describe("several play origins", () => {
  it("posts every message to each allowed origin until the parent speaks", () => {
    start();
    expect(h.posted).toEqual([
      { msg: READY, targetOrigin: NEW },
      { msg: READY, targetOrigin: OLD },
    ]);
    (h.win as unknown as { ownd: { level(n: number): void } }).ownd.level(3);
    expect(targets()).toEqual([NEW, OLD, NEW, OLD]);
  });

  for (const origin of [NEW, OLD]) {
    it(`accepts the parent at ${origin} and then posts only to it`, () => {
      start();
      h.posted.length = 0;
      h.receive(msg.pause(), origin);
      expect(h.shim?.paused).toBe(true);
      h.receive(msg.hello(), origin);
      expect(h.posted).toEqual([{ msg: READY, targetOrigin: origin }]);
      (h.win as unknown as { ownd: { finished(): void } }).ownd.finished();
      expect(targets()).toEqual([origin, origin]);
    });
  }

  it("ignores an origin outside the list and a window that is not the parent, and neither locks", () => {
    start();
    h.receive(msg.pause(), OTHER);
    h.receive(msg.pause(), NEW, { postMessage() {} });
    h.receive(msg.pause(), "http://snake.games.localhost:43002");
    expect(h.shim?.paused).toBe(false);
    h.posted.length = 0;
    h.receive(msg.hello(), OTHER);
    expect(h.posted).toEqual([]);
    // Still unlocked: the real parent at the second origin is heard.
    h.receive(msg.pause(), OLD);
    expect(h.shim?.paused).toBe(true);
  });

  it("locks to the first accepted origin for the life of the page", () => {
    start();
    h.receive(msg.pause(), OLD);
    expect(h.shim?.paused).toBe(true);
    h.receive(msg.resume(), NEW); // allowed origin, but not the one the parent spoke from
    expect(h.shim?.paused).toBe(true);
    h.posted.length = 0;
    h.receive(msg.hello(), NEW);
    expect(h.posted).toEqual([]);
    h.receive(msg.resume(), OLD);
    expect(h.shim?.paused).toBe(false);
  });

  it("locks on any message from the parent at an allowed origin, even one it cannot parse", () => {
    start();
    h.receive({ junk: true }, OLD);
    h.receive(msg.pause(), NEW);
    expect(h.shim?.paused).toBe(false);
    h.receive(msg.pause(), OLD);
    expect(h.shim?.paused).toBe(true);
  });

  it("locks on the origin the message came from, not the parentOrigin it claims", () => {
    start();
    h.posted.length = 0;
    h.receive({ proto: SHIM_PROTOCOL, type: "hello", parentOrigin: NEW }, OLD);
    expect(h.posted).toEqual([{ msg: READY, targetOrigin: OLD }]);
  });

  it("keeps working when the game patches Array.prototype", () => {
    start();
    const includes = Array.prototype.includes;
    try {
      Array.prototype.includes = () => true;
      h.receive(msg.pause(), OTHER);
      expect(h.shim?.paused).toBe(false);
      h.posted.length = 0;
      h.receive(msg.hello(), NEW);
      expect(h.posted).toEqual([{ msg: READY, targetOrigin: NEW }]);
    } finally {
      Array.prototype.includes = includes;
    }
  });
});
