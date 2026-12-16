/**
 * Banned-terms gate (see lib/terms.ts): every tracked file, every commit message, and any built folders named on the command line.
 *   pnpm ops src/banned-terms.ts                       tracked files and commit messages
 *   pnpm ops src/banned-terms.ts apps/web/.next        also the built web app
 * Exits 1 on any hit. Without the ignored list (a fresh clone) it says so and exits 0.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { ROOT } from "./lib/paths";
import { loadTerms, scanFiles, TERMS_FILE, walk } from "./lib/terms";

const terms = loadTerms();
if (!terms) {
  console.log(`banned terms: no list at ${TERMS_FILE}, nothing to check`);
  process.exit(0);
}
const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" })
  .split("\n")
  .filter(Boolean)
  .map((f) => join(ROOT, f))
  .filter((f) => existsSync(f));
const hits = scanFiles(tracked, terms);

const log = execFileSync("git", ["log", "--format=%H%n%B%n--end--"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
for (const entry of log.split("--end--\n")) {
  const [hash, ...body] = entry.split("\n");
  const text = body.join("\n");
  for (const re of terms) {
    re.lastIndex = 0;
    const m = re.exec(text);
    if (m && hash) hits.push(`commit ${hash.slice(0, 7)}: ${m[0]}`);
  }
}

for (const dir of process.argv.slice(2)) hits.push(...scanFiles(walk(resolve(ROOT, dir)), terms));

if (hits.length) {
  console.log(`banned terms: ${hits.length} hit(s)\n${hits.slice(0, 200).join("\n")}`);
  process.exit(1);
}
console.log(`banned terms: clean (${terms.length} terms, ${tracked.length} tracked files${process.argv.length > 2 ? `, plus ${process.argv.slice(2).join(", ")}` : ""})`);
