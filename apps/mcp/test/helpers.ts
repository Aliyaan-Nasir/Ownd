/**
 * A fake Ownd API built from responses recorded from the live API (test/fixtures), plus helpers to connect an
 * SDK client to the server in memory. Nothing here touches the network.
 */
import { readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { verifyLicence } from "@ownd/chain";
import { replayClient } from "@ownd/chain/testing";
import { createOwndApi, type OwndApi } from "../src/api";
import { createServerFactory, type ServerDeps } from "../src/server";

export const SITE = "https://ownd.test";
export const API_BASE = "https://api.ownd.test";

export const fixture = <T = unknown>(name: string): T => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8")) as T;

export interface FakeApiOptions {
  /** Status for /api/health (the live API answers 503 with the same body when degraded). */
  healthStatus?: number;
  healthBody?: unknown;
  /** /api/hub answers 503 like the live API does when the hub is down. */
  hubDown?: boolean;
  /** Every request waits for the caller's abort signal (timeouts). */
  hang?: boolean;
  /** Every request fails as if the host were unreachable. */
  unreachable?: boolean;
  /** Replaces the games list. */
  games?: Array<{ slug: string; [k: string]: unknown }>;
}

const jsonResponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const notFound = (what = "game") => jsonResponse(404, { code: "not_found", message: `${what} not found` });

/** Routes a path the way apps/api does for the public GET routes. */
export function fakeApiResponse(path: string, opts: FakeApiOptions = {}): Response {
  const games = opts.games ?? fixture<{ games: Array<{ slug: string }> }>("games").games;
  if (path === "/api/games") return jsonResponse(200, { games });
  if (path === "/api/hub") return opts.hubDown ? jsonResponse(503, { code: "internal", message: "The payment hub is not reachable right now." }) : jsonResponse(200, fixture("hub"));
  if (path === "/api/health") return jsonResponse(opts.healthStatus ?? 200, opts.healthBody ?? fixture("health"));
  const m = /^\/api\/games\/([^/]+)(\/dashboard)?$/.exec(path);
  if (m) {
    const slug = decodeURIComponent(m[1]!);
    const game = games.find((g) => g.slug === slug);
    if (!game) return notFound();
    if (!m[2]) return jsonResponse(200, { game, arm: "A" });
    try {
      return jsonResponse(200, fixture(`dashboard-${slug}`));
    } catch {
      return notFound();
    }
  }
  return jsonResponse(404, { code: "not_found", message: "route not found" });
}

export function fakeFetch(opts: FakeApiOptions = {}): { fetch: typeof fetch; requests: string[] } {
  const requests: string[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    requests.push(url.pathname);
    if (opts.unreachable) throw new TypeError("fetch failed");
    if (opts.hang)
      await new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      });
    return fakeApiResponse(url.pathname, opts);
  };
  return { fetch: f as typeof fetch, requests };
}

export function fakeApi(opts: FakeApiOptions = {}, timeoutMs = 2_000): { api: OwndApi; requests: string[] } {
  const { fetch, requests } = fakeFetch(opts);
  return { api: createOwndApi({ baseUrl: API_BASE, timeoutMs, fetch }), requests };
}

/** Licence checks against recorded CKB testnet answers. */
export const replayVerify: ServerDeps["verifyLicence"] = (txHash) => verifyLicence(replayClient().client, txHash);

export function testDeps(over: Partial<ServerDeps> & { apiOptions?: FakeApiOptions } = {}): ServerDeps {
  return { api: over.api ?? fakeApi(over.apiOptions).api, siteUrl: over.siteUrl ?? SITE, verifyLicence: over.verifyLicence ?? replayVerify };
}

/** An SDK client talking to a fresh server over the SDK's in-memory transport. */
export async function connectInMemory(deps: ServerDeps = testDeps()): Promise<{ client: Client; close: () => Promise<void> }> {
  const server = createServerFactory(deps)();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "ownd-mcp-test", version: "0.0.0" });
  await client.connect(clientSide);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

/**
 * Starts something on the first port it can bind in Ownd's slice for test servers (43070-43099); never port 0 on
 * this shared machine. Binding is the check (no probe-then-close), so parallel test files and other agents using
 * the slice cannot be handed the same port.
 */
export async function onFreePort<T>(start: (port: number) => Promise<T>, from = 43070, to = 43099): Promise<T> {
  for (let p = from; p <= to; p++) {
    try {
      return await start(p);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
    }
  }
  throw new Error(`no free port in ${from}-${to}`);
}

function listen(server: net.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(port);
    });
  });
}

/** The fake API served over real HTTP (for the stdio child process, which cannot take an injected fetch). */
export async function startFakeApiServer(opts: FakeApiOptions = {}): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    void (async () => {
      const r = fakeApiResponse(new URL(req.url ?? "/", "http://x").pathname, opts);
      res.writeHead(r.status, { "content-type": "application/json" });
      res.end(await r.text());
    })();
  });
  const port = await onFreePort((p) => listen(server, p));
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/** Raw HTTP request with a chosen Host header (fetch cannot set Host). */
export function rawRequest(url: string, opts: { method?: string; host?: string; body?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; body: string }> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: u.hostname,
        port: u.port,
        path: u.pathname,
        method: opts.method ?? "GET",
        agent: false, // a fresh connection each time: a pooled socket to a server closed by an earlier test resets
        headers: { ...(opts.host ? { host: opts.host } : {}), ...opts.headers },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end(opts.body);
  });
}
