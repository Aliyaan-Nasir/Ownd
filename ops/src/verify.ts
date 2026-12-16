/**
 * `pnpm verify`: one command that runs every check and every test, and checks the README's claims.
 *   pnpm verify          typecheck, lint, all unit and integration tests, repo hygiene, README claims
 *   pnpm verify --live   also the live testnet journey (needs local fnn nodes; see README)
 * Exits non-zero on the first failing group, after printing a summary.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./lib/paths";

const live = process.argv.includes("--live");
const results: Array<{ name: string; ok: boolean; detail: string; ms: number }> = [];

function run(name: string, cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): boolean {
  const t = Date.now();
  process.stdout.write(`\n== ${name}\n`);
  const r = spawnSync(cmd, args, { cwd: opts.cwd ?? ROOT, env: { ...process.env, ...opts.env }, stdio: "inherit" });
  const ok = r.status === 0;
  results.push({ name, ok, detail: ok ? "passed" : `exit ${r.status}`, ms: Date.now() - t });
  return ok;
}

function check(name: string, fn: () => string | null): boolean {
  const t = Date.now();
  let problem: string | null;
  try {
    problem = fn();
  } catch (e) {
    problem = (e as Error).message;
  }
  results.push({ name, ok: problem === null, detail: problem ?? "passed", ms: Date.now() - t });
  process.stdout.write(`\n== ${name}: ${problem ?? "passed"}\n`);
  return problem === null;
}

const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);

// ---------- repo hygiene ----------
check("no secrets or private notes are tracked", () => {
  const bad = tracked.filter((f) => /^(keys\/|internal\/|var\/)|(^|\/)\.env($|\.(?!example))|^BRIEF\.md$|(^|\/)(CLAUDE(\.local)?|AGENTS)\.md$|\.key$/.test(f));
  return bad.length ? `tracked: ${bad.join(", ")}` : null;
});
check("ignore rules cover secrets and notes", () => {
  const r = spawnSync("git", ["check-ignore", "BRIEF.md", "internal/research", ".env", "CLAUDE.local.md", "keys/x.key", "var/x"], { cwd: ROOT, encoding: "utf8" });
  const ignored = r.stdout.split("\n").filter(Boolean).length;
  return ignored === 6 ? null : `only ${ignored} of 6 paths are ignored`;
});
check("no em dash in tracked text", () => {
  const text = tracked.filter((f) => /\.(md|ts|tsx|mjs|js|json|css|yml|yaml|html|txt)$/.test(f) && !f.startsWith("games/") && f !== "pnpm-lock.yaml");
  const hits = text.filter((f) => existsSync(join(ROOT, f)) && readFileSync(join(ROOT, f), "utf8").includes(String.fromCharCode(0x2014)));
  return hits.length ? `em dash in ${hits.join(", ")}` : null;
});
check("no banned terms in tracked files or commit messages", () => {
  const r = spawnSync("node", ["--no-deprecation", "--import", "tsx", "ops/src/banned-terms.ts"], { cwd: ROOT, encoding: "utf8" });
  return r.status === 0 ? null : r.stdout.trim().split("\n").slice(0, 6).join("; ");
});
check("CLAUDE.md stays short", () => {
  if (!existsSync(join(ROOT, "CLAUDE.md"))) return null; // agent notes are local and untracked
  const lines = readFileSync(join(ROOT, "CLAUDE.md"), "utf8").split("\n").length;
  return lines <= 60 ? null : `CLAUDE.md has ${lines} lines`;
});
check("every bundled game file is tracked (none silently ignored)", () => {
  const ignored = execFileSync("git", ["ls-files", "--others", "--ignored", "--exclude-standard", "games/"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((f) => f && !f.endsWith(".DS_Store"));
  return ignored.length ? `ignored game files: ${ignored.slice(0, 5).join(", ")}` : null;
});

// ---------- README claims ----------
check("README commands and files exist", () => {
  const readme = join(ROOT, "README.md");
  if (!existsSync(readme)) return "README.md is missing";
  const text = readFileSync(readme, "utf8");
  const problems: string[] = [];
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
  for (const m of text.matchAll(/`pnpm ([a-z][a-z:-]*)(?:\s[^`]*)?`/g)) {
    const script = m[1]!;
    if (!["install", "ops", "--filter", "exec"].includes(script) && !(script in pkg.scripts)) problems.push(`no root script "${script}"`);
  }
  for (const m of text.matchAll(/`pnpm ops (src\/[^\s`]+\.ts)/g)) if (!existsSync(join(ROOT, "ops", m[1]!))) problems.push(`missing ops/${m[1]}`);
  for (const m of text.matchAll(/\]\((?!https?:|#|mailto:)([^)\s]+)\)/g)) {
    const path = m[1]!.split("#")[0]!;
    if (path && !existsSync(join(ROOT, path))) problems.push(`broken link ${path}`);
  }
  return problems.length ? problems.join("; ") : null;
});

// ---------- types and tests ----------
const okTypes = run("typecheck (all packages)", "pnpm", ["-r", "typecheck"]);
const okLint = run("lint (all packages)", "pnpm", ["exec", "eslint", "."]) && (existsSync(join(ROOT, "apps/web/eslint.config.mjs")) ? run("lint (web)", "pnpm", ["--filter", "@ownd/web", "lint"]) : true);
const okTests = run("unit and integration tests (all packages)", "pnpm", ["-r", "--workspace-concurrency=1", "test"]);
if (live) run("live testnet journey", process.execPath, ["--no-deprecation", "--import", "tsx", "ops/src/harness/e2e-journey.ts"]);

process.stdout.write("\n== summary\n");
for (const r of results) process.stdout.write(`${r.ok ? "PASS" : "FAIL"}  ${r.name.padEnd(48)} ${(r.ms / 1000).toFixed(1).padStart(6)}s  ${r.ok ? "" : r.detail}\n`);
void okTypes;
void okLint;
void okTests;
process.exit(results.every((r) => r.ok) ? 0 : 1);
