import { fileURLToPath } from "node:url";
import { FRAME_INTERVAL_MS, INPUT_THROTTLE_MS, SHIM_PROTOCOL, assertOrigin } from "@ownd/core";
import type { ShimConfig } from "./types";
import { SHIM_VERSION } from "./version";

export { assertOrigin };

export interface BuildShimOptions {
  /**
   * Exact origins of the play page, e.g. `["https://play.example", "https://old.example"]`, the primary first;
   * baked into the script. Not empty, no repeats.
   */
  parentOrigins: readonly string[];
  /** Defaults to true; tests may turn it off to read the output. */
  minify?: boolean;
}

function checkOrigins(origins: readonly string[]): string[] {
  if (origins.length === 0) throw new Error("parentOrigins must name at least one origin");
  const out: string[] = [];
  for (const origin of origins) {
    assertOrigin(origin);
    if (out.includes(origin)) throw new Error(`parentOrigins lists ${origin} twice`);
    out.push(origin);
  }
  return out;
}

/** Bundles the shim into one IIFE string with the parent origins and protocol constants baked in. */
export async function buildShim(opts: BuildShimOptions): Promise<string> {
  const config: ShimConfig = {
    parentOrigins: checkOrigins(opts.parentOrigins),
    proto: SHIM_PROTOCOL,
    version: SHIM_VERSION,
    frameIntervalMs: FRAME_INTERVAL_MS,
    inputThrottleMs: INPUT_THROTTLE_MS,
  };
  const { build } = await import("esbuild");
  const result = await build({
    entryPoints: [fileURLToPath(new URL("./entry.ts", import.meta.url))],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2020",
    minify: opts.minify ?? true,
    define: { __OWND_SHIM_CONFIG__: JSON.stringify(config) },
    banner: { js: `/* ownd pause shim ${SHIM_VERSION} */` },
    logLevel: "silent",
  });
  const out = result.outputFiles[0];
  if (!out) throw new Error("esbuild produced no output for the shim");
  return out.text;
}
