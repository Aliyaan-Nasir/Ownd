/**
 * Build sources: a zip (path or Buffer) or a directory on disk. Both yield the same validated entry list,
 * so every check runs before a single byte is extracted.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import { BuildError } from "./errors";
import { checkEntryPath } from "./paths";

export const MAX_ENTRIES = 10_000;
/** The largest build accepted: 200 MB. */
export const DEFAULT_MAX_BYTES = 200 * 1024 * 1024;
/** Entries above this size must not compress better than BOMB_RATIO. */
export const BOMB_MIN_BYTES = 1024 * 1024;
export const BOMB_RATIO = 100;

const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

export interface SourceEntry {
  /** Validated, normalized path inside the source. */
  name: string;
  /** Uncompressed size as declared by the source; enforced while reading. */
  size: number;
  open(): Promise<Readable>;
}

export interface Source {
  entries: SourceEntry[];
  /** sha256 hex of the zip file; null for directories (computed from the extracted tree instead). */
  sha256: string | null;
  close(): void;
}

export interface Limits {
  maxBytes: number;
}

function addTotal(total: { bytes: number }, size: number, limits: Limits): void {
  total.bytes += size;
  if (total.bytes > limits.maxBytes) {
    throw new BuildError("too_large", `The build is larger than ${Math.floor(limits.maxBytes / 1024 / 1024)} MB uncompressed.`);
  }
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

export async function openZip(zip: string | Buffer, limits: Limits): Promise<Source> {
  const options: yauzl.Options = { lazyEntries: true, autoClose: false, decodeStrings: false, validateEntrySizes: true, strictFileNames: true };
  let zipfile: yauzl.ZipFile;
  let sha256: string;
  try {
    if (typeof zip === "string") {
      sha256 = await sha256File(zip);
      zipfile = await yauzl.openPromise(zip, options);
    } else {
      sha256 = createHash("sha256").update(zip).digest("hex");
      zipfile = await yauzl.fromBufferPromise(zip, options);
    }
  } catch (err) {
    throw new BuildError("invalid_zip", `Not a readable zip file (${(err as Error).message}).`);
  }
  const close = () => {
    if (zipfile.isOpen) zipfile.close();
  };

  try {
    if (zipfile.entryCount > MAX_ENTRIES) {
      throw new BuildError("too_many_entries", `The zip has ${zipfile.entryCount} entries; the limit is ${MAX_ENTRIES}.`);
    }
    const entries: SourceEntry[] = [];
    const total = { bytes: 0 };
    let count = 0;
    try {
      for await (const entry of zipfile.eachEntry()) {
        if (++count > MAX_ENTRIES) throw new BuildError("too_many_entries", `The zip has more than ${MAX_ENTRIES} entries.`);
        const raw = yauzl.getFileNameLowLevel(entry.generalPurposeBitFlag, entry.fileNameRaw, entry.extraFields, true);
        const shown = JSON.stringify(raw);
        // Unix permissions live in the high 16 bits; zips from other systems leave them 0.
        const type = (entry.externalFileAttributes >>> 16) & S_IFMT;
        if (type === S_IFLNK) throw new BuildError("symlink", `Symbolic links are not allowed: ${shown}`);
        if (type !== 0 && type !== S_IFREG && type !== S_IFDIR) throw new BuildError("special_file", `Only regular files are allowed: ${shown}`);
        if (entry.isEncrypted()) throw new BuildError("encrypted", `Encrypted entries are not supported: ${shown}`);
        const { path, dir } = checkEntryPath(raw);
        if (dir || type === S_IFDIR) continue;
        if (!entry.canDecodeFileData()) {
          throw new BuildError("unsupported_compression", `${shown} uses compression method ${entry.compressionMethod}; use deflate or store.`);
        }
        if (entry.uncompressedSize > BOMB_MIN_BYTES && entry.uncompressedSize > BOMB_RATIO * entry.compressedSize) {
          throw new BuildError("zip_bomb", `${shown} expands more than ${BOMB_RATIO}:1; this looks like a zip bomb.`);
        }
        addTotal(total, entry.uncompressedSize, limits);
        entries.push({ name: path, size: entry.uncompressedSize, open: () => zipfile.openReadStreamPromise(entry) });
      }
    } catch (err) {
      if (err instanceof BuildError) throw err;
      throw new BuildError("invalid_zip", `The zip is damaged (${(err as Error).message}).`);
    }
    return { entries, sha256, close };
  } catch (err) {
    close();
    throw err;
  }
}

export async function openDirectory(root: string, limits: Limits): Promise<Source> {
  const entries: SourceEntry[] = [];
  const total = { bytes: 0 };
  let count = 0;
  const walk = async (dir: string, rel: string): Promise<void> => {
    const names = (await readdir(dir)).sort();
    for (const name of names) {
      if (++count > MAX_ENTRIES) throw new BuildError("too_many_entries", `The folder has more than ${MAX_ENTRIES} entries.`);
      const full = join(dir, name);
      const relPath = rel ? `${rel}/${name}` : name;
      const st = await lstat(full); // never follow links
      if (st.isSymbolicLink()) throw new BuildError("symlink", `Symbolic links are not allowed: ${JSON.stringify(relPath)}`);
      if (st.isDirectory()) {
        checkEntryPath(`${relPath}/`);
        await walk(full, relPath);
      } else if (st.isFile()) {
        const { path } = checkEntryPath(relPath);
        addTotal(total, st.size, limits);
        entries.push({ name: path, size: st.size, open: async () => createReadStream(full) });
      } else {
        throw new BuildError("special_file", `Only regular files are allowed: ${JSON.stringify(relPath)}`);
      }
    }
  };
  const st = await lstat(root).catch(() => null);
  if (!st?.isDirectory()) throw new BuildError("build_not_found", `Not a directory: ${root}`);
  await walk(root, "");
  return { entries, sha256: null, close: () => {} };
}
