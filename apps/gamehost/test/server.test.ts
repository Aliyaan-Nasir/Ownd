import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { activateBuild, importDirectory } from "@ownd/builds";
import { SHIM_PATH, SHIM_SCRIPT_TAG } from "@ownd/shim";
import { buildServer, loadConfig, type GamehostConfig } from "../src/server";

const PLAY_ORIGIN = "http://localhost:43000";
const GAME = "snake.games.localhost:43002";
const IMMUTABLE = "public, max-age=31536000, immutable";
/** The five ports handed to this stream for its own test servers; the first free one is used. */
const RAW_PORTS = [43_070, 43_071, 43_072, 43_073, 43_074];

async function listenOnFreePort(server: FastifyInstance): Promise<number> {
  for (const port of RAW_PORTS) {
    try {
      await server.listen({ port, host: "127.0.0.1" });
      return port;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
    }
  }
  throw new Error(`all test ports ${RAW_PORTS.join(", ")} are busy`);
}

const WASM = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...Array.from({ length: 64 }, (_, i) => i)]);
const DATA = Buffer.alloc(4_096, 0x2a);
const SVG = "<svg xmlns='http://www.w3.org/2000/svg'/>";
const LONG_NAME = `${"x".repeat(150)}.png`;

let work: string;
let config: GamehostConfig;
let app: FastifyInstance;
let port: number;
let buildId: string;
/** Where the active snake build is served. */
let B: string;

const get = (url: string, headers: Record<string, string> = {}, host = GAME) =>
  app.inject({ method: "GET", url, headers: { host, ...headers } });

