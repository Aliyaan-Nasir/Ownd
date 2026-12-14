/**
 * Client-side check of an uploaded HTML5 build, so a developer sees problems
 * before the upload finishes. The server repeats every check; its report is authoritative.
 * Reads the ZIP central directory, rejects unsafe paths and symlinks, finds the entry page and
 * lists external hosts referenced by HTML, JS and CSS (COEP blocks third-party assets).
 */
import type { BuildReport } from "@ownd/core";

const MAX_BUILD_BYTES = 200 * 1024 * 1024;
const LARGE_BUILD_BYTES = 50 * 1024 * 1024;
const SCAN_LIMIT_BYTES = 8 * 1024 * 1024;
const TEXT_EXT = /\.(html?|m?js|css|json)$/i;
const SERVER_EXT = /\.(php\d?|py|rb|pl|cgi|sh|bat|exe|dll|jar|asp|aspx|jsp)$/i;
/** Namespace and licence URLs that appear in builds but are never fetched. */
const IGNORED_HOSTS = /^(www\.w3\.org|w3\.org|ns\.adobe\.com|purl\.org|schemas\.[a-z.]+|opensource\.org|www\.apache\.org|creativecommons\.org|github\.com|reactjs\.org|react\.dev|fb\.me|developer\.mozilla\.org|example\.(com|org)|localhost)$/i;

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localOffset: number;
  isDir: boolean;
  isSymlink: boolean;
}

export interface BuildCheck {
  report: BuildReport;
  /** Blocking problems: the build cannot be listed until they are fixed. */
  errors: string[];
}

function u16(v: DataView, o: number) {
  return v.getUint16(o, true);
}
function u32(v: DataView, o: number) {
  return v.getUint32(o, true);
}

export function readCentralDirectory(buf: ArrayBuffer): ZipEntry[] {
  const v = new DataView(buf);
  const min = Math.max(0, buf.byteLength - 22 - 0xffff);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= min; i--) {
    if (u32(v, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("This file is not a ZIP archive.");
  const count = u16(v, eocd + 10);
  const cdOffset = u32(v, eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error("ZIP64 archives are not supported; zip the build without ZIP64.");
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.byteLength || u32(v, p) !== 0x02014b50) throw new Error("The ZIP central directory is damaged.");
    const method = u16(v, p + 10);
    const compressedSize = u32(v, p + 20);
    const size = u32(v, p + 24);
    const nameLen = u16(v, p + 28);
    const extraLen = u16(v, p + 30);
    const commentLen = u16(v, p + 32);
    const external = u32(v, p + 38);
    const localOffset = u32(v, p + 42);
    const name = decoder.decode(new Uint8Array(buf, p + 46, nameLen));
    const unixMode = external >>> 16;
    entries.push({
      name,
      method,
      compressedSize,
      size,
      localOffset,
      isDir: name.endsWith("/"),
      isSymlink: (unixMode & 0o170000) === 0o120000,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export function unsafePath(name: string): boolean {
  if (name.includes("\\") || name.startsWith("/") || /^[a-zA-Z]:/.test(name)) return true;
  return name.split("/").some((seg) => seg === "..");
}

/** index.html at the root, or inside a single top-level folder. */
export function findEntry(files: string[]): string | null {
  if (files.includes("index.html")) return "index.html";
  const tops = new Set(files.map((f) => f.split("/")[0]));
  if (tops.size === 1) {
    const [top] = [...tops];
    if (top && files.includes(`${top}/index.html`)) return `${top}/index.html`;
  }
  return null;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function entryText(buf: ArrayBuffer, e: ZipEntry): Promise<string | null> {
  const v = new DataView(buf);
  if (u32(v, e.localOffset) !== 0x04034b50) return null;
  const start = e.localOffset + 30 + u16(v, e.localOffset + 26) + u16(v, e.localOffset + 28);
  const raw = new Uint8Array(buf, start, e.compressedSize);
  let bytes: Uint8Array;
  if (e.method === 0) bytes = raw;
  else if (e.method === 8 && typeof DecompressionStream !== "undefined") bytes = await inflateRaw(raw);
  else return null;
  return new TextDecoder().decode(bytes);
}

export function externalHosts(text: string): string[] {
  const hosts = new Set<string>();
  const re = /(?:https?:)?\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?(?=[/"'`)\s?#]|$)/gi;
  for (const m of text.matchAll(re)) {
    const host = m[1]?.toLowerCase();
    if (host && !IGNORED_HOSTS.test(host) && /[a-z]/.test(host.split(".").at(-1) ?? "")) hosts.add(host);
  }
  return [...hosts];
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function checkBuild(file: Blob, fileName: string): Promise<BuildCheck> {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!/\.zip$/i.test(fileName)) errors.push("Upload a .zip of your HTML5 build.");
  if (file.size > MAX_BUILD_BYTES) errors.push("The build is over the 200 MB limit.");
  const buf = await file.arrayBuffer();
  let entries: ZipEntry[] = [];
  try {
    entries = readCentralDirectory(buf);
  } catch (e) {
    errors.push(e instanceof Error ? e.message : "This file is not a ZIP archive.");
  }
  const files = entries.filter((e) => !e.isDir);
  const unsafe = files.filter((e) => unsafePath(e.name));
  if (unsafe.length) errors.push(`Unsafe paths are not allowed: ${unsafe.slice(0, 3).map((e) => e.name).join(", ")}.`);
  const links = files.filter((e) => e.isSymlink);
  if (links.length) errors.push(`Symbolic links are not allowed: ${links.slice(0, 3).map((e) => e.name).join(", ")}.`);
  const names = files.map((e) => e.name).filter((n) => !n.startsWith("__MACOSX/") && !n.endsWith(".DS_Store"));
  const entry = findEntry(names);
  if (entries.length && !entry) errors.push("No index.html found at the top of the archive.");
  const bytes = files.reduce((s, e) => s + e.size, 0);
  if (bytes > MAX_BUILD_BYTES) errors.push("The unpacked build is over the 200 MB limit.");
  else if (bytes > LARGE_BUILD_BYTES) warnings.push("The build is over 50 MB; players will wait longer for the first load.");
  const server = names.filter((n) => SERVER_EXT.test(n));
  if (server.length) warnings.push(`Static files only: ${server.slice(0, 3).join(", ")} will not run on Ownd.`);
  if (names.some((n) => /\.(br|gz)$/i.test(n))) warnings.push("Compressed .br or .gz files are served with Content-Encoding, as Unity builds expect.");

  const hosts = new Set<string>();
  let scanned = 0;
  for (const e of files) {
    if (!TEXT_EXT.test(e.name) || e.size > SCAN_LIMIT_BYTES || unsafePath(e.name)) continue;
    if (scanned + e.size > 4 * SCAN_LIMIT_BYTES) break;
    scanned += e.size;
    try {
      const text = await entryText(buf, e);
      if (text) for (const h of externalHosts(text)) hosts.add(h);
    } catch {
      /* unreadable entry: the server check covers it */
    }
  }
  const externalList = [...hosts].sort();
  if (externalList.length)
    warnings.push(`Loads files from ${externalList.length === 1 ? "another site" : `${externalList.length} other sites`}. Bundle them into the zip: the play page blocks third-party files.`);

  return {
    report: { files: names.length, bytes, entry: entry ?? "", externalHosts: externalList, warnings, sha256: await sha256Hex(buf) },
    errors,
  };
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
