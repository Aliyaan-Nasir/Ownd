import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activateBuild, importDirectory } from "@ownd/builds";
import { CurrentBuilds } from "../src/current";

let work: string;
let gamesDir: string;
const ids: string[] = [];

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), "ownd-gamehost-current-"));
  gamesDir = join(work, "games");
  for (const version of ["1", "2"]) {
    const src = join(work, `src${version}`);
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, "index.html"), `<p>v${version}</p>`);
    ids.push((await importDirectory({ srcDir: src, gamesDir, slug: "snake" })).buildId);
  }
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe("CurrentBuilds", () => {
  it("reads current.json only when it changes, and sees an activation at once", async () => {
    const [a, b] = ids as [string, string];
    const reads: string[] = [];
    const builds = new CurrentBuilds(gamesDir, async (path) => {
      reads.push(path);
      return readFile(path, "utf8");
    });
    expect(await builds.get("snake")).toBeNull(); // extracted, never activated
    await activateBuild(gamesDir, "snake", a);
    for (let i = 0; i < 5; i++) expect((await builds.get("snake"))?.buildId).toBe(a);
    expect(reads).toHaveLength(1);

    await activateBuild(gamesDir, "snake", b);
    const record = await builds.get("snake");
    expect(record?.buildId).toBe(b);
    expect(record?.retired.map((r) => r.buildId)).toEqual([a]);
    expect(reads).toHaveLength(2);

    expect(await builds.get("nope")).toBeNull();
    expect(reads).toHaveLength(2);
  });
});
