import { describe, expect, it } from "vitest";
import { config as zodConfig } from "zod";
import { buildCsp, gamesFrameSource } from "../lib/csp";

const base = { nonce: "abc", frameGames: true, dev: false, mock: false, gamesBaseUrl: "https://games.ownd.example", hubWssOrigin: "wss://hub.ownd.example", ckbRpcOrigins: null };

describe("page CSP", () => {
  it("frames only the games wildcard origin", () => {
    expect(gamesFrameSource("http://games.localhost:43002")).toBe("http://*.games.localhost:43002");
    expect(buildCsp(base)).toContain("frame-src https://*.games.ownd.example;");
  });

  it("allows Blob workers, WASM and the nonce, never unsafe-inline scripts or unsafe-eval in production", () => {
    const csp = buildCsp(base);
    expect(csp).toContain("worker-src 'self' blob:");
    expect(csp).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic' 'wasm-unsafe-eval';");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);
    expect(buildCsp({ ...base, dev: true })).toMatch(/script-src[^;]*'unsafe-eval'/);
  });

  it("connects only to this origin, the hub and the CKB RPC", () => {
    expect(buildCsp(base)).toContain("connect-src 'self' wss://hub.ownd.example https://testnet.ckbapp.dev https://testnet.ckb.dev wss://testnet.ckb.dev;");
    expect(buildCsp({ ...base, ckbRpcOrigins: "https://rpc.one, https://rpc.two" })).toContain("connect-src 'self' wss://hub.ownd.example https://rpc.one https://rpc.two;");
  });

  it("frames nothing on pages other than /play", () => {
    expect(buildCsp({ ...base, frameGames: false })).toContain("frame-src 'none';");
    expect(buildCsp({ ...base, frameGames: false, mock: true })).toContain("frame-src 'none';");
  });

  it("adds the mock games host only in mock mode", () => {
    expect(buildCsp({ ...base, mock: true })).toContain("http://*.games.localhost:*");
    expect(buildCsp(base)).not.toContain("games.localhost");
  });

  it("zod never probes for eval (the probe alone is reported as a violation on every page)", async () => {
    await import("../instrumentation-client");
    expect(zodConfig().jitless).toBe(true);
  });
});
