import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DatabaseInUseError, lockPgliteDir, openDatabase } from "../src/db/client";

const fresh = () => join(mkdtempSync(join(tmpdir(), "ownd-db-")), "db");

describe("PGlite directory lock", () => {
  it("refuses a second opener while the first holds the database, and frees it on close", async () => {
    const dir = fresh();
    const first = await openDatabase(`pglite://${dir}`);
    expect(existsSync(`${dir}.lock`)).toBe(true);
    // A second process (the seed, while the API runs) must be refused, never allowed to write.
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]);
    writeFileSync(`${dir}.lock`, String(child.pid));
    expect(() => lockPgliteDir(dir)).toThrow(DatabaseInUseError);
    child.kill();
    writeFileSync(`${dir}.lock`, String(process.pid));
    await first.close();
    expect(existsSync(`${dir}.lock`)).toBe(false);
    const again = await openDatabase(`pglite://${dir}`);
    await again.close();
  });

  it("takes over a lock left by a process that is gone", () => {
    const dir = fresh();
    writeFileSync(`${dir}.lock`, "999999");
    const release = lockPgliteDir(dir);
    expect(existsSync(`${dir}.lock`)).toBe(true);
    release();
    expect(existsSync(`${dir}.lock`)).toBe(false);
  });
});
