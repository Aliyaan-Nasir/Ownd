/**
 * Database connection. `pglite://<dir>` (default, local) and `memory:` use embedded PGlite;
 * `postgres://` uses node-postgres. SQL migrations under apps/api/drizzle are applied on open.
 */
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import pg from "pg";
import * as schema from "./schema";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export const MIGRATIONS_DIR = fileURLToPath(new URL("../../drizzle", import.meta.url));

export interface Database {
  db: Db;
  kind: "pglite" | "postgres";
  close(): Promise<void>;
}

/** Wraps an already-open PGlite (tests clone a migrated template). */
export function fromPglite(client: PGlite): Database {
  const db = drizzlePglite(client, { schema }) as unknown as Db;
  return { db, kind: "pglite", close: () => client.close() };
}

export async function migratePgliteClient(client: PGlite): Promise<void> {
  await migratePglite(drizzlePglite(client), { migrationsFolder: MIGRATIONS_DIR });
}

/** Another live process has this PGlite directory open. */
export class DatabaseInUseError extends Error {
  constructor(
    readonly dir: string,
    readonly pid: number,
  ) {
    super(`the database ${dir} is open in process ${pid}; stop it first (on the server: sudo systemctl stop ownd-api)`);
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM"; // exists, owned by another user
  }
}

/**
 * PGlite is a single-process database: two processes writing one directory corrupt its indexes (a seed run
 * while the API was up left every later UPDATE of those tables spinning). Each opener takes `<dir>.lock`
 * holding its PID; a lock whose process is gone is taken over.
 */
export function lockPgliteDir(dir: string): () => void {
  const path = `${dir.replace(/\/+$/, "")}.lock`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, "wx", 0o600);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      let held = true;
      const release = () => {
        if (!held) return;
        held = false;
        rmSync(path, { force: true });
        process.off("exit", release);
      };
      process.on("exit", release);
      return release;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const pid = Number(readFileSync(path, "utf8").trim());
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && alive(pid)) throw new DatabaseInUseError(dir, pid);
      rmSync(path, { force: true }); // stale: its process is gone
    }
  }
  throw new Error(`could not lock ${dir}`);
}

export async function openDatabase(url: string): Promise<Database> {
  if (url === "memory:" || url.startsWith("pglite://")) {
    if (url === "memory:") {
      const client = new PGlite();
      await migratePgliteClient(client);
      return fromPglite(client);
    }
    const dir = url.slice("pglite://".length);
    mkdirSync(dir, { recursive: true });
    const release = lockPgliteDir(dir);
    try {
      const client = new PGlite(dir);
      await migratePgliteClient(client);
      const database = fromPglite(client);
      return { ...database, close: () => database.close().finally(release) };
    } catch (err) {
      release();
      throw err;
    }
  }
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const db = drizzlePg(pool, { schema });
  await migratePg(db, { migrationsFolder: MIGRATIONS_DIR });
  return { db: db as unknown as Db, kind: "postgres", close: () => pool.end() };
}
