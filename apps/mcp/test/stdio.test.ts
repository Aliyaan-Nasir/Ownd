/**
 * The stdio launcher as an MCP client starts it: `node <repo>/apps/mcp/bin/ownd-mcp.mjs` from an unrelated
 * working directory, against the fake API served over local HTTP.
 */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { startFakeApiServer } from "./helpers";

const BIN = fileURLToPath(new URL("../bin/ownd-mcp.mjs", import.meta.url));
const elsewhere = mkdtempSync(join(tmpdir(), "ownd-mcp-cwd-"));

describe("stdio launcher", () => {
  let api: Awaited<ReturnType<typeof startFakeApiServer>>;
  beforeAll(async () => {
    api = await startFakeApiServer();
  });
  afterAll(async () => {
    await api.close();
  });

  it("serves tools and resources to the SDK's stdio client from any working directory", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN],
      cwd: elsewhere,
      env: { PATH: process.env.PATH ?? "", OWND_API_URL: api.url, OWND_SITE_URL: "https://ownd.test" },
      stderr: "pipe",
    });
    const client = new Client({ name: "stdio-test", version: "0.0.0" });
    await client.connect(transport);
    try {
      expect(client.getServerVersion()?.name).toBe("ownd");
      const r = (await client.callTool({ name: "get_game", arguments: { slug: "cube-composer" } })) as { structuredContent: { game: { playUrl: string } } };
      expect(r.structuredContent.game.playUrl).toBe("https://ownd.test/play/cube-composer");
      const res = await client.readResource({ uri: "ownd://games/elevator-saga" });
      expect(JSON.parse((res.contents[0] as { text: string }).text).game.title).toBe("Elevator Saga");
    } finally {
      await client.close();
    }
  });

  it("writes only protocol messages to stdout and exits once stdin closes", async () => {
    const child = spawn(process.execPath, [BIN], { cwd: elsewhere, env: { PATH: process.env.PATH ?? "", OWND_API_URL: api.url }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (c: string) => (out += c));
    const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
    const send = (m: unknown) => child.stdin.write(JSON.stringify(m) + "\n");
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "0" } } });
    await expect.poll(() => out.includes('"id":1'), { timeout: 15_000 }).toBe(true);
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_games", arguments: {} } });
    await expect.poll(() => out.includes('"id":2'), { timeout: 15_000 }).toBe(true);
    const t = Date.now();
    child.stdin.end();
    expect(await exited).toBe(0);
    expect(Date.now() - t).toBeLessThan(5_000);
    const lines = out.trim().split("\n");
    for (const line of lines) expect(JSON.parse(line)).toMatchObject({ jsonrpc: "2.0" });
    expect(lines).toHaveLength(2);
  });
});
