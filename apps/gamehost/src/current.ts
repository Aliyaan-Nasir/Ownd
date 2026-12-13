import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { CURRENT_FILE, parseCurrent, type CurrentBuild } from "@ownd/builds";

export type ReadText = (path: string) => Promise<string>;

/**
 * Each game's current.json, read again only when the file changes. A request costs one async stat:
 * `activateBuild` replaces the file by an atomic rename, which gives it a new inode, so the very next
 * request sees an activation. Only games that have the file are kept, so made-up slugs cannot grow the cache.
 */
export class CurrentBuilds {
  private readonly cache = new Map<string, { version: string; record: CurrentBuild | null }>();

  constructor(
    private readonly gamesDir: string,
    private readonly read: ReadText = (path) => readFile(path, "utf8"),
  ) {}

  /** The record for a slug that has already passed `SLUG_RE`; null when the game has no active build. */
  async get(slug: string): Promise<CurrentBuild | null> {
    const file = join(this.gamesDir, slug, CURRENT_FILE);
    const st = await stat(file, { bigint: true }).catch(() => null);
    if (!st?.isFile()) {
      this.cache.delete(slug);
      return null;
    }
    const version = `${st.ino}:${st.size}:${st.mtimeNs}`;
    const hit = this.cache.get(slug);
    if (hit?.version === version) return hit.record;
    // If the file is replaced between the stat and this read, the next request sees a new version and reads again.
    const record = parseCurrent(await this.read(file).catch(() => ""));
    this.cache.set(slug, { version, record });
    return record;
  }
}
