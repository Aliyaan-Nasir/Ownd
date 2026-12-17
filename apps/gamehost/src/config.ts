import { fileURLToPath } from "node:url";
import { parseOrigins } from "@ownd/core";

export interface GamehostConfig {
  /** Root of extracted builds: `<gamesDir>/<slug>/<buildId>/`. */
  gamesDir: string;
  /** Base URL of the games domain; each game is served from `<slug>.<host of this URL>`. */
  gamesBaseUrl: string;
  /**
   * Origins of the play page (`PLAY_ORIGIN`, comma-separated, the primary first): the only pages allowed to
   * frame games and the only origins the shim talks to.
   */
  playOrigins: string[];
  port: number;
  host: string;
  /**
   * Other game hosts' TLS ask hooks to consult when this host does not know a domain (Caddy has one global ask
   * hook; the mainnet game host's domains are approved by asking it).
   */
  tlsAskAlso: string[];
}

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export function loadConfig(env: Record<string, string | undefined> = process.env): GamehostConfig {
  const port = Number(env.PORT ?? 43002);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error(`PORT must be a TCP port, got ${env.PORT}`);
  const gamesBaseUrl = env.GAMES_BASE_URL ?? "http://games.localhost:43002";
  new URL(gamesBaseUrl); // throws on a malformed URL
  return {
    gamesDir: env.GAMES_DIR ?? `${REPO_ROOT}var/games`,
    gamesBaseUrl,
    playOrigins: parseOrigins(env.PLAY_ORIGIN ?? "http://localhost:43000"),
    port,
    host: env.HOST ?? "127.0.0.1",
    tlsAskAlso: (env.TLS_ASK_ALSO ?? "")
      .split(",")
      .map((u) => u.trim())
      .filter(Boolean)
      .map((u) => {
        const url = new URL(u);
        if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error(`TLS_ASK_ALSO must be a loopback URL, got ${u}`);
        return url.toString();
      }),
  };
}
