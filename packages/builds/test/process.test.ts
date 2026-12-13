import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SHIM_SCRIPT_TAG } from "@ownd/shim";
import {
  BUILD_ID_RE,
  BuildError,
  CURRENT_FILE,
  MAX_ENTRIES,
  activateBuild,
  currentBuild,
  importDirectory,
  isServable,
  processBuild,
  readCurrent,
  RETIRED_GRACE_MS,
  type BuildErrorCode,
} from "../src/index";
import { PAGE, makeZip, type ZipItem } from "./zip";

let work: string;
let gamesDir: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "ownd-builds-"));
  gamesDir = join(work, "games");
});
afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

/** `mib` MiB of zeros as brotli: a few KB that a browser would decode in full. Quality 1 keeps the test fast. */
const brotliBomb = (mib: number) => brotliCompressSync(Buffer.alloc(mib * 1024 * 1024), { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 1 } });
/** Text that deflate cannot shrink much, so the zip itself is no bomb. */
function noise(bytes: number): string {
  const out = Buffer.alloc(bytes);
  let x = 2463534242;
  for (let i = 0; i < bytes; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = 97 + ((x >>> 0) % 26);
  }
  return out.toString("latin1");
}

const GAME_JS = "requestAnimationFrame(function loop(){ requestAnimationFrame(loop) });";
const game = (extra: ZipItem[] = []): ZipItem[] => [
  { name: "index.html", data: PAGE },
  { name: "js/", data: "" },
  { name: "js/game.js", data: GAME_JS },
  { name: "assets/hero.png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]) },
  ...extra,
];

async function rejects(items: ZipItem[] | Buffer, code: BuildErrorCode, maxBytes?: number): Promise<BuildError> {
  const zip = Buffer.isBuffer(items) ? items : makeZip(items);
  const err = await processBuild({ zip, gamesDir, slug: "snake", maxBytes }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(BuildError);
  expect((err as BuildError).code).toBe(code);
  // A rejected upload leaves nothing behind: no build, no temp folder, nothing outside.
  expect(existsSync(join(gamesDir, "snake")) ? readdirSync(join(gamesDir, "snake")) : []).toEqual([]);
  expect(readdirSync(work)).toEqual(existsSync(gamesDir) ? ["games"] : []);
  return err as BuildError;
}

describe("processBuild", () => {
  it("extracts a valid zip, injects the shim and reports it", async () => {
    const zip = makeZip(game([{ name: "about.htm", data: "<p>about</p>" }]));
    const { buildId, dir, report } = await processBuild({ zip, gamesDir, slug: "snake" });
    expect(buildId).toMatch(BUILD_ID_RE);
    expect(dir).toBe(join(gamesDir, "snake", buildId));
    const sha = createHash("sha256").update(zip).digest("hex");
    expect(buildId.startsWith(sha.slice(0, 12))).toBe(true);
    expect(report).toEqual({
      files: 4,
      // Uncompressed bytes as uploaded, before injection.
      bytes: Buffer.byteLength(PAGE) + GAME_JS.length + 7 + "<p>about</p>".length,
      entry: "index.html",
      externalHosts: [],
      warnings: [],
      sha256: sha,
    });
    const index = readFileSync(join(dir, "index.html"), "utf8");
    expect(index).toBe(PAGE.replace("<head>", `<head>${SHIM_SCRIPT_TAG}`));
    expect(readFileSync(join(dir, "about.htm"), "utf8")).toBe(`<head>${SHIM_SCRIPT_TAG}</head><p>about</p>`);
    expect(readFileSync(join(dir, "assets/hero.png"))).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    // Extracted but not active until activateBuild.
    expect(await currentBuild(gamesDir, "snake")).toBeNull();
  });

  it("accepts a path to the zip", async () => {
    const path = join(work, "upload.zip");
    writeFileSync(path, makeZip(game()));
    const { report } = await processBuild({ zip: path, gamesDir, slug: "snake" });
    expect(report.sha256).toBe(createHash("sha256").update(readFileSync(path)).digest("hex"));
  });

  it("strips a single top-level folder and ignores macOS clutter", async () => {
    const zip = makeZip([
      { name: "my-game/", data: "" },
      { name: "my-game/index.html", data: PAGE },
      { name: "my-game/js/game.js", data: "1" },
      { name: "my-game/.DS_Store", data: "junk" },
      { name: "__MACOSX/my-game/._index.html", data: "junk" },
      { name: "my-game/.git/config", data: "[core]" },
    ]);
    const { dir, report } = await processBuild({ zip, gamesDir, slug: "snake" });
    expect(report.entry).toBe("my-game/index.html");
    expect(report.files).toBe(2);
    expect(readdirSync(dir).sort()).toEqual(["index.html", "js"]);
    expect(readFileSync(join(dir, "index.html"), "utf8")).toContain(SHIM_SCRIPT_TAG);
  });

  it("normalizes file names to NFC so URLs match on every file system", async () => {
    const nfd = "cafe\u0301.png";
    const { dir } = await processBuild({ zip: makeZip(game([{ name: `img/${nfd}`, data: "x" }])), gamesDir, slug: "snake" });
    expect(readdirSync(join(dir, "img"))).toEqual(["caf\u00e9.png"]);
  });

  it("requires index.html at the root or in one top-level folder", async () => {
    await rejects([{ name: "game.html", data: PAGE }], "no_index");
    await rejects([{ name: "a/index.html", data: PAGE }, { name: "b/x.js", data: "1" }], "no_index");
    await rejects([{ name: "a/b/index.html", data: PAGE }], "no_index");
    const err = await rejects([{ name: "Index.HTML", data: PAGE }], "no_index");
    expect(err.message).toContain("Index.HTML");
    await rejects([], "no_index");
  });

  it("rejects path traversal, absolute paths and backslash tricks", async () => {
    await rejects(game([{ name: "../evil.html", data: "x" }]), "path_traversal");
    await rejects(game([{ name: "js/../../evil.js", data: "x" }]), "path_traversal");
    await rejects(game([{ name: "/etc/cron.d/evil", data: "x" }]), "absolute_path");
    await rejects(game([{ name: "C:/Windows/evil.dll", data: "x" }]), "absolute_path");
    await rejects(game([{ name: "..\\..\\evil.js", data: "x" }]), "invalid_path");
    await rejects(game([{ name: "js\\game2.js", data: "x" }]), "invalid_path");
    await rejects(game([{ name: "js//double.js", data: "x" }]), "invalid_path");
    await rejects(game([{ name: "bad\u0000name.js", data: "x" }]), "invalid_path");
    expect(existsSync(join(work, "evil.html"))).toBe(false);
  });

  it("rejects symlinks and other special files", async () => {
    await rejects(game([{ name: "link.js", data: "../../../../etc/passwd", mode: 0o120777, method: 0 }]), "symlink");
    await rejects(game([{ name: "fifo", data: "", mode: 0o010644, method: 0 }]), "special_file");
  });

  it("rejects zip bombs but keeps small compressible files", async () => {
    await rejects(game([{ name: "level.json", data: Buffer.alloc(2 * 1024 * 1024) }]), "zip_bomb");
    const { report } = await processBuild({ zip: makeZip(game([{ name: "map.bin", data: Buffer.alloc(900 * 1024) }])), gamesDir, slug: "snake" });
    expect(report.files).toBe(4);
  });

  it("decodes precompressed files at upload and rejects bombs and damaged data", async () => {
    const MiB = 1024 * 1024;
    // 64 MiB of zeros is about 100 bytes of brotli: served with Content-Encoding, the player's browser would decode it all.
    await rejects(game([{ name: "Build/game.wasm.br", data: brotliBomb(64) }]), "zip_bomb");
    await rejects(game([{ name: "Build/game.data.gz", data: gzipSync(Buffer.alloc(4 * MiB)) }]), "zip_bomb");
    await rejects(game([{ name: "img/map.svgz", data: gzipSync(Buffer.alloc(4 * MiB, 0x20)) }]), "zip_bomb");
    // Under the ratio, but the decoded size counts toward the build's size cap.
    await rejects(game([{ name: "levels.json.gz", data: gzipSync(Buffer.alloc(500 * 1024, 0x20)) }]), "too_large", 100 * 1024);
    await rejects(game([{ name: "Build/game.wasm.br", data: "this is not brotli at all" }]), "invalid_compressed_file");
    await rejects(game([{ name: "Build/game.data.gz", data: gzipSync(Buffer.alloc(1_000, 1)).subarray(0, 20) }]), "invalid_compressed_file");

    const wasm = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 7919) % 251));
    const br = brotliCompressSync(wasm);
    const gz = gzipSync(Buffer.alloc(900 * 1024, 0x2a));
    const { dir } = await processBuild({ zip: makeZip(game([{ name: "Build/game.wasm.br", data: br }, { name: "Build/game.data.gz", data: gz }])), gamesDir, slug: "snake" });
    expect(readFileSync(join(dir, "Build/game.wasm.br"))).toEqual(br);
    expect(readFileSync(join(dir, "Build/game.data.gz"))).toEqual(gz);
  });

  it("checks precompressed files in imported folders too", async () => {
    const src = join(work, "src");
    mkdirSync(join(src, "Build"), { recursive: true });
    writeFileSync(join(src, "index.html"), PAGE);
    writeFileSync(join(src, "Build/game.wasm.br"), brotliBomb(64));
    await expect(importDirectory({ srcDir: src, gamesDir, slug: "snake" })).rejects.toMatchObject({ code: "zip_bomb" });
    expect(existsSync(join(gamesDir, "snake")) ? readdirSync(join(gamesDir, "snake")) : []).toEqual([]);
  });

  it("rejects precompressed pages, which would be served without the shim", async () => {
    const err = await rejects(game([{ name: "index.html.gz", data: gzipSync(PAGE) }]), "precompressed_html");
    expect(err.message).toContain("index.html.gz");
    await rejects(game([{ name: "levels/menu.HTM.br", data: brotliCompressSync(PAGE) }]), "precompressed_html");
  });

  it("injects into large pages but scans only files up to 2 MB, with a warning", async () => {
    const MiB = 1024 * 1024;
    const filler = `<p>${noise(3 * MiB)}</p>`;
    const big = PAGE.replace("<body>", `<body>${filler}<script src="https://cdn.example.com/big.js"></script>`);
    const js = `fetch("https://api.example.com/x");/*${noise(3 * MiB)}*/`;
    const { dir, report } = await processBuild({
      zip: makeZip([
        { name: "index.html", data: big },
        { name: "js/huge.js", data: js },
        { name: "js/small.js", data: `fetch("https://small.example.com/x")` },
      ]),
      gamesDir,
      slug: "snake",
    });
    expect(readFileSync(join(dir, "index.html"), "utf8").startsWith(PAGE.slice(0, PAGE.indexOf("<head>") + 6) + SHIM_SCRIPT_TAG)).toBe(true);
    expect(report.externalHosts).toEqual(["small.example.com"]);
    expect(report.warnings.at(-1)).toBe("Not scanned for external hosts because they are over 2 MB: index.html, js/huge.js.");
  });

  it("rejects more than 10,000 entries", async () => {
    const many: ZipItem[] = [{ name: "index.html", data: PAGE }];
    for (let i = 0; i < MAX_ENTRIES; i++) many.push({ name: `f/${i}.txt`, method: 0 });
    await rejects(many, "too_many_entries");
  });

  it("enforces the size cap", async () => {
    await rejects(game([{ name: "big.bin", data: Buffer.alloc(5_000, 1) }]), "too_large", 4_000);
    // A header that understates the real size is caught while extracting.
    await rejects(game([{ name: "liar.bin", data: Buffer.alloc(5_000, 1), declaredSize: 10 }]), "invalid_zip");
  });

  it("rejects duplicate and colliding paths", async () => {
    await rejects(game([{ name: "js/game.js", data: "again" }]), "duplicate_path");
    await rejects(game([{ name: "JS/Game.js", data: "case" }]), "duplicate_path");
    await rejects(game([{ name: "assets/hero.png/x", data: "x" }]), "duplicate_path");
  });

  it("rejects encrypted entries, unsupported compression and the reserved folder", async () => {
    await rejects(game([{ name: "secret.js", data: "x", encrypted: true, method: 0 }]), "encrypted");
    await rejects(game([{ name: "x.js", data: "x", method: 12 }]), "unsupported_compression");
    await rejects(game([{ name: "__ownd/shim.js", data: "evil()" }]), "reserved_path");
  });

  it("rejects files that are not zips", async () => {
    await rejects(Buffer.from("definitely not a zip file, just some text"), "invalid_zip");
    const zip = makeZip(game());
    await rejects(zip.subarray(0, zip.length - 30), "invalid_zip");
  });

  it("rejects an invalid slug before touching the disk", async () => {
    await expect(processBuild({ zip: makeZip(game()), gamesDir, slug: "../x" })).rejects.toMatchObject({ code: "invalid_slug" });
    expect(existsSync(gamesDir)).toBe(false);
  });

  it("lists external hosts with a COEP warning, and server-side files", async () => {
    const page = PAGE.replace("</head>", `<script src="https://cdn.jsdelivr.net/npm/phaser@3/dist/phaser.js"></script></head>`);
    const { report } = await processBuild({
      zip: makeZip([
        { name: "index.html", data: page },
        { name: "js/net.js", data: `fetch("https://api.example.com/scores"); const ns = "http://www.w3.org/2000/svg";` },
        { name: "css/a.css", data: `@import url("https://fonts.googleapis.com/css2");` },
        { name: "api/save.php", data: "<?php echo 1;" },
        { name: "run.sh", data: "#!/bin/sh" },
      ]),
      gamesDir,
      slug: "snake",
    });
    expect(report.externalHosts).toEqual(["api.example.com", "cdn.jsdelivr.net", "fonts.googleapis.com"]);
    expect(report.warnings).toHaveLength(2);
    expect(report.warnings[0]).toContain("require-corp");
    expect(report.warnings[0]).toContain("cdn.jsdelivr.net (index.html)");
    expect(report.warnings[1]).toContain("api/save.php");
    expect(report.warnings[1]).toContain("run.sh");
  });
});

