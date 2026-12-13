import { join } from "node:path";
import { SLUG_RE } from "@ownd/core";
import { BuildError } from "./errors";

/** `<first 12 hex of the sha256>-<base36 milliseconds>`, e.g. `3f2a9c01b7de-mj4k2x1c`. */
export const BUILD_ID_RE = /^[0-9a-f]{12}-[0-9a-z]{1,12}$/;

/** Top-level path reserved for the game host itself (the shim lives at `/__ownd/shim.js`). */
export const RESERVED_DIR = "__ownd";

const MAX_SEGMENT_BYTES = 255;
const MAX_PATH_CHARS = 1024;

export function assertSlug(slug: string): void {
  if (typeof slug !== "string" || !SLUG_RE.test(slug)) throw new BuildError("invalid_slug", `Invalid game slug: ${JSON.stringify(slug)}`);
}

export function assertBuildId(buildId: string): void {
  if (typeof buildId !== "string" || !BUILD_ID_RE.test(buildId)) {
    throw new BuildError("invalid_build_id", `Invalid build id: ${JSON.stringify(buildId)}`);
  }
}

/** `<gamesDir>/<slug>`, after validating the slug. */
export function gameDir(gamesDir: string, slug: string): string {
  assertSlug(slug);
  return join(gamesDir, slug);
}

/** `<gamesDir>/<slug>/<buildId>`, after validating both. */
export function buildDir(gamesDir: string, slug: string, buildId: string): string {
  assertBuildId(buildId);
  return join(gameDir(gamesDir, slug), buildId);
}

/**
 * Checks one archive or directory path and returns it normalized (NFC, no `.` segments, no trailing slash).
 * Rejects absolute paths, drive letters, `..`, backslashes, control characters and empty segments.
 */
export function checkEntryPath(raw: string): { path: string; dir: boolean } {
  const shown = JSON.stringify(raw);
  if (raw.length === 0) throw new BuildError("invalid_path", "The zip contains an entry with an empty name");
  if (raw.length > MAX_PATH_CHARS) throw new BuildError("invalid_path", `Path too long: ${shown.slice(0, 80)}...`);
  if (raw.includes("\\")) {
    throw new BuildError("invalid_path", `Path uses a backslash, which is not allowed: ${shown}. Re-create the zip with a standard tool.`);
  }
  if (/[\u0000-\u001f\u007f]/.test(raw)) throw new BuildError("invalid_path", `Path contains control characters: ${shown}`);
  if (raw.startsWith("/") || /^[a-zA-Z]:/.test(raw)) throw new BuildError("absolute_path", `Absolute paths are not allowed: ${shown}`);

  const dir = raw.endsWith("/");
  const segments: string[] = [];
  const parts = (dir ? raw.slice(0, -1) : raw).split("/");
  for (const part of parts) {
    if (part === "..") throw new BuildError("path_traversal", `Path leaves the game folder: ${shown}`);
    if (part === ".") continue;
    if (part === "") throw new BuildError("invalid_path", `Path has an empty segment: ${shown}`);
    if (Buffer.byteLength(part) > MAX_SEGMENT_BYTES) throw new BuildError("invalid_path", `File name too long: ${shown.slice(0, 80)}...`);
    segments.push(part.normalize("NFC"));
  }
  if (segments.length === 0) {
    if (dir) return { path: "", dir: true };
    throw new BuildError("invalid_path", `Invalid path: ${shown}`);
  }
  return { path: segments.join("/"), dir };
}

/**
 * The content coding the game host serves a file with, by name: `.br` as brotli, `.gz` and `.svgz` as gzip.
 * Uploads decode every such file once, because a player's browser would decode it in full.
 */
export function precompressedCoding(path: string): "br" | "gzip" | null {
  const lower = path.toLowerCase();
  if (lower.endsWith(".br")) return "br";
  if (lower.endsWith(".gz") || lower.endsWith(".svgz")) return "gzip";
  return null;
}

/** A page stored compressed (`index.html.gz`) would reach the browser without the shim, so uploads refuse it. */
export function isPrecompressedHtml(path: string): boolean {
  return /\.html?\.(?:br|gz)$/i.test(path);
}

/** OS and VCS clutter that is dropped silently and never served. */
export function isJunk(path: string): boolean {
  const segments = path.split("/");
  const base = segments[segments.length - 1] ?? "";
  if (base === ".DS_Store" || base === "Thumbs.db" || base === "desktop.ini") return true;
  return segments.some((s, i) => (s === "__MACOSX" && i === 0) || s === ".git" || s === ".svn" || s === ".hg");
}
