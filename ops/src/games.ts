/**
 * Imports the bundled games (games/<slug>/files) into the game host's directory with the same
 * validation and shim injection an upload gets, and activates them.
 * Usage: tsx src/games.ts [gamesDir]   (default var/games)
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { activateBuild, importDirectory } from "@ownd/builds";
import { ROOT, VAR_DIR } from "./lib/paths";

export interface BundledGame {
  slug: string;
  title: string;
  blurb: string;
  developer: string;
  authorCredit: string;
  licenceSpdx: string;
  sourceUrl: string;
  sourceCommit: string;
  permission: "granted" | "not_endorsed";
  permissionStatement: string;
  attribution: string;
  priceCents: number;
  medianMinutes: number;
  freeMinutes: number;
  idleTimeoutS: number;
  /** Design viewport in CSS px (the smallest screen showing the whole game); null fills any screen. */
  viewport: { width: number; height: number } | null;
}

export function bundledGames(): BundledGame[] {
  const dir = join(ROOT, "games");
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => JSON.parse(readFileSync(join(dir, d.name, "game.json"), "utf8")) as BundledGame);
}

export async function importBundledGames(gamesDir: string): Promise<Array<{ slug: string; buildId: string }>> {
  const out = [];
  for (const g of bundledGames()) {
    const r = await importDirectory({ srcDir: join(ROOT, "games", g.slug, "files"), gamesDir, slug: g.slug });
    await activateBuild(gamesDir, g.slug, r.buildId);
    console.log(`${g.slug}: build ${r.buildId}, ${r.report.files} files, ${(r.report.bytes / 1024).toFixed(0)} KB, external hosts [${r.report.externalHosts.join(", ")}] ${r.report.warnings.length ? "warnings: " + r.report.warnings.join("; ") : ""}`);
    out.push({ slug: g.slug, buildId: r.buildId });
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await importBundledGames(process.argv[2] ?? join(VAR_DIR, "games"));
}
