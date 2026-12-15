/**
 * Opt-in: every tool against the live public API and CKB testnet, over both transports.
 * Run with `pnpm --filter @ownd/mcp test:live` (skipped by `pnpm test`).
 */
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { SAMPLE_LICENCE_TX, testnetClient, verifyLicence } from "@ownd/chain";
import { createOwndApi } from "../src/api";
import { loadConfig } from "../src/config";
import { startHttpServer } from "../src/http";
import { createServerFactory } from "../src/server";
import { onFreePort } from "./helpers";

const live = process.env.OWND_MCP_LIVE === "1";
const BIN = fileURLToPath(new URL("../bin/ownd-mcp.mjs", import.meta.url));

const CALLS: Array<[string, Record<string, unknown>]> = [
  ["list_games", {}],
  ["get_game", { slug: "cube-composer" }],
  ["ownership_cost", { slug: "elevator-saga", minutesAlreadyPlayed: 25 }],
  ["game_dashboard", { slug: "cube-composer" }],
  ["verify_licence", { txHash: SAMPLE_LICENCE_TX }],
  ["network_status", {}],
];

async function exercise(client: Client, label: string): Promise<void> {
  for (const [name, args] of CALLS) {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }>; structuredContent?: unknown };
    console.log(`\n[${label}] ${name} ${JSON.stringify(args)}\n${r.content[0]!.text}`);
    if (process.env.OWND_MCP_LIVE_JSON === "1") console.log(JSON.stringify(r.structuredContent, null, 2));
    expect(r.isError, `${name}: ${r.content[0]!.text}`).not.toBe(true);
  }
  const how = await client.readResource({ uri: "ownd://how-it-works" });
  expect((how.contents[0] as { text: string }).text).toMatch(/^# How Ownd works/);
  const game = await client.readResource({ uri: "ownd://games/elevator-saga" });
  expect(JSON.parse((game.contents[0] as { text: string }).text).game.slug).toBe("elevator-saga");
}

describe.skipIf(!live)("live: public API and CKB testnet", () => {
  it("every tool over Streamable HTTP", { timeout: 120_000 }, async () => {
    const config = loadConfig();
    const factory = createServerFactory({
      api: createOwndApi({ baseUrl: config.apiUrl, timeoutMs: config.apiTimeoutMs }),
      siteUrl: config.siteUrl,
      verifyLicence: (tx) => verifyLicence(testnetClient(), tx, { deadlineMs: config.chainDeadlineMs }),
    });
    const srv = await onFreePort((port) => startHttpServer(factory, { ...config.http, port }));
    const client = new Client({ name: "live-http", version: "0.0.0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(srv.url)));
      await exercise(client, "http");
    } finally {
      await client.close();
      await srv.close();
    }
  });

  it("every tool over stdio (the bin launcher)", { timeout: 120_000 }, async () => {
    const client = new Client({ name: "live-stdio", version: "0.0.0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [BIN], env: { PATH: process.env.PATH ?? "" }, stderr: "inherit" }));
    try {
      await exercise(client, "stdio");
    } finally {
      await client.close();
    }
  });
});
