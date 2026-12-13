/** Browser entry bundled by `buildShim`; the config object is baked in with esbuild `define`. */
import { installShim, type ShimConfig } from "./runtime";

declare const __OWND_SHIM_CONFIG__: ShimConfig;

installShim(window, __OWND_SHIM_CONFIG__);
