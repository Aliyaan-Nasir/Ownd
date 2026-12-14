// @vitest-environment node
// Node, not jsdom: the check uses Blob streams, DecompressionStream and WebCrypto, which jsdom lacks.
import { describe, expect, it } from "vitest";
import { checkBuild, externalHosts, findEntry, formatBytes, readCentralDirectory, unsafePath } from "../lib/dev/zip";
import { makeZip, sampleBuild } from "./zipfixture";


const blob = (u: Uint8Array) => new Blob([u as BlobPart], { type: "application/zip" });

describe("build check", () => {
  it("accepts a small HTML5 build and reports files, size, entry and hash", async () => {
    const { report, errors } = await checkBuild(blob(sampleBuild()), "game.zip");
    expect(errors).toEqual([]);
    expect(report.files).toBe(3);
    expect(report.entry).toBe("index.html");
    expect(report.bytes).toBeGreaterThan(2048);
    expect(report.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(report.externalHosts).toEqual([]); // the SVG namespace is ignored
    expect(report.warnings).toEqual([]);
  });

  it("finds index.html inside a single top-level folder", async () => {
    const zip = makeZip([
      { name: "build/index.html", data: "<html></html>" },
      { name: "build/main.js", data: "1" },
    ]);
    const { report, errors } = await checkBuild(blob(zip), "build.zip");
    expect(errors).toEqual([]);
    expect(report.entry).toBe("build/index.html");
  });

  it("blocks a build without index.html", async () => {
    const zip = makeZip([{ name: "main.js", data: "1" }]);
    const { errors } = await checkBuild(blob(zip), "x.zip");
    expect(errors).toContain("No index.html found at the top of the archive.");
  });

  it("blocks path traversal and symlinks", async () => {
    const zip = makeZip([
      { name: "index.html", data: "<html></html>" },
      { name: "../escape.js", data: "1" },
      { name: "link", data: "/etc/passwd", symlink: true },
    ]);
    const { errors } = await checkBuild(blob(zip), "x.zip");
    expect(errors.some((e) => e.startsWith("Unsafe paths are not allowed: ../escape.js"))).toBe(true);
    expect(errors.some((e) => e.startsWith("Symbolic links are not allowed: link"))).toBe(true);
  });

  it("lists external hosts found in deflated scripts and stored HTML, asking for them to be bundled", async () => {
    const zip = makeZip([
      { name: "index.html", data: '<link href="https://fonts.googleapis.com/css?family=X"><script src="//cdn.example.net/lib.js"></script>' },
      { name: "game.js", data: 'fetch("https://api.analytics.io/v1/track"); const ns = "http://www.w3.org/2000/svg";', method: 8 },
    ]);
    const { report, errors } = await checkBuild(blob(zip), "x.zip");
    expect(errors).toEqual([]);
    expect(report.externalHosts).toEqual(["api.analytics.io", "cdn.example.net", "fonts.googleapis.com"]);
    expect(report.warnings.some((w) => w.startsWith("Loads files from 3 other sites"))).toBe(true);
  });

  it("warns about server-side files and rejects files that are not zips", async () => {
    const zip = makeZip([
      { name: "index.html", data: "<html></html>" },
      { name: "api.php", data: "<?php ?>" },
    ]);
    const a = await checkBuild(blob(zip), "x.zip");
    expect(a.report.warnings.some((w) => w.includes("api.php will not run"))).toBe(true);
    const b = await checkBuild(new Blob(["hello"]), "notes.txt");
    expect(b.errors).toContain("Upload a .zip of your HTML5 build.");
    expect(b.errors).toContain("This file is not a ZIP archive.");
  });

  it("helpers", () => {
    expect(unsafePath("a/../b")).toBe(true);
    expect(unsafePath("/abs")).toBe(true);
    expect(unsafePath("C:/x")).toBe(true);
    expect(unsafePath("a/b.js")).toBe(false);
    expect(findEntry(["a/index.html", "b/index.html"])).toBeNull();
    expect(externalHosts("see https://github.com/x and https://cdn.jsdelivr.net/npm/y")).toEqual(["cdn.jsdelivr.net"]);
    expect(readCentralDirectory(sampleBuild().buffer as ArrayBuffer).map((e) => e.name)).toEqual(["index.html", "game.js", "assets/", "assets/sprites.png"]);
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});
