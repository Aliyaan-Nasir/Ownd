/**
 * Game host: serves each game from its own origin `<slug>.<games host>`, plus the pause shim
 * at `/__ownd/shim.js` on every game origin.
 *
 * Every page load is pinned to one build. A build's files are served under `/b/<buildId>/`, and any other
 * path answers a 302 to the same path in the current build, so a page's relative URLs resolve inside the
 * build it was loaded from: activating a new build never mixes two builds in one page, and those URLs never
 * change, so they are cached for good.
 */
import { createHash } from "node:crypto";
import { open, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { BUILD_ID_RE, isServable, RESERVED_DIR } from "@ownd/builds";
import { buildShim, SHIM_PATH, SHIM_VERSION } from "@ownd/shim";
import type { GamehostConfig } from "./config";
import { CurrentBuilds } from "./current";
import { fileType } from "./mime";
import { parseRequestPath, routeHost, type RequestPath } from "./route";

export type { GamehostConfig } from "./config";
export { loadConfig } from "./config";

export interface ServerOptions {
  logger?: boolean;
}

/** First path segment of a pinned URL: `/b/<buildId>/<path in the build>`. */
export const BUILD_PREFIX = "b";
/** A file under `/b/<buildId>/` never changes. */
const IMMUTABLE = "public, max-age=31536000, immutable";
/** The shim keeps its URL across versions, so it is always revalidated. */
const REVALIDATE = "no-cache";
const TEXT = "text/plain; charset=utf-8";
/**
 * Request header bytes allowed. The host ignores cookies, but sibling games share a site, so one game can
 * make every game's Cookie header large; Node's 16 KB default would then answer 431 to that player everywhere.
 */
export const MAX_HEADER_BYTES = 64 * 1024;

export async function buildServer(config: GamehostConfig, opts: ServerOptions = {}): Promise<FastifyInstance> {
  const gamesHost = new URL(config.gamesBaseUrl).hostname.toLowerCase();
  const securityHeaders: Record<string, string> = {
    "cross-origin-embedder-policy": "require-corp",
    "cross-origin-resource-policy": "cross-origin",
    "content-security-policy": `frame-ancestors ${config.playOrigins.join(" ")}`,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
  const secure = (reply: FastifyReply) => {
    reply.headers(securityHeaders);
    reply.removeHeader("set-cookie"); // games share a site with their siblings: never a cookie
    reply.removeHeader("service-worker-allowed"); // never widen a worker's scope (no worker script is served anyway)
  };

  // Built once at startup so a broken shim fails the boot, not a player's game.
  const shim = await buildShim({ parentOrigins: config.playOrigins });
  const shimEtag = `"shim-${SHIM_VERSION}-${createHash("sha256").update(shim).digest("hex").slice(0, 16)}"`;
  const builds = new CurrentBuilds(config.gamesDir);

  const app = Fastify({
    logger: opts.logger ?? false,
    http: { maxHeaderSize: MAX_HEADER_BYTES },
    routerOptions: { maxParamLength: 8192 },
    // Malformed percent-encoding is rejected by the router before any hook runs; answer it ourselves.
    frameworkErrors: (_err, _req, rawReply) => {
      const reply = rawReply as unknown as FastifyReply;
      secure(reply);
      void reply.code(400).type(TEXT).send("Bad request");
    },
  });

  app.addHook("onRequest", async (req, reply) => {
    // Any sibling game can set cookies for this one, so they are dropped unread before anything sees them.
    delete req.raw.headers.cookie;
    // A service worker could intercept the shim and would outlive a rollback: no worker script is ever served.
    if (req.headers["service-worker"] !== undefined) {
      reply.code(403).type(TEXT).send("Service workers are not allowed on game origins");
      return reply;
    }
  });
  app.addHook("onSend", async (_req, reply, payload) => {
    secure(reply);
    return payload;
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).type(TEXT).send("Not found"));
  app.setErrorHandler((err: FastifyError, req, reply) => {
    const status = typeof err.statusCode === "number" && err.statusCode >= 400 ? err.statusCode : 500;
    if (status >= 500) req.log.error({ err }, "gamehost error");
    return reply.code(status).type(TEXT).send(status >= 500 ? "Internal error" : "Bad request");
  });

  const notFound = (reply: FastifyReply) => reply.code(404).type(TEXT).send("Not found");

  const handler = async (req: FastifyRequest, reply: FastifyReply) => {
    // Caddy's on-demand TLS "ask" hook (called on loopback, so any Host): a certificate only for the games
    // host itself and for game hosts with an active build, so nobody can make the server request others.
    if (req.url.startsWith("/tls-allowed?")) {
      const domain = new URL(req.url, "http://x").searchParams.get("domain") ?? "";
      const asked = routeHost(domain, gamesHost);
      let ok = asked?.kind === "bare" || (asked?.kind === "game" && (await builds.get(asked.slug)) !== null);
      for (const other of config.tlsAskAlso) {
        if (ok) break;
        const u = new URL(other);
        u.searchParams.set("domain", domain);
        ok = await fetch(u, { signal: AbortSignal.timeout(2_000) }).then((r) => r.status === 200, () => false);
      }
      return reply.code(ok ? 200 : 404).header("cache-control", "no-store").type(TEXT).send(ok ? "ok" : "no");
    }
    const target = routeHost(req.headers.host, gamesHost);
    if (!target) return notFound(reply);
    const path = parseRequestPath(req.url);
    if (!path) return reply.code(400).type(TEXT).send("Bad request");

    if (target.kind === "bare") {
      if (path.raw === "/healthz") return reply.header("cache-control", "no-store").send({ ok: true, shim: SHIM_VERSION });
      return notFound(reply);
    }
    if (path.segments[0] === RESERVED_DIR) {
      if (`/${path.segments.join("/")}` !== SHIM_PATH || path.directory) return notFound(reply);
      reply.header("cache-control", REVALIDATE).header("etag", shimEtag);
      if (matchesEtag(req.headers["if-none-match"], shimEtag)) return reply.code(304).send();
      return reply.type("text/javascript; charset=utf-8").send(shim);
    }

    const record = await builds.get(target.slug);
    if (!record) return notFound(reply);
    const query = req.url.slice(path.raw.length);
    const [prefix, pinned = ""] = path.segments;
    if (prefix !== BUILD_PREFIX || !BUILD_ID_RE.test(pinned)) {
      // The page itself, or an absolute URL inside a game: the same path in the current build.
      const location = `/${BUILD_PREFIX}/${record.buildId}${path.raw}${query}`;
      return reply.code(302).header("location", location).header("cache-control", "no-store").send();
    }
    // The active build and the ones it replaced recently; never a build that was not made public.
    if (!isServable(record, pinned, Date.now())) return notFound(reply);
    const segments = path.segments.slice(2);
    if (segments.length === 0 && !path.directory) {
      return reply.code(301).header("location", `${path.raw}/${query}`).header("cache-control", IMMUTABLE).send();
    }
    const inBuild: RequestPath = { segments, directory: path.directory, raw: path.raw };
    return sendFile(req, reply, join(config.gamesDir, target.slug, pinned), pinned, inBuild, notFound);
  };
  // HEAD is registered explicitly: Fastify's automatic HEAD route would reset Content-Length to 0.
  app.route({ method: ["GET", "HEAD"], url: "/*", handler });

  return app;
}

async function sendFile(
  req: FastifyRequest,
  reply: FastifyReply,
  root: string,
  buildId: string,
  path: RequestPath,
  notFound: (reply: FastifyReply) => FastifyReply,
): Promise<FastifyReply> {
  const segments = path.directory ? [...path.segments, "index.html"] : path.segments;
  let real: string;
  try {
    // Resolve every link and check the result is still inside the build.
    const [r, rootReal] = await Promise.all([realpath(join(root, ...segments)), realpath(root)]);
    if (!r.startsWith(rootReal + sep)) return notFound(reply);
    real = r;
  } catch {
    return notFound(reply);
  }
  const fh = await open(real, "r").catch(() => null);
  if (!fh) return notFound(reply);
  let handedOff = false;
  try {
    const st = await fh.stat();
    if (st.isDirectory()) {
      // `/levels` -> `/levels/`, so the page's relative URLs resolve inside the folder.
      const index = await fh.close().then(() => open(join(real, "index.html"), "r").catch(() => null));
      handedOff = true;
      if (!index) return notFound(reply);
      await index.close();
      const query = req.url.slice(path.raw.length);
      return reply.code(301).header("location", `${path.raw}/${query}`).header("cache-control", IMMUTABLE).send();
    }
    if (!st.isFile()) return notFound(reply);

    const type = fileType(segments[segments.length - 1] ?? "");
    if (type.encoding) {
      reply.header("vary", "Accept-Encoding");
      // Never decoded here: a few bytes of brotli can expand to gigabytes. Every target browser accepts br and
      // gzip (Chrome even over plain http on localhost), so a client that does not gets 406, not our CPU.
      if (!accepts(req.headers["accept-encoding"], type.encoding)) {
        return reply.code(406).type(TEXT).send(`Not acceptable: this file is only served with Content-Encoding: ${type.encoding}`);
      }
    }
    const etag = `"${buildId}-${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    const lastModified = new Date(Math.floor(st.mtimeMs / 1000) * 1000);

    reply.header("content-type", type.contentType).header("etag", etag).header("last-modified", lastModified.toUTCString());

    if (notModified(req, etag, lastModified)) return reply.code(304).header("cache-control", IMMUTABLE).send();

    if (type.encoding) reply.header("content-encoding", type.encoding);
    reply.header("accept-ranges", "bytes");

    let start = 0;
    let end = st.size - 1;
    const range = ifRangeHolds(req, etag, lastModified) ? parseRange(req.headers.range, st.size) : null;
    if (range === "unsatisfiable") {
      return reply.code(416).header("content-range", `bytes */${st.size}`).send();
    }
    if (range) {
      [start, end] = range;
      reply.code(206).header("content-range", `bytes ${start}-${end}/${st.size}`);
    }
    reply.header("cache-control", IMMUTABLE).header("content-length", String(Math.max(0, end - start + 1)));
    if (req.method === "HEAD" || st.size === 0) return reply.send();
    handedOff = true;
    return reply.send(fh.createReadStream({ start, end }));
  } finally {
    if (!handedOff) await fh.close();
  }
}

/** Weak comparison of an If-None-Match list against one entity tag. */
function matchesEtag(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const bare = etag.replace(/^W\//, "");
  return header.split(",").some((t) => {
    const tag = t.trim();
    return tag === "*" || tag.replace(/^W\//, "") === bare;
  });
}

function notModified(req: FastifyRequest, etag: string, lastModified: Date): boolean {
  const inm = req.headers["if-none-match"];
  if (inm !== undefined) return matchesEtag(inm, etag);
  const ims = req.headers["if-modified-since"];
  if (!ims) return false;
  const since = Date.parse(ims);
  return Number.isFinite(since) && lastModified.getTime() <= since;
}

/** A Range applies only if If-Range is absent or still names this exact representation. */
function ifRangeHolds(req: FastifyRequest, etag: string, lastModified: Date): boolean {
  const header = req.headers["if-range"];
  const ifRange = Array.isArray(header) ? header[0] : header;
  if (!ifRange) return true;
  if (ifRange.startsWith('"') || ifRange.startsWith("W/")) return ifRange === etag;
  return Date.parse(ifRange) === lastModified.getTime();
}

/**
 * One `bytes=` range; multiple or malformed ranges are ignored (full response), as RFC 9110 allows.
 * No range of an empty file is satisfiable.
 */
export function parseRange(header: string | undefined, size: number): [number, number] | "unsatisfiable" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (size === 0) return "unsatisfiable";
  if (m[1] === "") {
    const suffix = Number(m[2]);
    if (suffix === 0) return "unsatisfiable";
    return [Math.max(0, size - suffix), size - 1];
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size) return "unsatisfiable";
  if (end < start) return null;
  return [start, end];
}

/** Whether Accept-Encoding allows a coding; no header at all means any coding is acceptable (RFC 9110). */
export function accepts(header: string | undefined, coding: string): boolean {
  if (header === undefined) return true;
  let star: boolean | undefined;
  for (const part of header.split(",")) {
    const [name = "", ...params] = part.trim().toLowerCase().split(";");
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    const ok = q === undefined || Number(q.slice(2)) > 0;
    if (name.trim() === coding) return ok;
    if (name.trim() === "*") star = ok;
  }
  return star ?? false;
}
