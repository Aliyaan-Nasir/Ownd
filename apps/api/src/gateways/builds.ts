/**
 * BuildProcessor: unpacks and checks a developer's zip and activates it for the game host.
 * The implementation is `@ownd/builds`, loaded with a dynamic import through a variable specifier
 * (BUILDS_PACKAGE; empty disables uploads), so tests inject a fake and the API still starts if the
 * package is ever missing. It throws `BuildError` (name "BuildError") for rejected zips.
 */
import type { BuildReport } from "@ownd/core";

export interface ProcessedBuild {
  buildId: string;
  dir: string;
  report: BuildReport;
}

export interface BuildProcessor {
  /** `zip` is the path of the uploaded file (streamed to disk) or its bytes. */
  processBuild(input: { zip: Buffer | string; gamesDir: string; slug: string }): Promise<ProcessedBuild>;
  activateBuild(gamesDir: string, slug: string, buildId: string): Promise<void> | void;
}

interface Logger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
}

export async function loadBuildProcessor(spec: string, log: Logger): Promise<BuildProcessor | null> {
  if (!spec) return null;
  try {
    const mod = (await import(/* @vite-ignore */ spec)) as Partial<BuildProcessor> & { default?: Partial<BuildProcessor> };
    const impl = typeof mod.processBuild === "function" ? mod : mod.default;
    if (!impl || typeof impl.processBuild !== "function" || typeof impl.activateBuild !== "function") {
      log.warn({ spec }, "build package has no processBuild/activateBuild; uploads disabled");
      return null;
    }
    log.info({ spec }, "build processor loaded");
    return { processBuild: impl.processBuild.bind(impl), activateBuild: impl.activateBuild.bind(impl) };
  } catch (err) {
    log.warn({ spec, err: (err as Error).message }, "build package not available; uploads disabled");
    return null;
  }
}
