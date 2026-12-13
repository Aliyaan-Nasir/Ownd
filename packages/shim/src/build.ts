import { fileURLToPath } from "node:url";
import { FRAME_INTERVAL_MS, INPUT_THROTTLE_MS, SHIM_PROTOCOL } from "@ownd/core";
import type { ShimConfig } from "./types";
import { SHIM_VERSION } from "./version";

export interface BuildShimOptions {
  /** Exact origin of the play page, e.g. `http://localhost:43000`; baked into the script. */
  parentOrigin: string;
  /** Defaults to true; tests may turn it off to read the output. */
  minify?: boolean;
}

/** Returns `origin` if it is exactly a serialized http(s) origin, otherwise throws. */
export function assertOrigin(origin: string): string {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new Error(`parentOrigin is not a URL: ${origin}`);
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.origin !== origin) {
    throw new Error(`parentOrigin must be an exact http(s) origin such as https://play.example, got ${origin}`);
  }
  return origin;
}

/** Bundles the shim into one IIFE string with the parent origin and protocol constants baked in. */
export async function buildShim(opts: BuildShimOptions): Promise<string> {
  const config: ShimConfig = {
    parentOrigin: assertOrigin(opts.parentOrigin),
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
