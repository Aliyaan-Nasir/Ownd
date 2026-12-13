import { createHash, randomBytes, type Hash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { finished, Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createBrotliDecompress, createGunzip } from "node:zlib";
import type { BuildReport } from "@ownd/core";
import { BuildError } from "./errors";
import { injectShim } from "./inject";
import { RESERVED_DIR, assertSlug, buildDir, gameDir, isJunk, isPrecompressedHtml, precompressedCoding } from "./paths";
import { scanKind, scanText } from "./scan";
import { BOMB_MIN_BYTES, BOMB_RATIO, DEFAULT_MAX_BYTES, openDirectory, openZip, type Limits, type Source, type SourceEntry } from "./sources";

/**
 * Text files larger than this are not scanned for external hosts (pages are still injected), because the
 * scan runs synchronously on the API's event loop. The report lists the files it skipped.
 */
const SCAN_MAX_BYTES = 2 * 1024 * 1024;
/** Server-side or executable files: kept as static files, never run, but worth a warning. */
const SERVER_SIDE = /\.(?:php\d?|phtml|py|rb|cgi|pl|sh|bash|exe|bat|cmd|ps1|asp|aspx|jsp)$/i;
const LIST_MAX = 5;

export interface BuildResult {
  buildId: string;
  /** Absolute path of the extracted build: `<gamesDir>/<slug>/<buildId>`. */
  dir: string;
  report: BuildReport;
}

export interface ProcessBuildOptions {
  /** Path of the uploaded zip, or its bytes. */
  zip: string | Buffer;
  gamesDir: string;
  slug: string;
  /** Cap on the total uncompressed size; defaults to 200 MB. */
  maxBytes?: number;
}

export interface ImportDirectoryOptions {
  srcDir: string;
  gamesDir: string;
  slug: string;
  maxBytes?: number;
}

/**
 * Validates an uploaded zip and extracts it as a new, inactive build with the shim injected into every page.
 * Throws `BuildError` (nothing is left on disk) when the zip is rejected. Call `activateBuild` to serve it.
 */
export async function processBuild(opts: ProcessBuildOptions): Promise<BuildResult> {
  assertSlug(opts.slug);
  const limits = limitsFrom(opts.maxBytes);
  return run(await openZip(opts.zip, limits), opts.gamesDir, opts.slug, limits);
}

/**
 * Same validation and injection as `processBuild`, for a game folder on disk (seeding bundled games).
 * Its `sha256` is a digest of the tree: for each file in path order, the path, a NUL, the byte length, a NUL, and the bytes.
 */
export async function importDirectory(opts: ImportDirectoryOptions): Promise<BuildResult> {
  assertSlug(opts.slug);
  const limits = limitsFrom(opts.maxBytes);
  return run(await openDirectory(opts.srcDir, limits), opts.gamesDir, opts.slug, limits);
}

function limitsFrom(maxBytes: number | undefined): Limits {
  const max = maxBytes ?? DEFAULT_MAX_BYTES;
  if (!Number.isFinite(max) || max <= 0) throw new RangeError(`maxBytes must be positive, got ${max}`);
  return { maxBytes: max };
}

interface PlannedFile {
  entry: SourceEntry;
  /** Path inside the build, after stripping a single top-level folder. */
  path: string;
}

/** Drops clutter, rejects duplicates and reserved paths, and finds index.html at the root or in one top-level folder. */
export function planEntries(entries: SourceEntry[]): { files: PlannedFile[]; entry: string } {
  const kept = entries.filter((e) => !isJunk(e.name));
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  for (const e of kept) {
    // Case- and normalization-insensitive, so the build extracts the same on macOS and Linux.
    const key = e.name.normalize("NFC").toLowerCase();
    const prior = files.get(key);
    if (prior !== undefined) {
      throw new BuildError("duplicate_path", `The zip contains ${JSON.stringify(prior)} and ${JSON.stringify(e.name)}, which collide.`);
    }
    files.set(key, e.name);
    const parts = key.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  for (const [key, name] of files) {
    if (dirs.has(key)) throw new BuildError("duplicate_path", `${JSON.stringify(name)} is both a file and a folder.`);
  }

  let prefix = "";
  if (!kept.some((e) => e.name === "index.html")) {
    const tops = new Set(kept.map((e) => e.name.split("/")[0] ?? ""));
    const [only] = tops;
    if (tops.size === 1 && only !== undefined && kept.some((e) => e.name === `${only}/index.html`)) {
      prefix = `${only}/`;
    } else {
      const near = kept.find((e) => /(?:^|\/)index\.html?$/i.test(e.name) && e.name.split("/").length <= 2);
      const hint = near ? ` Found ${JSON.stringify(near.name)}; the entry must be named index.html at the root of the zip or of its only folder.` : "";
      throw new BuildError("no_index", `No index.html at the root of the zip or inside a single top-level folder.${hint}`);
    }
  }

  const planned = kept.map((entry) => ({ entry, path: entry.name.slice(prefix.length) }));
  for (const f of planned) {
    if (f.path === RESERVED_DIR || f.path.startsWith(`${RESERVED_DIR}/`)) {
      throw new BuildError("reserved_path", `The folder ${RESERVED_DIR}/ is reserved by Ownd; rename ${JSON.stringify(f.entry.name)}.`);
    }
    if (isPrecompressedHtml(f.path)) {
      throw new BuildError(
        "precompressed_html",
        `${JSON.stringify(f.entry.name)} is a compressed page. Upload pages as plain .html files: Ownd adds its pause script to every page, and a compressed page would load without it.`,
      );
    }
  }
  planned.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files: planned, entry: `${prefix}index.html` };
}

interface Totals {
  /** Bytes as uploaded (uncompressed from the zip). */
  stored: number;
  /** Bytes a browser ends up with: precompressed files count at their decoded size. The size cap applies to both. */
  decoded: number;
}

function tooLarge(limits: Limits): BuildError {
  return new BuildError(
    "too_large",
    `The build is larger than ${Math.floor(limits.maxBytes / 1024 / 1024)} MB uncompressed (precompressed files count at their decoded size).`,
  );
}

/**
 * Counts bytes as they stream, enforcing the declared size and the build-wide cap.
 * `decodedAsIs` is false for precompressed files, whose decoded size `decodeCheck` counts instead.
 */
function meter(name: string, declared: number, totals: Totals, limits: Limits, hash: Hash | null, decodedAsIs: boolean): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      seen += chunk.length;
      totals.stored += chunk.length;
      if (decodedAsIs) totals.decoded += chunk.length;
      if (seen > declared) return done(new BuildError("invalid_zip", `${JSON.stringify(name)} is larger than its declared size.`));
      if (totals.stored > limits.maxBytes || totals.decoded > limits.maxBytes) return done(tooLarge(limits));
      hash?.update(chunk);
      done(null, chunk);
    },
  });
}

