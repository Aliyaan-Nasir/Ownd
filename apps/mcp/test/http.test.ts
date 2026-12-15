import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SAMPLE_LICENCE_TX } from "@ownd/chain";
import { LOCAL_HOSTNAMES } from "../src/config";
import { startHttpServer, type HttpServerHandle } from "../src/http";
import { createServerFactory } from "../src/server";
import { onFreePort, rawRequest, testDeps } from "./helpers";

const PUBLIC_HOST = "mcp.35-224-0-63.sslip.io";
const INIT = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "0" } },
});
const MCP_HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };

describe("Streamable HTTP transport", () => {
  let srv: HttpServerHandle;
  beforeAll(async () => {
    srv = await onFreePort((port) => startHttpServer(createServerFactory(testDeps()), { host: "127.0.0.1", port, allowedHosts: LOCAL_HOSTNAMES }));
  });
  afterAll(async () => {
    await srv.close();
  });

  it("serves the SDK's Streamable HTTP client", async () => {
    expect(srv.url).toBe(`http://127.0.0.1:${srv.port}/mcp`);
    const client = new Client({ name: "http-test", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(srv.url)));
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(6);
      const games = (await client.callTool({ name: "list_games", arguments: {} })) as { structuredContent: { games: unknown[] } };
      expect(games.structuredContent.games).toHaveLength(2);
      const cost = (await client.callTool({ name: "ownership_cost", arguments: { slug: "elevator-saga", minutesAlreadyPlayed: 60 } })) as { structuredContent: { percentOwned: number } };
      expect(cost.structuredContent.percentOwned).toBe(54);
      const v = (await client.callTool({ name: "verify_licence", arguments: { txHash: SAMPLE_LICENCE_TX } })) as { structuredContent: { ok: boolean } };
      expect(v.structuredContent.ok).toBe(true);
      const how = await client.readResource({ uri: "ownd://how-it-works" });
      expect((how.contents[0] as { text: string }).text).toMatch(/^# How Ownd works/);
    } finally {
      await client.close();
    }
  });

  it("answers /healthz", async () => {
    const r = await rawRequest(`http://127.0.0.1:${srv.port}/healthz`);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({ ok: true, name: "ownd", mcp: "/mcp" });
    expect((await rawRequest(`http://127.0.0.1:${srv.port}/healthz`, { method: "POST" })).status).toBe(405);
  });

  it("answers 404 off the MCP path", async () => {
    expect((await rawRequest(`http://127.0.0.1:${srv.port}/`)).status).toBe(404);
    expect((await rawRequest(`http://127.0.0.1:${srv.port}/mcp/extra`)).status).toBe(404);
  });

  it("is stateless: no session to open with GET", async () => {
    const r = await rawRequest(srv.url, { headers: { accept: "text/event-stream" } });
    expect(r.status).toBe(405);
  });

  it("fails to start on a port in use (so callers can move on) without leaking the handler", async () => {
    await expect(startHttpServer(createServerFactory(testDeps()), { host: "127.0.0.1", port: srv.port, allowedHosts: LOCAL_HOSTNAMES })).rejects.toMatchObject({ code: "EADDRINUSE" });
    const next = await onFreePort((port) => startHttpServer(createServerFactory(testDeps()), { host: "127.0.0.1", port, allowedHosts: LOCAL_HOSTNAMES }), srv.port);
    expect(next.port).not.toBe(srv.port);
    await next.close();
  });

  it("rejects a Host header it was not told to accept (DNS rebinding)", async () => {
    const r = await rawRequest(srv.url, { method: "POST", host: PUBLIC_HOST, headers: MCP_HEADERS, body: INIT });
    expect(r.status).toBe(403);
  });
});

describe("Streamable HTTP behind a proxy that keeps the public Host header", () => {
  it("accepts the configured public host name", async () => {
    const srv = await onFreePort((port) => startHttpServer(createServerFactory(testDeps()), { host: "127.0.0.1", port, allowedHosts: [...LOCAL_HOSTNAMES, PUBLIC_HOST] }));
    try {
      const r = await rawRequest(srv.url, { method: "POST", host: PUBLIC_HOST, headers: MCP_HEADERS, body: INIT });
      expect(r.status).toBe(200);
      expect(r.body).toContain('"serverInfo"');
    } finally {
      await srv.close();
    }
  });
});