/** Sends raw bytes over a real socket (no URL normalization, real header limits) and returns the raw response. */
const raw = (path: string, headers = "", host = GAME) =>
  new Promise<string>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\n${headers}Connection: close\r\n\r\n`);
    });
    let data = "";
    socket.on("data", (c) => (data += c.toString("latin1")));
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
  });

function expectSecure(res: LightMyRequestResponse): void {
  expect(res.headers["cross-origin-embedder-policy"]).toBe("require-corp");
  expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
  expect(res.headers["content-security-policy"]).toBe(`frame-ancestors ${PLAY_ORIGIN}`);
  expect(res.headers["x-content-type-options"]).toBe("nosniff");
  expect(res.headers["referrer-policy"]).toBe("no-referrer");
  expect(res.headers["set-cookie"]).toBeUndefined();
  expect(res.headers["service-worker-allowed"]).toBeUndefined();
}

function writeTree(root: string, files: Record<string, string | Buffer>): void {
  for (const [name, data] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), data);
  }
}

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), "ownd-gamehost-"));
  const src = join(work, "src");
  writeTree(src, {
    "index.html": `<!DOCTYPE html><html><head><title>Snake</title></head><body><script src="js/game.js"></script></body></html>`,
    "js/game.js": "console.log('snake');",
    "css/style.css": "body{margin:0}",
    "levels/index.html": "<p>levels</p>",
    "levels/1.json": '{"walls":[]}',
    "Build/game.wasm": WASM,
    "Build/game.wasm.br": brotliCompressSync(WASM),
    "Build/game.data.gz": gzipSync(DATA),
    "Build/game.framework.js.br": brotliCompressSync("var framework = 1;"),
    "Build/game.data": DATA,
    "Build/game.mem": Buffer.from([1, 2, 3]),
    "Build/legacy.unityweb": Buffer.from([4, 5, 6]),
    "assets/music.mp3": Buffer.from("ID3fake-mp3-bytes"),
    "assets/icon.svg": SVG,
    "assets/icon.svgz": gzipSync(SVG),
    "assets/empty.txt": "",
    "assets/café.png": Buffer.from([0x89, 0x50]),
    "assets/blob.xyz": "opaque",
    [`assets/${LONG_NAME}`]: "long",
  });
  config = { ...loadConfig({ GAMES_DIR: join(work, "games") }) };
  const built = await importDirectory({ srcDir: src, gamesDir: config.gamesDir, slug: "snake" });
  buildId = built.buildId;
  B = `/b/${buildId}`;
  await activateBuild(config.gamesDir, "snake", buildId);
  // A build that exists but was never activated.
  await importDirectory({ srcDir: src, gamesDir: config.gamesDir, slug: "pong" });
  // Secrets next to and above the build that traversal must never reach.
  writeFileSync(join(config.gamesDir, "secret.txt"), "TOP-SECRET");
  writeFileSync(join(config.gamesDir, "snake", "secret.txt"), "TOP-SECRET");
  // A link planted inside the build after extraction must not lead outside it.
  symlinkSync(join(config.gamesDir, "secret.txt"), join(built.dir, "planted.txt"));
  // A compressed page from before uploads refused them.
  writeFileSync(join(built.dir, "legacy.html.gz"), gzipSync("<script>noShim()</script>"));
  app = await buildServer(config);
  port = await listenOnFreePort(app);
});

afterAll(async () => {
  await app?.close();
  rmSync(work, { recursive: true, force: true });
});

describe("config", () => {
  it("has the documented defaults", () => {
    const c = loadConfig({});
    expect(c.gamesDir.endsWith("/var/games")).toBe(true);
    expect(c.gamesBaseUrl).toBe("http://games.localhost:43002");
    expect(c.playOrigins).toEqual(["http://localhost:43000"]);
    expect(c.port).toBe(43002);
    expect(c.host).toBe("127.0.0.1");
    expect(() => loadConfig({ PLAY_ORIGIN: "http://localhost:43000/" })).toThrow();
    expect(() => loadConfig({ PORT: "http" })).toThrow();
  });

  it("reads PLAY_ORIGIN as one origin or a comma-separated list, the primary first", () => {
    expect(loadConfig({ PLAY_ORIGIN: "https://tryownd.site" }).playOrigins).toEqual(["https://tryownd.site"]);
    expect(loadConfig({ PLAY_ORIGIN: "https://tryownd.site, https://ownd-rose.vercel.app" }).playOrigins).toEqual([
      "https://tryownd.site",
      "https://ownd-rose.vercel.app",
    ]);
  });

  it("refuses a PLAY_ORIGIN list with a bad, empty or repeated entry", () => {
    expect(() => loadConfig({ PLAY_ORIGIN: "" })).toThrow(/PLAY_ORIGIN: empty entry/);
    expect(() => loadConfig({ PLAY_ORIGIN: "https://tryownd.site," })).toThrow(/PLAY_ORIGIN: empty entry/);
    expect(() => loadConfig({ PLAY_ORIGIN: "https://tryownd.site,https://ownd-rose.vercel.app/" })).toThrow(/PLAY_ORIGIN: origin must be an exact/);
    expect(() => loadConfig({ PLAY_ORIGIN: "https://tryownd.site,ownd-rose.vercel.app" })).toThrow(/PLAY_ORIGIN: origin/);
    expect(() => loadConfig({ PLAY_ORIGIN: "https://tryownd.site;https://ownd-rose.vercel.app" })).toThrow(/PLAY_ORIGIN: origin/);
    expect(() => loadConfig({ PLAY_ORIGIN: "https://tryownd.site,https://tryownd.site" })).toThrow(/is listed twice/);
  });
});

describe("security headers", () => {
  it("are on every kind of response", async () => {
    const responses = [
      await get(`${B}/`),
      await get(`${B}/js/game.js`),
      await get(`${B}/missing.js`),
      await get("/"),
      await get("/", {}, "nope.games.localhost:43002"),
      await get("/", {}, "evil.example.com"),
      await get("/healthz", {}, "games.localhost:43002"),
      await get(SHIM_PATH),
      await get("//index.html"),
      await get("/%zz"),
      await get(`${B}/levels`),
      await get(`${B}/js/game.js`, { range: "bytes=999999-" }),
      await get(`${B}/Build/game.wasm.br`, { "accept-encoding": "identity" }),
      await get(`${B}/sw.js`, { "service-worker": "script" }),
      await app.inject({ method: "HEAD", url: `${B}/`, headers: { host: GAME } }),
      await app.inject({ method: "POST", url: "/", headers: { host: GAME } }),
    ];
    const first = responses[1];
    responses.push(await get(`${B}/js/game.js`, { "if-none-match": String(first?.headers.etag) }));
    expect(responses.map((r) => r.statusCode)).toEqual([200, 200, 404, 302, 404, 404, 200, 200, 400, 400, 301, 416, 406, 403, 200, 404, 304]);
    for (const res of responses) expectSecure(res);
  });
});

describe("serving builds", () => {
  it("serves the build's index.html with the shim injected", async () => {
    const res = await get(`${B}/`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(res.body.startsWith(`<!DOCTYPE html><html><head>${SHIM_SCRIPT_TAG}<title>`)).toBe(true);
    expect((await get(`${B}/index.html`)).body).toBe(res.body);
  });

  it("sends correct MIME types", async () => {
    const types: Record<string, string> = {
      "/js/game.js": "text/javascript; charset=utf-8",
      "/css/style.css": "text/css; charset=utf-8",
      "/levels/1.json": "application/json; charset=utf-8",
      "/Build/game.wasm": "application/wasm",
      "/Build/game.data": "application/octet-stream",
      "/Build/game.mem": "application/octet-stream",
      "/Build/legacy.unityweb": "application/octet-stream",
      "/assets/music.mp3": "audio/mpeg",
      "/assets/icon.svg": "image/svg+xml",
      "/assets/blob.xyz": "application/octet-stream",
      "/assets/caf%C3%A9.png": "image/png",
      [`/assets/${LONG_NAME}`]: "image/png",
    };
    for (const [url, type] of Object.entries(types)) {
      const res = await get(`${B}${url}`);
      expect(res.statusCode, url).toBe(200);
      expect(res.headers["content-type"], url).toBe(type);
      expect(res.headers["content-encoding"], url).toBeUndefined();
    }
    expect((await get(`${B}/Build/game.wasm`)).rawPayload).toEqual(WASM);
  });

  it("serves precompressed Unity files with their inner type and Content-Encoding", async () => {
    const br = await get(`${B}/Build/game.wasm.br`, { "accept-encoding": "gzip, deflate, br" });
    expect(br.statusCode).toBe(200);
    expect(br.headers["content-type"]).toBe("application/wasm");
    expect(br.headers["content-encoding"]).toBe("br");
    expect(br.headers.vary).toBe("Accept-Encoding");
    expect(br.rawPayload).toEqual(brotliCompressSync(WASM));

    const js = await get(`${B}/Build/game.framework.js.br`, { "accept-encoding": "br" });
    expect(js.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(js.headers["content-encoding"]).toBe("br");

    const gz = await get(`${B}/Build/game.data.gz`, { "accept-encoding": "gzip" });
    expect(gz.headers["content-type"]).toBe("application/octet-stream");
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(gz.rawPayload).toEqual(gzipSync(DATA));

    // No Accept-Encoding at all means any coding is acceptable (RFC 9110).
    expect((await get(`${B}/assets/icon.svgz`)).headers["content-encoding"]).toBe("gzip");
  });

  it("never decodes on the fly: a client without the file's coding gets 406", async () => {
    for (const [url, acceptEncoding] of [
      ["/Build/game.wasm.br", "gzip, deflate"],
      ["/Build/game.wasm.br", "identity"],
      ["/Build/game.data.gz", "br;q=1, gzip;q=0"],
      ["/assets/icon.svgz", "identity"],
    ] as const) {
      for (const method of ["GET", "HEAD"] as const) {
        const res = await app.inject({ method, url: `${B}${url}`, headers: { host: GAME, "accept-encoding": acceptEncoding } });
        expect(res.statusCode, `${method} ${url}`).toBe(406);
        expect(res.headers.vary).toBe("Accept-Encoding");
        expect(res.headers["content-encoding"]).toBeUndefined();
        expect(res.headers["cache-control"]).toBeUndefined();
        expect(res.rawPayload.includes(WASM)).toBe(false);
      }
    }
  });

  it("never serves a compressed page as a page", async () => {
    const res = await get(`${B}/legacy.html.gz`, { "accept-encoding": "gzip" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/gzip");
    expect(res.headers["content-encoding"]).toBeUndefined();
  });

  it("redirects a folder to its slash form and serves its index", async () => {
    const res = await get(`${B}/levels?from=menu`);
    expect(res.statusCode).toBe(301);
    expect(res.headers.location).toBe(`${B}/levels/?from=menu`);
    const page = await get(`${B}/levels/`);
    expect(page.statusCode).toBe(200);
    expect(page.body).toBe(`<head>${SHIM_SCRIPT_TAG}</head><p>levels</p>`);
    expect((await get(`${B}/js/`)).statusCode).toBe(404);
    const root = await get(`${B}?x=1`);
    expect(root.statusCode).toBe(301);
    expect(root.headers.location).toBe(`${B}/?x=1`);
  });

  it("caches build files forever and still answers conditional requests", async () => {
    const res = await get(`${B}/js/game.js`);
    expect(res.headers["cache-control"]).toBe(IMMUTABLE);
    expect(String(res.headers.etag)).toContain(buildId);
    expect(res.headers["last-modified"]).toBeDefined();
    const byTag = await get(`${B}/js/game.js`, { "if-none-match": `W/"nope", ${String(res.headers.etag)}` });
    expect(byTag.statusCode).toBe(304);
    expect(byTag.body).toBe("");
    expect(byTag.headers.etag).toBe(res.headers.etag);
    expect(byTag.headers["cache-control"]).toBe(IMMUTABLE);
    const byDate = await get(`${B}/js/game.js`, { "if-modified-since": String(res.headers["last-modified"]) });
    expect(byDate.statusCode).toBe(304);
    const stale = await get(`${B}/js/game.js`, { "if-none-match": '"old"', "if-modified-since": String(res.headers["last-modified"]) });
    expect(stale.statusCode).toBe(200);
    // Only real files are cached: never a miss, a redirect to the current build, or the shim.
    expect((await get(`${B}/missing.js`)).headers["cache-control"]).toBeUndefined();
    expect((await get("/js/game.js")).headers["cache-control"]).toBe("no-store");
    expect((await get(SHIM_PATH)).headers["cache-control"]).toBe("no-cache");
  });

  it("answers byte ranges for media", async () => {
    const part = await get(`${B}/assets/music.mp3`, { range: "bytes=0-2" });
    expect(part.statusCode).toBe(206);
    expect(part.headers["content-range"]).toBe("bytes 0-2/17");
    expect(part.headers["content-length"]).toBe("3");
    expect(part.body).toBe("ID3");
    const tail = await get(`${B}/assets/music.mp3`, { range: "bytes=-5" });
    expect(tail.body).toBe("bytes");
    const changed = await get(`${B}/assets/music.mp3`, { range: "bytes=0-2", "if-range": '"other"' });
    expect(changed.statusCode).toBe(200);
    expect(changed.body).toBe("ID3fake-mp3-bytes");
    const past = await get(`${B}/assets/music.mp3`, { range: "bytes=50-" });
    expect(past.statusCode).toBe(416);
    expect(past.headers["content-range"]).toBe("bytes */17");
    expect(past.headers["cache-control"]).toBeUndefined();
  });

  it("answers 416 for any range of an empty file", async () => {
    for (const range of ["bytes=-5", "bytes=0-"]) {
      const res = await get(`${B}/assets/empty.txt`, { range });
      expect(res.statusCode, range).toBe(416);
      expect(res.headers["content-range"]).toBe("bytes */0");
    }
    const whole = await get(`${B}/assets/empty.txt`);
    expect(whole.statusCode).toBe(200);
    expect(whole.headers["content-length"]).toBe("0");
  });

  it("answers HEAD with headers only", async () => {
    const res = await app.inject({ method: "HEAD", url: `${B}/Build/game.wasm`, headers: { host: GAME } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/wasm");
    expect(res.headers["content-length"]).toBe(String(WASM.length));
    expect(res.body).toBe("");
  });
});

describe("pinning a page load to its build", () => {
  const T = "tetris.games.localhost:43002";
  const ids: Record<"a" | "b" | "c", string> = { a: "", b: "", c: "" };

  beforeAll(async () => {
    for (const v of ["a", "b", "c"] as const) {
      const src = join(work, `tetris-${v}`);
      writeTree(src, { "index.html": `<script src="js/game.js"></script>`, "js/game.js": `build("${v}")`, [`only-${v}.txt`]: v });
      ids[v] = (await importDirectory({ srcDir: src, gamesDir: config.gamesDir, slug: "tetris" })).buildId;
    }
    await activateBuild(config.gamesDir, "tetris", ids.a);
  });

  it("redirects every unpinned path to the same path in the current build", async () => {
    const page = await get("/", {}, T);
    expect(page.statusCode).toBe(302);
    expect(page.headers.location).toBe(`/b/${ids.a}/`);
    expect(page.headers["cache-control"]).toBe("no-store");
    expect((await get("/js/game.js?v=2&x=%2F", {}, T)).headers.location).toBe(`/b/${ids.a}/js/game.js?v=2&x=%2F`);
    expect((await get("/index.html", {}, T)).headers.location).toBe(`/b/${ids.a}/index.html`);
    // A game folder that happens to be named `b` is not a build id, so it is a path like any other.
    expect((await get("/b/sprites/hero.png", {}, T)).headers.location).toBe(`/b/${ids.a}/b/sprites/hero.png`);
    expect((await get(`/b/${ids.a}/js/game.js`, {}, T)).body).toBe(`build("a")`);
  });

  it("keeps serving a loaded page's own build after another is activated", async () => {
    await activateBuild(config.gamesDir, "tetris", ids.b);
    // New page loads get the new build at once.
    expect((await get("/", {}, T)).headers.location).toBe(`/b/${ids.b}/`);
    // A page loaded from A still gets A's files, never a mix of A and B.
    const old = await get(`/b/${ids.a}/js/game.js`, {}, T);
    expect(old.statusCode).toBe(200);
    expect(old.body).toBe(`build("a")`);
    expect((await get(`/b/${ids.a}/only-a.txt`, {}, T)).statusCode).toBe(200);
    expect((await get(`/b/${ids.a}/only-b.txt`, {}, T)).statusCode).toBe(404);
    expect((await get(`/b/${ids.b}/js/game.js`, {}, T)).body).toBe(`build("b")`);
    // A build that was never active is never served, even though it is on disk.
    expect((await get(`/b/${ids.c}/`, {}, T)).statusCode).toBe(404);
    expect((await get(`/b/${ids.c}/js/game.js`, {}, T)).statusCode).toBe(404);
    // Build ids are per game.
    expect((await get(`/b/${ids.a}/js/game.js`)).statusCode).toBe(404);
    expect((await get(`${B}/js/game.js`, {}, T)).statusCode).toBe(404);
  });
});

describe("refusals", () => {
  it("404s unknown games, games without an active build, other hosts and missing files", async () => {
    expect((await get("/", {}, "nope.games.localhost:43002")).statusCode).toBe(404);
    expect((await get("/", {}, "pong.games.localhost:43002")).statusCode).toBe(404);
    expect((await get("/", {}, "snake.other.localhost")).statusCode).toBe(404);
    expect((await get("/", {}, "Bad_Slug.games.localhost")).statusCode).toBe(404);
    expect((await get(`${B}/nope.js`)).statusCode).toBe(404);
    expect((await get(`${B}/current.json`)).statusCode).toBe(404);
    expect((await get(`${B}/healthz`)).statusCode).toBe(404); // a game path, not the health check
    expect((await get("/", {}, "games.localhost:43002")).statusCode).toBe(404);
  });

  it("refuses traversal that survives URL normalization, and links out of the build", async () => {
    for (const url of ["/..%2fsecret.txt", "/..%2f..%2fsecret.txt", "/%5c..%5csecret.txt", "//secret.txt", "/js//game.js", "/%00", "/js/%2e%2e%2f%2e%2e%2fsecret.txt", `${B}/..%2f..%2fsecret.txt`]) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(400);
      expect(res.body).not.toContain("TOP-SECRET");
    }
    // inject resolves dot segments, so these become plain paths: redirected into the build, or missing there.
    for (const url of ["/js/../../secret.txt", "/%2e%2e/%2e%2e/secret.txt", "/%252e%252e/secret.txt", `${B}/js/../../secret.txt`, `${B}/planted.txt`, `${B}/%252e%252e/secret.txt`]) {
      const res = await get(url);
      expect([302, 404], url).toContain(res.statusCode);
      expect(res.body).not.toContain("TOP-SECRET");
    }
    expect((await get(`${B}/planted.txt`)).statusCode).toBe(404);
  });

  it("refuses raw traversal sent over a real socket", async () => {
    for (const path of ["/../secret.txt", "/../../secret.txt", "/js/../../secret.txt", "/%2e%2e/%2e%2e/secret.txt", "/.%2E/secret.txt", "/./index.html", "/..\\..\\secret.txt", "/js/%2e%2e/%2e%2e/current.json", `${B}/../../secret.txt`, `${B}/%2e%2e/current.json`]) {
      const res = await raw(path);
      expect(res, path).toMatch(/^HTTP\/1\.1 400 /);
      expect(res).not.toContain("TOP-SECRET");
    }
    expect(await raw("/")).toMatch(/^HTTP\/1\.1 302 /);
    expect(await raw(`${B}/`)).toMatch(/^HTTP\/1\.1 200 /);
  });

  it("refuses service worker scripts on every path, so no worker can outlive a rollback", async () => {
    for (const url of ["/", "/sw.js", `${B}/sw.js`, `${B}/js/game.js`, SHIM_PATH]) {
      const res = await get(url, { "service-worker": "script" });
      expect(res.statusCode, url).toBe(403);
      expectSecure(res);
    }
    expect((await get(`${B}/js/game.js`)).statusCode).toBe(200);
  });
});

describe("cookies", () => {
  it("serves players whose browsers send huge cookies another game set", async () => {
    const big = `Cookie: junk=${"x".repeat(17 * 1024)}\r\n`;
    expect(await raw(`${B}/js/game.js`, big)).toMatch(/^HTTP\/1\.1 200 /);
    expect(await raw("/", big)).toMatch(/^HTTP\/1\.1 302 /);
    // Still bounded.
    expect(await raw(`${B}/js/game.js`, `Cookie: junk=${"x".repeat(70 * 1024)}\r\n`)).toMatch(/^HTTP\/1\.1 431 /);
  });

  it("drops the Cookie header before anything reads it", async () => {
    const other = await buildServer(config);
    let seen: unknown = "unset";
    other.addHook("preHandler", async (req) => {
      seen = req.headers.cookie;
    });
    const res = await other.inject({ method: "GET", url: `${B}/js/game.js`, headers: { host: GAME, cookie: "a=1" } });
    expect(res.statusCode).toBe(200);
    expect(seen).toBeUndefined();
    await other.close();
  });
});

describe("shim and health", () => {
  it("serves the shim with the parent origin baked in on any game origin", async () => {
    const res = await get(SHIM_PATH, {}, "anything.games.localhost:43002");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(res.headers["cache-control"]).toBe("no-cache");
    expect(res.body).toContain(JSON.stringify(PLAY_ORIGIN));
    expect((await get(SHIM_PATH, { "if-none-match": String(res.headers.etag) })).statusCode).toBe(304);
    expect((await get("/__ownd/other.js")).statusCode).toBe(404);
    expect((await get(`${B}${SHIM_PATH}`)).statusCode).toBe(404);
    expect((await get(SHIM_PATH, {}, "games.localhost:43002")).statusCode).toBe(404);
  });

  it("bakes a configured play origin", async () => {
    const other = await buildServer({ ...config, playOrigins: ["https://play.ownd.test"] });
    const res = await other.inject({ method: "GET", url: SHIM_PATH, headers: { host: GAME } });
    expect(res.body).toContain('"https://play.ownd.test"');
    expect(res.body).not.toContain(PLAY_ORIGIN);
    expect(res.headers["content-security-policy"]).toBe("frame-ancestors https://play.ownd.test");
    await other.close();
  });

  it("lets every configured play origin frame games and bakes them all into the shim", async () => {
    const origins = ["https://tryownd.site", "https://ownd-rose.vercel.app"];
    const other = await buildServer({ ...config, playOrigins: origins });
    const shim = await other.inject({ method: "GET", url: SHIM_PATH, headers: { host: GAME } });
    for (const o of origins) expect(shim.body).toContain(JSON.stringify(o));
    expect(shim.body).not.toContain(PLAY_ORIGIN);
    for (const res of [shim, await other.inject({ method: "GET", url: `${B}/`, headers: { host: GAME } }), await other.inject({ method: "GET", url: "/nope", headers: { host: "nobody.games.localhost:43002" } })]) {
      expect(res.headers["content-security-policy"]).toBe("frame-ancestors https://tryownd.site https://ownd-rose.vercel.app");
    }
    await other.close();
  });

  it("reports health on the bare games host", async () => {
    const res = await get("/healthz", {}, "games.localhost:43002");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true });
  });
});

describe("on-demand TLS ask hook", () => {
  // Caddy calls the hook on loopback, so the Host is 127.0.0.1, not a games host.
  const ask = (domain: string) => get(`/tls-allowed?domain=${encodeURIComponent(domain)}`, {}, "127.0.0.1:43002");
  it("allows the games host and games with an active build only", async () => {
    expect((await ask("games.localhost:43002")).statusCode).toBe(200);
    expect((await ask("snake.games.localhost:43002")).statusCode).toBe(200);
    expect((await ask("pong.games.localhost:43002")).statusCode).toBe(404); // never activated
    expect((await ask("nosuch.games.localhost:43002")).statusCode).toBe(404);
    expect((await ask("evil.example.com")).statusCode).toBe(404);
  });
});

describe("on-demand TLS ask hook: another game host's domains", () => {
  it("asks the other host only for domains it does not know itself", async () => {
    const { createServer } = await import("node:http");
    const asked: string[] = [];
    const other = createServer((req, res) => {
      const d = new URL(req.url ?? "/", "http://x").searchParams.get("domain") ?? "";
      asked.push(d);
      res.statusCode = d === "cube.games.main.localhost:43006" ? 200 : 404;
      res.end();
    });
    await new Promise<void>((r) => other.listen(43085, "127.0.0.1", () => r()));
    const chained = await buildServer({ ...config, tlsAskAlso: ["http://127.0.0.1:43085/tls-allowed"] });
    try {
      const ask = (domain: string) => chained.inject({ method: "GET", url: `/tls-allowed?domain=${encodeURIComponent(domain)}`, headers: { host: "127.0.0.1:43002" } });
      expect((await ask("snake.games.localhost:43002")).statusCode).toBe(200);
      expect((await ask("cube.games.main.localhost:43006")).statusCode).toBe(200);
      expect((await ask("evil.example.com")).statusCode).toBe(404);
      expect(asked).toEqual(["cube.games.main.localhost:43006", "evil.example.com"]);
    } finally {
      await chained.close();
      await new Promise<void>((r) => other.close(() => r()));
    }
    expect(() => loadConfig({ TLS_ASK_ALSO: "https://evil.example/tls" })).toThrow(/loopback/);
  });
});
