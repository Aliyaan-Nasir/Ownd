/**
 * Dependency-free twin of `parseParentMessage` from @ownd/core.
 * The shim runs as the first script of every game, so it cannot carry zod (about 450 KB minified).
 * `test/validate.test.ts` checks this function against core's zod schema on a table of inputs.
 */
import type { ParentToGame } from "@ownd/core";

/** Same limit as `reason: z.string().max(64)` in core's protocol; zod counts code points. */
const MAX_REASON = 64;
/** Same as `PLAY_TOKEN_MAX_CHARS` and `PLAY_TOKEN_RE` in core's protocol (an ASCII-only pattern, so length is code points). */
export const MAX_PLAY_TOKEN = 2048;
const PLAY_TOKEN_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** Number of Unicode code points, the unit zod 4 uses for string length checks. */
export function codePoints(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

/** Cuts `s` to at most `max` code points without splitting a surrogate pair. */
export function truncateCodePoints(s: string, max: number): string {
  if (s.length <= max) return s;
  let out = "";
  let n = 0;
  for (const ch of s) {
    if (n++ === max) break;
    out += ch;
  }
  return out;
}

export function parseParentMessage(data: unknown, proto: string): ParentToGame | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (d.proto !== proto) return null;
  const p = proto as ParentToGame["proto"];
  switch (d.type) {
    case "hello":
      return typeof d.parentOrigin === "string" ? { proto: p, type: "hello", parentOrigin: d.parentOrigin } : null;
    case "pause":
      return typeof d.reason === "string" && codePoints(d.reason) <= MAX_REASON ? { proto: p, type: "pause", reason: d.reason } : null;
    case "resume":
      return { proto: p, type: "resume" };
    case "play-token":
      if (d.token === null) return { proto: p, type: "play-token", token: null };
      return typeof d.token === "string" && d.token.length <= MAX_PLAY_TOKEN && PLAY_TOKEN_RE.test(d.token) ? { proto: p, type: "play-token", token: d.token } : null;
    default:
      return null;
  }
}

/** Same bounds as `n: z.number().int().min(0).max(100_000)` in core's protocol. */
export const MAX_LEVEL = 100_000;

export function isValidLevel(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= MAX_LEVEL;
}

/** Same limit as `message: z.string().max(500)` in core's protocol. */
export const MAX_ERROR_LENGTH = 500;
