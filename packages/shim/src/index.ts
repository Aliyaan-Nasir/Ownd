/**
 * Server-side entry: bundling and constants. The browser runtime (`./runtime`) is reached only through
 * the bundle, so importing this package never pulls DOM types into Node code.
 */
export { SHIM_VERSION, SHIM_PATH, SHIM_SCRIPT_TAG } from "./version";
export { buildShim, assertOrigin, type BuildShimOptions } from "./build";
export type { ShimConfig, OwndSdk, ShimHandle } from "./types";