/**
 * Passes a precompressed file through unchanged while decoding it on the side, as a player's browser will.
 * Fails as soon as the decoded size passes the zip-bomb ratio or the build's cap, and on damaged data,
 * so a few bytes of brotli can never make the API (or a browser) inflate gigabytes.
 */
function decodeCheck(name: string, coding: "br" | "gzip", stored: number, totals: Totals, limits: Limits): Transform {
  const shown = JSON.stringify(name);
  const decoder = coding === "br" ? createBrotliDecompress() : createGunzip();
  const ratioLimit = Math.max(BOMB_MIN_BYTES, BOMB_RATIO * stored);
  let decoded = 0;
  let failure: Error | null = null;
  /** The transform callback of the chunk the decoder is working on. */
  let pending: (() => void) | null = null;
  const settle = () => {
    const resume = pending;
    pending = null;
    resume?.();
  };
  const fail = (err: Error) => {
    failure ??= err;
    decoder.destroy();
    settle();
  };
  decoder.on("data", (chunk: Buffer) => {
    decoded += chunk.length;
    totals.decoded += chunk.length;
    if (decoded > ratioLimit) fail(new BuildError("zip_bomb", `${shown} expands more than ${BOMB_RATIO}:1 when decoded; this looks like a compression bomb.`));
    else if (totals.decoded > limits.maxBytes) fail(tooLarge(limits));
  });
  decoder.on("error", (err) => {
    const format = coding === "br" ? "brotli" : "gzip";
    fail(new BuildError("invalid_compressed_file", `${shown} is not valid ${format} data (${err.message}); re-export it or upload it uncompressed.`));
  });
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      if (failure) return done(failure);
      pending = () => done(failure, failure ? undefined : chunk);
      decoder.write(chunk, settle);
    },
    flush(done) {
      if (failure) return done(failure);
      decoder.end();
      finished(decoder, () => done(failure));
    },
    destroy(err, done) {
      decoder.destroy();
      done(err);
    },
  });
}

