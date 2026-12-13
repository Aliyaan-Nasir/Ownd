/** Pure request parsing: which game a Host header names, and which file a raw request path names. */
import { SLUG_RE } from "@ownd/core";

export type HostTarget = { kind: "bare" } | { kind: "game"; slug: string };

/** Lowercased host name from a Host header, without port or trailing dot. */
export function hostName(header: string | undefined): string | null {
  if (!header) return null;
  let host = header.trim().toLowerCase();
  if (host.startsWith("[")) return null; // IPv6 literals never name a game
  const colon = host.lastIndexOf(":");
  if (colon !== -1) {
    if (!/^\d{1,5}$/.test(host.slice(colon + 1))) return null;
    host = host.slice(0, colon);
  }
  if (host.endsWith(".")) host = host.slice(0, -1);
  return host || null;
}

/** `games.localhost` is the bare games host; `<slug>.games.localhost` is a game; anything else is not ours. */
export function routeHost(header: string | undefined, gamesHost: string): HostTarget | null {
  const host = hostName(header);
  if (!host) return null;
  if (host === gamesHost) return { kind: "bare" };
  const suffix = `.${gamesHost}`;
  if (!host.endsWith(suffix)) return null;
  const slug = host.slice(0, -suffix.length);
  return SLUG_RE.test(slug) ? { kind: "game", slug } : null;
}

export interface RequestPath {
  /** Decoded, validated path segments (NFC). Empty for `/`. */
  segments: string[];
  /** The path names a directory (`/` or ends in `/`). */
  directory: boolean;
  /** The path exactly as requested, without the query. */
  raw: string;
}

/**
 * Parses the raw request target by hand (never through `new URL`, which would resolve dot segments).
 * Returns null for anything that is not a clean path: dot segments in any encoding, empty segments,
 * backslashes, control characters, encoded slashes or malformed percent-encoding.
 */
export function parseRequestPath(url: string): RequestPath | null {
  const end = url.search(/[?#]/);
  const raw = end === -1 ? url : url.slice(0, end);
  if (!raw.startsWith("/")) return null;
  const parts = raw.slice(1).split("/");
  const directory = raw.endsWith("/");
  if (directory) parts.pop();
  const segments: string[] = [];
  for (const part of parts) {
    if (part === "") return null;
    let seg: string;
    try {
      seg = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (seg === "." || seg === ".." || /[/\\]/.test(seg) || /[\u0000-\u001f\u007f]/.test(seg)) return null;
    segments.push(seg.normalize("NFC"));
  }
  return { segments, directory: directory || segments.length === 0, raw };
}
