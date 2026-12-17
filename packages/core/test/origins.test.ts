import { describe, expect, it } from "vitest";
import { assertOrigin, parseOrigins } from "../src";

describe("assertOrigin", () => {
  it("returns an exact http(s) origin and throws on anything else", () => {
    expect(assertOrigin("https://tryownd.site")).toBe("https://tryownd.site");
    expect(assertOrigin("http://localhost:43000")).toBe("http://localhost:43000");
    for (const bad of ["tryownd.site", "https://tryownd.site/", "https://tryownd.site/play", "HTTPS://tryownd.site", "ftp://x.example", "*", ""]) {
      expect(() => assertOrigin(bad), bad).toThrow(/origin/);
    }
  });
});

describe("parseOrigins", () => {
  it("keeps a single origin unchanged", () => {
    expect(parseOrigins("http://localhost:43000")).toEqual(["http://localhost:43000"]);
  });

  it("parses a comma-separated list in order, primary first, ignoring spaces around entries", () => {
    expect(parseOrigins("https://tryownd.site,https://ownd-rose.vercel.app")).toEqual(["https://tryownd.site", "https://ownd-rose.vercel.app"]);
    expect(parseOrigins(" https://a.example , https://b.example ")).toEqual(["https://a.example", "https://b.example"]);
  });

  it("names the variable and the problem", () => {
    expect(() => parseOrigins("")).toThrow(/PLAY_ORIGIN: empty entry/);
    expect(() => parseOrigins("https://a.example,")).toThrow(/PLAY_ORIGIN: empty entry/);
    expect(() => parseOrigins("https://a.example,,https://b.example")).toThrow(/empty entry/);
    expect(() => parseOrigins("https://a.example,https://b.example/")).toThrow(/PLAY_ORIGIN: origin must be an exact http\(s\) origin .* https:\/\/b\.example\//);
    expect(() => parseOrigins("https://a.example https://b.example")).toThrow(/PLAY_ORIGIN: origin/);
    expect(() => parseOrigins("https://a.example,https://a.example")).toThrow(/PLAY_ORIGIN: https:\/\/a\.example is listed twice/);
    expect(() => parseOrigins("nope", "X")).toThrow(/^X: origin is not a URL: nope$/);
  });
});