describe("activateBuild and currentBuild", () => {
  it("switches the active build atomically", async () => {
    const a = await processBuild({ zip: makeZip(game()), gamesDir, slug: "snake" });
    const b = await processBuild({ zip: makeZip(game([{ name: "v2.txt", data: "2" }])), gamesDir, slug: "snake" });
    expect(await currentBuild(gamesDir, "snake")).toBeNull();

    const rec = await activateBuild(gamesDir, "snake", a.buildId);
    expect(await currentBuild(gamesDir, "snake")).toBe(a.buildId);
    const onDisk = JSON.parse(readFileSync(join(gamesDir, "snake", CURRENT_FILE), "utf8"));
    expect(onDisk).toEqual(rec);
    expect(typeof onDisk.activatedAt).toBe("number");

    await activateBuild(gamesDir, "snake", b.buildId);
    expect(await currentBuild(gamesDir, "snake")).toBe(b.buildId);
    expect(readdirSync(join(gamesDir, "snake")).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("keeps replaced builds servable for a grace period, so loaded pages keep their own files", async () => {
    const a = await processBuild({ zip: makeZip(game()), gamesDir, slug: "snake" });
    const b = await processBuild({ zip: makeZip(game([{ name: "v2.txt", data: "2" }])), gamesDir, slug: "snake" });
    const never = await processBuild({ zip: makeZip(game([{ name: "v3.txt", data: "3" }])), gamesDir, slug: "snake" });
    await activateBuild(gamesDir, "snake", a.buildId);
    const rec = await activateBuild(gamesDir, "snake", b.buildId);
    expect(rec.retired.map((r) => r.buildId)).toEqual([a.buildId]);
    const now = Date.now();
    expect(isServable(rec, b.buildId, now)).toBe(true);
    expect(isServable(rec, a.buildId, now)).toBe(true);
    expect(isServable(rec, a.buildId, now + RETIRED_GRACE_MS)).toBe(false);
    expect(isServable(rec, never.buildId, now)).toBe(false); // extracted but never active: never public

    // Rolling back makes A current again and B the retired one, without duplicates.
    const back = await activateBuild(gamesDir, "snake", a.buildId);
    expect(back.retired.map((r) => r.buildId)).toEqual([b.buildId]);
    expect(await readCurrent(gamesDir, "snake")).toEqual(back);

    // Entries past the grace period are dropped, and a record from before `retired` existed still parses.
    const file = join(gamesDir, "snake", CURRENT_FILE);
    writeFileSync(file, JSON.stringify({ buildId: a.buildId, activatedAt: 1, retired: [{ buildId: b.buildId, retiredAt: now - RETIRED_GRACE_MS }] }));
    expect((await activateBuild(gamesDir, "snake", never.buildId)).retired.map((r) => r.buildId)).toEqual([a.buildId]);
    writeFileSync(file, JSON.stringify({ buildId: a.buildId, activatedAt: 1 }));
    expect(await readCurrent(gamesDir, "snake")).toEqual({ buildId: a.buildId, activatedAt: 1, retired: [] });
  });

  it("refuses unknown or malformed build ids and survives a bad current.json", async () => {
    const a = await processBuild({ zip: makeZip(game()), gamesDir, slug: "snake" });
    await expect(activateBuild(gamesDir, "snake", "0123456789ab-zzzz")).rejects.toMatchObject({ code: "build_not_found" });
    await expect(activateBuild(gamesDir, "snake", "../../etc")).rejects.toMatchObject({ code: "invalid_build_id" });
    await expect(activateBuild(gamesDir, "Snake", a.buildId)).rejects.toMatchObject({ code: "invalid_slug" });
    expect(await currentBuild(gamesDir, "pong")).toBeNull();

    const file = join(gamesDir, "snake", CURRENT_FILE);
    writeFileSync(file, "{not json");
    expect(await currentBuild(gamesDir, "snake")).toBeNull();
    writeFileSync(file, JSON.stringify({ buildId: "../../../etc", activatedAt: 1 }));
    expect(await currentBuild(gamesDir, "snake")).toBeNull();
    writeFileSync(file, JSON.stringify({ buildId: "0123456789ab-zzzz", activatedAt: 1 }));
    expect(await currentBuild(gamesDir, "snake")).toBeNull(); // folder missing
    await expect(currentBuild(gamesDir, "../x")).rejects.toThrow(BuildError);
  });
});

describe("importDirectory", () => {
  const writeTree = (root: string, files: Record<string, string>) => {
    for (const [name, data] of Object.entries(files)) {
      mkdirSync(join(root, name, ".."), { recursive: true });
      writeFileSync(join(root, name), data);
    }
  };

  it("imports a folder with the same checks, injection and a stable tree digest", async () => {
    const src = join(work, "src");
    writeTree(src, { "breakout/index.html": PAGE, "breakout/js/game.js": "1", "breakout/.DS_Store": "x" });
    const one = await importDirectory({ srcDir: src, gamesDir, slug: "breakout" });
    const two = await importDirectory({ srcDir: src, gamesDir, slug: "breakout" });
    expect(one.report.entry).toBe("breakout/index.html");
    expect(one.report.files).toBe(2);
    expect(one.report.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(two.report.sha256).toBe(one.report.sha256);
    expect(two.buildId).not.toBe(one.buildId);
    expect(readFileSync(join(one.dir, "index.html"), "utf8")).toContain(SHIM_SCRIPT_TAG);
    writeTree(src, { "breakout/js/game.js": "2" });
    const three = await importDirectory({ srcDir: src, gamesDir, slug: "breakout" });
    expect(three.report.sha256).not.toBe(one.report.sha256);
  });

  it("rejects symlinks in the folder", async () => {
    const src = join(work, "src");
    writeTree(src, { "index.html": PAGE });
    symlinkSync("/etc/hosts", join(src, "hosts"));
    await expect(importDirectory({ srcDir: src, gamesDir, slug: "breakout" })).rejects.toMatchObject({ code: "symlink" });
    expect(existsSync(join(gamesDir, "breakout")) ? readdirSync(join(gamesDir, "breakout")) : []).toEqual([]);
  });
});
