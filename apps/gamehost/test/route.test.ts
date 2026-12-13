import { describe, expect, it } from "vitest";
import { parseRequestPath, routeHost } from "../src/route";
import { accepts, parseRange } from "../src/server";
import { fileType } from "../src/mime";

describe("routeHost", () => {
  const G = "games.localhost";
  it("maps hosts to the bare games host or a game slug", () => {
    expect(routeHost("games.localhost:43002", G)).toEqual({ kind: "bare" });
    expect(routeHost("snake.games.localhost:43002", G)).toEqual({ kind: "game", slug: "snake" });
    expect(routeHost("SNAKE.Games.Localhost.", G)).toEqual({ kind: "game", slug: "snake" });
    expect(routeHost("my-game-2.games.localhost", G)).toEqual({ kind: "game", slug: "my-game-2" });
  });

  it("rejects other hosts and malformed slugs", () => {
    for (const h of [undefined, "", "localhost:43000", "evil.com", "gamesxlocalhost", "a.b.games.localhost", "-x.games.localhost", ".games.localhost", "x_y.games.localhost", "snake.games.localhost:abc", "[::1]:43002", "snake.games.localhost.evil.com"]) {
      expect(routeHost(h, G)).toBeNull();
    }
  });
});

describe("parseRequestPath", () => {
  it("decodes clean paths", () => {
    expect(parseRequestPath("/")).toEqual({ segments: [], directory: true, raw: "/" });
    expect(parseRequestPath("/index.html?v=3")).toEqual({ segments: ["index.html"], directory: false, raw: "/index.html" });
    expect(parseRequestPath("/levels/")).toEqual({ segments: ["levels"], directory: true, raw: "/levels/" });
    expect(parseRequestPath("/Build/My%20Game.wasm.br")?.segments).toEqual(["Build", "My Game.wasm.br"]);
    expect(parseRequestPath("/cafe%CC%81.png")?.segments).toEqual(["café.png"]);
    expect(parseRequestPath("/%252e%252e/x")?.segments).toEqual(["%2e%2e", "x"]); // decoded once only
  });

  it("rejects traversal in every encoding, empty segments, backslashes and bad escapes", () => {
    for (const url of [
      "/..", "/../secret", "/a/../../secret", "/./index.html", "/%2e%2e/secret", "/%2E%2E/secret", "/.%2e/secret", "/%2e/x",
      "/..%2fsecret", "/a%2f..%2f..%2fsecret", "/%5c..%5csecret", "/a\\..\\secret", "//index.html", "/a//b", "/%00", "/a%0a",
      "/%", "/%zz", "/%E0%A4%A", "index.html", "http://evil.com/x", "*",
    ]) {
      expect(parseRequestPath(url), url).toBeNull();
    }
  });
});

describe("helpers", () => {
  it("parses single byte ranges", () => {
    expect(parseRange(undefined, 10)).toBeNull();
    expect(parseRange("bytes=0-3", 10)).toEqual([0, 3]);
    expect(parseRange("bytes=5-", 10)).toEqual([5, 9]);
    expect(parseRange("bytes=-4", 10)).toEqual([6, 9]);
    expect(parseRange("bytes=-40", 10)).toEqual([0, 9]);
    expect(parseRange("bytes=8-100", 10)).toEqual([8, 9]);
    expect(parseRange("bytes=10-", 10)).toBe("unsatisfiable");
    expect(parseRange("bytes=-0", 10)).toBe("unsatisfiable");
    expect(parseRange("bytes=0-1,4-5", 10)).toBeNull();
    expect(parseRange("items=0-1", 10)).toBeNull();
    expect(parseRange("bytes=5-2", 10)).toBeNull();
  });

  it("finds no satisfiable range in an empty file", () => {
    for (const header of ["bytes=-5", "bytes=0-", "bytes=0-0", "bytes=-1"]) expect(parseRange(header, 0), header).toBe("unsatisfiable");
    expect(parseRange("bytes=0-1,2-3", 0)).toBeNull();
  });

  it("reads Accept-Encoding", () => {
    expect(accepts("gzip, deflate, br, zstd", "br")).toBe(true);
    expect(accepts("gzip, deflate", "br")).toBe(false);
    expect(accepts("br;q=0, gzip", "br")).toBe(false);
    expect(accepts("*", "br")).toBe(true);
    expect(accepts("identity", "gzip")).toBe(false);
    expect(accepts(undefined, "br")).toBe(true);
  });

  it("knows engine file types and precompressed variants", () => {
    expect(fileType("game.wasm")).toEqual({ contentType: "application/wasm" });
    expect(fileType("Build/game.wasm.br")).toEqual({ contentType: "application/wasm", encoding: "br" });
    expect(fileType("Build/game.framework.js.gz")).toEqual({ contentType: "text/javascript; charset=utf-8", encoding: "gzip" });
    expect(fileType("Build/game.data.br")).toEqual({ contentType: "application/octet-stream", encoding: "br" });
    expect(fileType("Build/game.unityweb")).toEqual({ contentType: "application/octet-stream" });
    expect(fileType("game.mem")).toEqual({ contentType: "application/octet-stream" });
    expect(fileType("icon.svgz")).toEqual({ contentType: "image/svg+xml", encoding: "gzip" });
    expect(fileType("saves.tar.gz")).toEqual({ contentType: "application/gzip" });
    expect(fileType("README")).toEqual({ contentType: "application/octet-stream" });
    expect(fileType(".gz")).toEqual({ contentType: "application/octet-stream" });
    expect(fileType("INDEX.HTML")).toEqual({ contentType: "text/html; charset=utf-8" });
    // A compressed page would render without the shim, so it is never served as a page.
    expect(fileType("index.html.gz")).toEqual({ contentType: "application/gzip" });
    expect(fileType("menu.HTM.br")).toEqual({ contentType: "application/octet-stream" });
  });
});
