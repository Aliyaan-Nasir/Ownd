/**
 * Streamable HTTP transport, stateless: every POST to /mcp is served by a fresh server instance, so the process
 * keeps no sessions and can restart at any time. GET /healthz is for the host's checks.
 * The Host header must be one of `allowedHosts` (DNS-rebinding protection for a server bound to localhost).
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { hostHeaderValidation, toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, type McpServer } from "@modelcontextprotocol/server";
import { SERVER_NAME, SERVER_VERSION } from "./config";

export const MCP_PATH = "/mcp";
export const HEALTH_PATH = "/healthz";

export interface HttpOptions {
  host: string;
  port: number;
  allowedHosts: string[];
  log?: (line: string) => void;
}

export interface HttpServerHandle {
  /** The MCP endpoint, e.g. http://127.0.0.1:43003/mcp */
  url: string;
  port: number;
  close(): Promise<void>;
}

function json(res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...extra });
  res.end(JSON.stringify(body));
}

export async function startHttpServer(factory: () => McpServer, opts: HttpOptions): Promise<HttpServerHandle> {
  const log = opts.log ?? (() => {});
  const onerror = (e: Error) => log(`mcp error: ${e.message}`);
  const handler = createMcpHandler(factory, { onerror, logger: { warn: (...a: unknown[]) => log(a.map(String).join(" ")) } });
  const serve = toNodeHandler(handler, { onerror });
  const validHost = hostHeaderValidation(opts.allowedHosts);

  const server = http.createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (path === HEALTH_PATH) {
      if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" }, { allow: "GET, HEAD" });
      return json(res, 200, { ok: true, name: SERVER_NAME, version: SERVER_VERSION, mcp: MCP_PATH });
    }
    if (path !== MCP_PATH) return json(res, 404, { error: `not found: the MCP endpoint is ${MCP_PATH}` });
    if (!validHost(req, res)) return;
    void serve(req, res);
  });
  // Clients may keep connections open; a stateless server should not wait on them at shutdown.
  server.keepAliveTimeout = 5_000;

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(opts.port, opts.host, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (e) {
    await handler.close();
    throw e; // e.g. EADDRINUSE: the caller decides (tests try the next port)
  }
  const port = (server.address() as AddressInfo).port;
  const hostForUrl = opts.host.includes(":") ? `[${opts.host}]` : opts.host;
  return {
    url: `http://${hostForUrl}:${port}${MCP_PATH}`,
    port,
    close: async () => {
      await handler.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
