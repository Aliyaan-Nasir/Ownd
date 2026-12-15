/**
 * Entry point. `ownd-mcp` serves MCP over stdio (for a local client that launches it);
 * `ownd-mcp --http [--port N] [--host H]` serves Streamable HTTP on 127.0.0.1:43003/mcp.
 * stdout belongs to the protocol in stdio mode: every log line goes to stderr.
 */
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { networkClient, verifyLicence } from "@ownd/chain";
import { DEMO_RATE, marketRate } from "@ownd/core";
import { createOwndApi } from "./api";
import { loadConfig, SERVER_VERSION } from "./config";
import { startHttpServer } from "./http";
import { setMcpNetwork } from "./network";
import { createServerFactory } from "./server";

const USAGE = `ownd-mcp ${SERVER_VERSION}: read-only MCP server for Ownd

  ownd-mcp                         serve MCP over stdio
  ownd-mcp --http [--port N] [--host H]
                                   serve Streamable HTTP at http://H:N/mcp (default 127.0.0.1:43003)

Environment: OWND_NETWORK (testnet or mainnet; mainnet also needs OWND_USD_PER_CKB and OWND_USD_RATE_DATE),
OWND_API_URL, OWND_SITE_URL, OWND_MCP_PORT, OWND_MCP_HOST, OWND_MCP_ALLOWED_HOSTS (extra Host
header names to accept, comma separated), OWND_API_TIMEOUT_MS, OWND_CHAIN_DEADLINE_MS, CKB_RPC_URL.
`;

const log = (line: string) => process.stderr.write(`[ownd-mcp] ${line}\n`);

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new Error(`${name} needs a value`);
  return v;
}

async function main(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    process.stderr.write(USAGE);
    return;
  }
  const known = new Set(["--http", "--port", "--host"]);
  const unknown = args.filter((a, i) => a.startsWith("-") && !known.has(a) && !["--port", "--host"].includes(args[i - 1] ?? ""));
  if (unknown.length) throw new Error(`unknown option ${unknown.join(", ")}\n\n${USAGE}`);

  const env = { ...process.env };
  const port = flag(args, "--port");
  const host = flag(args, "--host");
  if (port) env.OWND_MCP_PORT = port;
  if (host) env.OWND_MCP_HOST = host;
  const config = loadConfig(env);
  setMcpNetwork(config.network, config.usdPerCkb !== null ? marketRate(config.usdPerCkb, config.usdRateDate ?? "") : DEMO_RATE);
  const client = networkClient(config.network);
  const api = createOwndApi({ baseUrl: config.apiUrl, timeoutMs: config.apiTimeoutMs });
  const factory = createServerFactory({
    api,
    siteUrl: config.siteUrl,
    verifyLicence: (txHash) => verifyLicence(client, txHash, { deadlineMs: config.chainDeadlineMs }),
  });

  if (!args.includes("--http")) {
    serveStdio(factory, { onerror: (e) => log(`error: ${e.message}`) });
    return;
  }

  const handle = await startHttpServer(factory, { ...config.http, log });
  log(`serving ${handle.url} (API ${config.apiUrl}; accepted hosts ${config.http.allowedHosts.join(", ")})`);
  let closing = false;
  const stop = (signal: string) => {
    if (closing) return;
    closing = true;
    log(`${signal}: shutting down`);
    void handle.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
}

main(process.argv.slice(2)).catch((e: Error) => {
  log(e.message);
  process.exit(1);
});
