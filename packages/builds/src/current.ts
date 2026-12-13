import { randomBytes } from "node:crypto";
import { access, open, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { BuildError } from "./errors";
import { BUILD_ID_RE, buildDir, gameDir } from "./paths";

export const CURRENT_FILE = "current.json";

/**
 * How long a replaced build stays servable. The game host pins every page load to its build
 * (`/b/<buildId>/...`), so a page opened before an activation keeps loading its own files for this long.
 */
export const RETIRED_GRACE_MS = 24 * 60 * 60 * 1000;
/** Bounds current.json when a game is activated over and over. */
const MAX_RETIRED = 16;

export interface RetiredBuild {
  buildId: string;
  /** Unix milliseconds when another build replaced it. */
  retiredAt: number;
}

export interface CurrentBuild {
  buildId: string;
  /** Unix milliseconds. */
  activatedAt: number;
  /** Builds replaced within the last RETIRED_GRACE_MS, newest first. */
  retired: RetiredBuild[];
}

/**
 * Points `<gamesDir>/<slug>/current.json` at an extracted build, atomically (write, fsync, rename),
 * and keeps the build it replaces servable for RETIRED_GRACE_MS.
 * Activations of one game must not run concurrently: the later write would drop the other's retired build.
 */
export async function activateBuild(gamesDir: string, slug: string, buildId: string): Promise<CurrentBuild> {
  const dir = buildDir(gamesDir, slug, buildId);
  if (!(await stat(join(dir, "index.html")).catch(() => null))?.isFile()) {
    throw new BuildError("build_not_found", `Build ${buildId} of ${slug} does not exist.`);
  }
  const now = Date.now();
  const previous = await readCurrent(gamesDir, slug);
  const candidates = previous ? [{ buildId: previous.buildId, retiredAt: now }, ...previous.retired] : [];
  const retired: RetiredBuild[] = [];
  for (const r of candidates) {
    if (r.buildId === buildId || now - r.retiredAt >= RETIRED_GRACE_MS || retired.some((k) => k.buildId === r.buildId)) continue;
    retired.push(r);
  }
  const record: CurrentBuild = { buildId, activatedAt: now, retired: retired.slice(0, MAX_RETIRED) };
  const target = join(gameDir(gamesDir, slug), CURRENT_FILE);
  const tmp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const fh = await open(tmp, "wx");
    try {
      await fh.writeFile(`${JSON.stringify(record)}\n`);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  return record;
}

/** Parses current.json; null when it is not a valid record. Files written before `retired` existed parse with none. */
export function parseCurrent(json: string): CurrentBuild | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  const r = parsed as Partial<CurrentBuild> | null;
  if (typeof r?.buildId !== "string" || !BUILD_ID_RE.test(r.buildId)) return null;
  const retired = Array.isArray(r.retired)
    ? r.retired.filter((x): x is RetiredBuild => typeof x?.buildId === "string" && BUILD_ID_RE.test(x.buildId) && Number.isFinite(x.retiredAt))
    : [];
  return { buildId: r.buildId, activatedAt: Number.isFinite(r.activatedAt) ? (r.activatedAt as number) : 0, retired };
}

/** The current.json record of a game, or null when there is none or it is unreadable. */
export async function readCurrent(gamesDir: string, slug: string): Promise<CurrentBuild | null> {
  const json = await readFile(join(gameDir(gamesDir, slug), CURRENT_FILE), "utf8").catch(() => null);
  return json === null ? null : parseCurrent(json);
}

/** The active build id of a game, or null when none is active or its folder is gone. */
export async function currentBuild(gamesDir: string, slug: string): Promise<string | null> {
  const record = await readCurrent(gamesDir, slug);
  if (!record) return null;
  return (await access(join(gamesDir, slug, record.buildId)).then(() => true, () => false)) ? record.buildId : null;
}

/** Whether a page pinned to `buildId` may still load its files: the build is active or was replaced within the grace period. */
export function isServable(record: CurrentBuild, buildId: string, now: number): boolean {
  return buildId === record.buildId || record.retired.some((r) => r.buildId === buildId && now - r.retiredAt < RETIRED_GRACE_MS);
}
