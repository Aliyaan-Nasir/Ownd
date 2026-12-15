import { afterEach, describe, expect, it } from "vitest";
import { SHIM_PROTOCOL } from "@ownd/core";
import { PLAY_ORIGIN, createHarness, msg, type Harness } from "./harness";
import type { OwndSdk } from "../src/runtime";

let h: Harness;
afterEach(async () => {
  for (const p of h.posted) expect(p.targetOrigin).toBe(PLAY_ORIGIN);
  await h.close();
});

const P = SHIM_PROTOCOL;
const sdk = () => (h.win as unknown as { ownd: OwndSdk }).ownd;
const load = () => h.win.dispatchEvent(new h.win.Event("load"));
const TOKEN_A = "eyJ2IjoxfQ.c2lnbmF0dXJlLWE";
const TOKEN_B = "eyJ2IjoyfQ.c2lnbmF0dXJlLWI";
const token = (t: string | null) => ({ proto: P, type: "play-token", token: t });

describe("play tokens", () => {
  it("asks the page for tokens only once a game wants them", () => {
    h = createHarness();
    load();
    expect(h.sent("play-token-request")).toEqual([]);
    expect(sdk().playToken()).toBeNull();
    expect(h.sent("play-token-request")).toEqual([{ proto: P, type: "play-token-request" }]);
    sdk().playToken();
    sdk().onPlayToken(() => {});
    expect(h.sent("play-token-request")).toHaveLength(1);
  });

  it("subscribing also asks, and hello repeats the request with ready", () => {
    h = createHarness();
    sdk().onPlayToken(() => {});
    expect(h.sent("play-token-request")).toHaveLength(1);
    load();
    h.receive(msg.hello());
    expect(h.sent("play-token-request")).toHaveLength(3); // with the ready on load and the ready on hello
  });

  it("keeps the latest token and tells subscribers about every change, never synchronously", () => {
    h = createHarness();
    const seen: Array<string | null> = [];
    const off = sdk().onPlayToken((t) => seen.push(t));
    expect(seen).toEqual([]);
    h.receive(token(TOKEN_A));
    h.receive(token(TOKEN_A)); // unchanged: no call
    expect(sdk().playToken()).toBe(TOKEN_A);
    h.receive(token(TOKEN_B));
    h.receive(token(null));
    expect(seen).toEqual([TOKEN_A, TOKEN_B, null]);
    expect(sdk().playToken()).toBeNull();
    off();
    h.receive(token(TOKEN_A));
    expect(seen).toHaveLength(3);
    expect(sdk().playToken()).toBe(TOKEN_A);
  });

  it("delivers tokens while the game is paused", () => {
    h = createHarness();
    const seen: Array<string | null> = [];
    sdk().onPlayToken((t) => seen.push(t));
    h.receive(msg.pause("awaiting-payment"));
    h.receive(token(TOKEN_A));
    expect(seen).toEqual([TOKEN_A]);
  });

  it("ignores tokens from other origins and malformed tokens", () => {
    h = createHarness();
    h.receive(token(TOKEN_A), "http://evil.example");
    h.receive(token("not a token"));
    h.receive(token(`${TOKEN_A}.extra`));
    h.receive({ proto: P, type: "play-token" });
    expect(sdk().playToken()).toBeNull();
  });

  it("a throwing subscriber is reported and does not stop the others", () => {
    h = createHarness();
    const seen: string[] = [];
    sdk().onPlayToken(() => {
      throw new Error("boom");
    });
    sdk().onPlayToken((t) => seen.push(String(t)));
    h.receive(token(TOKEN_A));
    expect(seen).toEqual([TOKEN_A]);
    expect(h.sent("error")).toEqual([{ proto: P, type: "error", message: "Error: boom" }]);
  });

  it("rejects a subscriber that is not a function", () => {
    h = createHarness();
    expect(() => sdk().onPlayToken(42 as unknown as () => void)).toThrow(TypeError);
  });
});
