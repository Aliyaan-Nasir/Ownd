// @vitest-environment node
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { GamePublic } from "@ownd/core";
import { describe, expect, it } from "vitest";
import { llmsFullTxt, llmsTxt } from "../lib/llms";
import { SITE_URL } from "../lib/site";

const APP = fileURLToPath(new URL("../app/", import.meta.url));

/** Every route the app serves, as a pattern: route groups dropped, dynamic segments matching one segment. */
function routes(dir = APP): RegExp[] {
  const out: RegExp[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...routes(path));
    else if (dir === APP && (name === "sitemap.ts" || name === "robots.ts")) out.push(name === "sitemap.ts" ? /^\/sitemap\.xml$/ : /^\/robots\.txt$/);
    else if (name === "page.tsx" || name === "route.ts") {
      const segments = relative(APP, dir)
        .split(sep)
        .filter((s) => s && !s.startsWith("("))
        .map((s) => (s.startsWith("[") ? "[^/]+" : s.replace(/\./g, "\\.")));
      out.push(new RegExp(`^/${segments.join("/")}$`));
    }
  }
  return out;
}

/** The site paths a text links to, with "<slug>" placeholders filled in. */
function sitePaths(text: string): string[] {
  const prefix = SITE_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...text.matchAll(new RegExp(`${prefix}(/[^\\s)]*)`, "g"))].map((m) => (m[1] ?? "/").replace(/[.,:;]$/, "").replace(/<slug>/g, "some-game"));
}

const GAME = {
  slug: "elevator-saga",
  title: "Elevator Saga",
  authorCredit: "Magnus Wolffelt",
  licenceSpdx: "MIT",
  priceShannons: "30000000000",
  rateShannons: "300000000",
  freeMinutes: 10,
  minutesToOwn: 110,
} as GamePublic;

describe("llms.txt", () => {
  it("links only to pages the app serves", () => {
    const known = routes();
    const paths = [...sitePaths(llmsFullTxt([GAME])), ...sitePaths(llmsTxt([]))];
    expect(paths.length).toBeGreaterThan(10);
    for (const p of paths) expect(known.some((r) => r.test(p)), p).toBe(true);
  });

  it("names the landing as home and the library as the game list", () => {
    const text = llmsTxt([]);
    expect(text).toContain(`- [Home](${SITE_URL}/): `);
    expect(text).toContain(`- [Library](${SITE_URL}/library): the current game list`);
    expect(text).toContain(`- [Library](${SITE_URL}/library): every live game`);
    expect(text).not.toMatch(/\[Store\]|The store/);
  });

  it("lists each live game with its game page and play page", () => {
    const text = llmsTxt([GAME]);
    expect(text).toContain(`[Elevator Saga](${SITE_URL}/g/elevator-saga)`);
    expect(text).toContain(`Play: ${SITE_URL}/play/elevator-saga`);
  });
});
