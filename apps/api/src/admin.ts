/**
 * Operator commands (no admin HTTP route by design):
 *   pnpm --filter @ownd/api admin pending          lists games waiting for review
 *   pnpm --filter @ownd/api admin approve <slug>   puts a game in review live
 * Uses DATABASE_URL like the server.
 */
import { eq } from "drizzle-orm";
import { loadConfig } from "./config";
import { openDatabase } from "./db/client";
import * as s from "./db/schema";
import { approveGame } from "./services/games";
import { systemClock } from "./lib/util";

const [command, slug] = process.argv.slice(2);
const config = loadConfig();
const database = await openDatabase(config.databaseUrl);
const log = { info: (o: object, m?: string) => console.log(m ?? "", o) };
let code = 0;
try {
  if (command === "pending") {
    const rows = await database.db.select({ slug: s.games.slug, title: s.games.title, build: s.games.activeBuildId }).from(s.games).where(eq(s.games.status, "review"));
    if (rows.length === 0) console.log("no games are waiting for review");
    for (const r of rows) console.log(`${r.slug}\t${r.title}\t${r.build ?? "(no build)"}`);
  } else if (command === "approve" && slug) {
    const [game] = await database.db.select({ id: s.games.id, status: s.games.status }).from(s.games).where(eq(s.games.slug, slug));
    if (!game) throw new Error(`no game ${slug}`);
    const ok = await approveGame({ db: database.db, clock: systemClock, log }, game.id);
    if (!ok) throw new Error(`${slug} is ${game.status}, not in review with a build`);
    console.log(`${slug} is live`);
  } else {
    console.error("usage: admin pending | admin approve <slug>");
    code = 2;
  }
} catch (err) {
  console.error((err as Error).message);
  code = 1;
}
await database.close();
process.exit(code);