async function readAll(stream: Readable, gauge: Transform): Promise<Buffer> {
  const chunks: Buffer[] = [];
  await pipeline(stream, gauge, async (source: AsyncIterable<Buffer>) => {
    for await (const chunk of source) chunks.push(chunk);
  });
  return Buffer.concat(chunks);
}

/** Damaged archive data (bad deflate stream, wrong sizes or CRC) becomes `invalid_zip`; disk errors pass through. */
function readError(err: unknown, name: string): unknown {
  if (err instanceof BuildError) return err;
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (typeof code === "string" && /^E[A-Z]+$/.test(code)) return err;
  return new BuildError("invalid_zip", `Could not read ${JSON.stringify(name)} from the zip (${(err as Error)?.message ?? String(err)}).`);
}

function listed(items: string[]): string {
  const shown = items.slice(0, LIST_MAX).join(", ");
  return items.length > LIST_MAX ? `${shown} and ${items.length - LIST_MAX} more` : shown;
}

async function run(source: Source, gamesDir: string, slug: string, limits: Limits): Promise<BuildResult> {
  const root = gameDir(gamesDir, slug);
  const tmp = join(root, `.incoming-${randomBytes(8).toString("hex")}`);
  try {
    const { files, entry } = planEntries(source.entries);
    await mkdir(tmp, { recursive: true });

    const tree = source.sha256 === null ? createHash("sha256") : null;
    const totals: Totals = { stored: 0, decoded: 0 };
    const hosts = new Map<string, string>();
    const unscanned: string[] = [];
    const serverSide: string[] = [];

    for (const f of files) {
      if (SERVER_SIDE.test(f.path)) serverSide.push(f.path);
      const kind = scanKind(f.path);
      const scan = kind !== null && f.entry.size <= SCAN_MAX_BYTES;
      if (kind !== null && !scan) unscanned.push(f.path);
      const coding = precompressedCoding(f.path);
      const dest = join(tmp, ...f.path.split("/"));
      await mkdir(dirname(dest), { recursive: true });
      tree?.update(`${f.path}\0${f.entry.size}\0`);
      const gauge = meter(f.entry.name, f.entry.size, totals, limits, tree, coding === null);
      try {
        const stream = await f.entry.open();
        if (kind !== "html" && !scan) {
          // `wx` refuses to follow or replace anything already at dest.
          const out = createWriteStream(dest, { flags: "wx" });
          if (coding) await pipeline(stream, gauge, decodeCheck(f.entry.name, coding, f.entry.size, totals, limits), out);
          else await pipeline(stream, gauge, out);
          continue;
        }
        let bytes = await readAll(stream, gauge);
        if (kind === "html") bytes = injectShim(bytes, f.path).html;
        if (scan) for (const host of scanText(kind, bytes.toString("latin1"))) if (!hosts.has(host)) hosts.set(host, f.path);
        await writeFile(dest, bytes, { flag: "wx" });
      } catch (err) {
        throw readError(err, f.entry.name);
      }
    }

    const sha256 = source.sha256 ?? (tree as Hash).digest("hex");
    const warnings: string[] = [];
    const externalHosts = [...hosts.keys()].sort();
    if (externalHosts.length > 0) {
      const where = externalHosts.map((h) => `${h} (${hosts.get(h)})`);
      warnings.push(
        `Loads files from other hosts: ${listed(where)}. Games are served with Cross-Origin-Embedder-Policy: require-corp, so these will likely be blocked; bundle them into the zip.`,
      );
    }
    if (serverSide.length > 0) {
      warnings.push(`Server-side or executable files are served as plain static files and never run: ${listed(serverSide)}.`);
    }
    if (unscanned.length > 0) warnings.push(`Not scanned for external hosts because they are over 2 MB: ${listed(unscanned)}.`);

    let time = Date.now();
    for (;;) {
      const buildId = `${sha256.slice(0, 12)}-${time.toString(36)}`;
      const dir = buildDir(gamesDir, slug, buildId);
      try {
        await rename(tmp, dir);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "EEXIST" || code === "ENOTEMPTY") {
          time++;
          continue;
        }
        throw err;
      }
      return { buildId, dir, report: { files: files.length, bytes: totals.stored, entry, externalHosts, warnings, sha256 } };
    }
  } catch (err) {
    await rm(tmp, { recursive: true, force: true });
    throw err;
  } finally {
    source.close();
  }
}
