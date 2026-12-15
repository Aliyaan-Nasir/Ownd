/**
 * The Ed25519 key that signs play tokens: a 0x-prefixed 32-byte hex seed in keys/play-token.key
 * (git-ignored, created by `pnpm ops src/keys.ts`). Tests build keys in memory and never read keys/.
 */
import { existsSync, readFileSync } from "node:fs";
import { playTokenKeyFromSeed, type PlayTokenKey } from "@ownd/play-token";

/** Loads the key, or returns null with a reason when the file is missing (play token routes then answer "unavailable"). */
export function loadPlayTokenKey(file: string): { key: PlayTokenKey | null; problem: string | null } {
  if (!existsSync(file)) return { key: null, problem: `no play token key at ${file}` };
  const seed = readFileSync(file, "utf8").trim();
  if (!/^0x[0-9a-f]{64}$/.test(seed)) throw new Error(`${file} is not a 0x-prefixed 32-byte hex seed`);
  return { key: playTokenKeyFromSeed(seed), problem: null };
}
