import { fileURLToPath } from "node:url";
import { join } from "node:path";

/** Absolute path of the repository root. */
export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const KEYS_DIR = join(ROOT, "keys");
export const VAR_DIR = join(ROOT, "var");
