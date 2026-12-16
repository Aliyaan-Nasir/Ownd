/**
 * The banned-terms gate: names that must never appear in a tracked file or in the built web app.
 * The list itself lives in an ignored file (internal/design-banned-terms.txt), so the names are never written into the repo.
 * One term per line, matched as a whole word, case-insensitive; a leading "=" makes a term case-sensitive; "#" starts a comment.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { ROOT } from "./paths";

export const TERMS_FILE = join(ROOT, "internal", "design-banned-terms.txt");

const TEXT = /\.(md|ts|tsx|mts|mjs|cjs|js|jsx|json|css|scss|html|txt|yml|yaml|svg|toml|sh|py|map|rsc|webmanifest)$/;

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The patterns from the ignored list, or null when the list is absent (a fresh clone). */
export function loadTerms(file = TERMS_FILE): RegExp[] | null {
  if (!existsSync(file)) return null;
  return readFileSync(file, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      const exact = l.startsWith("=");
      const term = exact ? l.slice(1) : l;
      // Word edges that also treat "-", "_", "/", "@" and "." as separators, so "x-term", "term.css" and "@term/x" all match.
      return new RegExp(`(?<![A-Za-z0-9])${escape(term)}(?![A-Za-z0-9])`, exact ? "g" : "gi");
    });
}

/** Every hit in the given files: "path:line: term". */
export function scanFiles(files: string[], terms: RegExp[], base = ROOT): string[] {
  const hits: string[] = [];
  for (const file of files) {
    const rel = relative(base, file);
    for (const re of terms) {
      re.lastIndex = 0;
      const m = re.exec(rel);
      if (m) hits.push(`${rel}: file name: ${m[0]}`);
    }
    if (!TEXT.test(file) && !/(^|\/)[^.]+$/.test(rel)) continue;
    let text: string;
    try {
      if (statSync(file).size > 8_000_000) continue;
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const lines = text.split("\n");
    for (const re of terms) {
      re.lastIndex = 0;
      if (!re.test(text)) continue;
      lines.forEach((line, i) => {
        re.lastIndex = 0;
        const m = re.exec(line);
        if (m) hits.push(`${rel}:${i + 1}: ${m[0]}`);
      });
    }
  }
  return hits;
}

/** All files under a folder, recursively. */
export function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "node_modules" && name !== "cache") out.push(...walk(p));
    } else out.push(p);
  }
  return out;
}
