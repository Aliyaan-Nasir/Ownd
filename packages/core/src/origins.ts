/**
 * Play page origins (`PLAY_ORIGIN`): the pages allowed to frame games and to talk to the pause shim.
 * One deployment can answer on several addresses (a new domain beside the old one), and a wallet's passkey is
 * bound to the address it was made on, so the setting is a short list with the primary first.
 */

/** Returns `origin` if it is exactly a serialized http(s) origin (no path, no trailing slash), otherwise throws. */
export function assertOrigin(origin: string): string {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new Error(`origin is not a URL: ${origin}`);
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.origin !== origin) {
    throw new Error(`origin must be an exact http(s) origin such as https://play.example, got ${origin}`);
  }
  return origin;
}

/**
 * Parses a comma-separated list of exact origins, such as `https://a.example,https://b.example`.
 * Spaces around entries are ignored; an empty entry, an entry that is not an exact origin or a repeated
 * entry throws, with `name` (the variable read; pass "" to leave it out) before the problem.
 * The result is never empty and keeps the order given (the first is the primary).
 */
export function parseOrigins(value: string, name = "PLAY_ORIGIN"): string[] {
  const fail = (problem: string): never => {
    throw new Error(name ? `${name}: ${problem}` : problem);
  };
  const origins: string[] = [];
  for (const raw of value.split(",")) {
    const entry = raw.trim();
    if (!entry) fail(`empty entry in ${JSON.stringify(value)}`);
    try {
      assertOrigin(entry);
    } catch (e) {
      fail((e as Error).message);
    }
    if (origins.includes(entry)) fail(`${entry} is listed twice`);
    origins.push(entry);
  }
  return origins;
}
