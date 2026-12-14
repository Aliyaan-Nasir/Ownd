/**
 * Starts and stops Ownd's local services as single processes recorded in the PID ledger.
 * Each runs `node --import tsx <entry>` so the recorded PID is the server itself (no wrapper).
 * Usage: tsx src/svc.ts <start|stop|restart|status> <name...>
 */
import { join } from "node:path";
import { PORTS } from "./lib/ports";
import { ROOT, VAR_DIR } from "./lib/paths";
import { runningPid, startDetached, stopRecorded } from "./lib/procs";
import { peerAddresses } from "./lib/topology";

interface Svc {
  cwd: string;
  /** Script run with `node --import tsx`, or the JS entry of a CLI when `args` is given. */
  entry: string;
  /** Arguments after the entry (CLI services such as Next.js); omit for tsx scripts. */
  args?: string[];
  env?: Record<string, string>;
  port: number;
}

/** Environment for the API against the local testnet nodes; computed at start because the hub peer id comes from its log. */
export function apiEnv(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    PORT: String(PORTS.api),
    PLAY_ORIGIN: `http://localhost:${PORTS.web}`,
    GAMES_BASE_URL: `http://games.localhost:${PORTS.gamehost}`,
    GAMES_DIR: join(VAR_DIR, "games"),
    DATABASE_URL: `pglite://${join(VAR_DIR, "db")}`,
    HUB_RPC_URL: `http://127.0.0.1:${PORTS.hubRpc}`,
    HUB_PEER_ADDRESS: peerAddresses("hub").ws,
    TREASURY_KEY_FILE: join(ROOT, "keys", "treasury.key"),
    LICENCE_KEY_FILE: join(ROOT, "keys", "licence.key"),
    ...overrides,
  };
}

/** The rehearsal API: testnet chain, mainnet rules, its own database, the rehearsal nodes and the watchtower. */
export function rehearsalApiEnv(): Record<string, string> {
  return {
    NETWORK: "testnet",
    RULES: "mainnet",
    PORT: String(PORTS.rApi),
    PLAY_ORIGIN: `http://localhost:${PORTS.rWeb}`,
    GAMES_BASE_URL: `http://games.localhost:${PORTS.rGamehost}`,
    GAMES_DIR: join(VAR_DIR, "games"),
    DATABASE_URL: `pglite://${join(VAR_DIR, "rehearsal", "db-market")}`,
    // Mainnet's amounts: dollars at a market CKB price, so a $1 game is 800 CKB as on mainnet.
    USD_PER_CKB: "0.00125",
    USD_RATE_DATE: "2026-12-15",
    HUB_RPC_URL: `http://127.0.0.1:${PORTS.rhubRpc}`,
    HUB_PEER_ADDRESS: peerAddresses("rhub").ws,
    ALLOWED_NODE_HOSTS: `127.0.0.1:${PORTS.rdevRpc}`,
    WATCHTOWER_RPC_URL: `http://127.0.0.1:${PORTS.wtRpc}`,
    WATCHTOWER_KEY_FILE: join(ROOT, "keys", "wt.key"),
    HUB_MANUAL_ACCEPT: "true",
    TREASURY_KEY_FILE: join(ROOT, "keys", "treasury.key"),
    LICENCE_KEY_FILE: join(ROOT, "keys", "licence.key"),
    MINUTE_MS: "3000",
    SESSION_SILENCE_MS: "20000",
    RATE_LIMIT: "false",
  };
}

export const SERVICES: Record<string, Svc> = {
  api: { cwd: join(ROOT, "apps/api"), entry: "src/main.ts", port: PORTS.api },
  /** Second API instance for live end-to-end runs: 3-second minutes, its own database, same testnet nodes. */
  web: {
    cwd: join(ROOT, "apps/web"),
    entry: "node_modules/next/dist/bin/next",
    args: ["dev", "-p", String(PORTS.web), "-H", "127.0.0.1"],
    port: PORTS.web,
    env: {
      OWND_API_ORIGIN: `http://127.0.0.1:${PORTS.api}`,
      OWND_GAMES_BASE_URL: `http://games.localhost:${PORTS.gamehost}`,
      OWND_HUB_WSS_ORIGIN: `ws://127.0.0.1:${PORTS.hubP2p}`,
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
  /** Fast end-to-end stack: web 43060 -> e2e-api 43061 (3-second minutes) -> game host 43062. */
  "e2e-web": {
    cwd: join(ROOT, "apps/web"),
    entry: "node_modules/next/dist/bin/next",
    args: ["dev", "-p", String(PORTS.e2eWeb), "-H", "127.0.0.1"],
    port: PORTS.e2eWeb,
    env: {
      OWND_API_ORIGIN: `http://127.0.0.1:${PORTS.e2eApi}`,
      OWND_GAMES_BASE_URL: `http://games.localhost:${PORTS.e2eGamehost}`,
      OWND_HUB_WSS_ORIGIN: `ws://127.0.0.1:${PORTS.hubP2p}`,
      NEXT_TELEMETRY_DISABLED: "1",
      NEXT_DIST_DIR: ".next-e2e",
    },
  },
  "e2e-gamehost": {
    cwd: join(ROOT, "apps/gamehost"),
    entry: "src/main.ts",
    port: PORTS.e2eGamehost,
    env: { PORT: String(PORTS.e2eGamehost), GAMES_DIR: join(VAR_DIR, "games"), PLAY_ORIGIN: `http://localhost:${PORTS.e2eWeb}`, GAMES_BASE_URL: `http://games.localhost:${PORTS.e2eGamehost}` },
  },
  "e2e-api": {
    cwd: join(ROOT, "apps/api"),
    entry: "src/main.ts",
    port: PORTS.e2eApi,
    env: { PORT: String(PORTS.e2eApi), GAMES_BASE_URL: `http://games.localhost:${PORTS.e2eGamehost}`, PLAY_ORIGIN: `http://localhost:${PORTS.e2eWeb}`, MINUTE_MS: "3000", DATABASE_URL: `pglite://${join(VAR_DIR, "e2e", "db")}`, SESSION_SILENCE_MS: "20000", RATE_LIMIT: "false", SPONSOR_PER_IP_DAILY: "1000" },
  },
  harness: { cwd: join(ROOT, "ops"), entry: "src/harness/server.ts", port: PORTS.harness },
  /**
   * Mainnet rules rehearsed on testnet: web 43086 -> r-api 43087 (RULES=mainnet: no sponsor, deposits behind a
   * passkey, capped prices, the watchtower relay; 3-second minutes) -> r-gamehost 43088, on the rehearsal nodes
   * rhub/rdev and the watchtower wt. Seed with SEED_FILE=ops/src/rehearsal/games.json.
   */
  "r-web": {
    cwd: join(ROOT, "apps/web"),
    entry: "node_modules/next/dist/bin/next",
    args: ["dev", "-p", String(PORTS.rWeb), "-H", "127.0.0.1"],
    port: PORTS.rWeb,
    env: {
      OWND_API_ORIGIN: `http://127.0.0.1:${PORTS.rApi}`,
      OWND_GAMES_BASE_URL: `http://games.localhost:${PORTS.rGamehost}`,
      OWND_HUB_WSS_ORIGIN: `ws://127.0.0.1:${PORTS.rhubP2p}`,
      NEXT_PUBLIC_OWND_RULES: "mainnet",
      NEXT_PUBLIC_USD_PER_CKB: "0.00125",
      NEXT_PUBLIC_USD_RATE_DATE: "2026-12-15",
      NEXT_PUBLIC_OWND_WATCHTOWER_URL: `ws://127.0.0.1:${PORTS.rApi}/api/watchtower`,
      NEXT_TELEMETRY_DISABLED: "1",
      NEXT_DIST_DIR: ".next-rehearsal",
    },
  },
  "r-gamehost": {
    cwd: join(ROOT, "apps/gamehost"),
    entry: "src/main.ts",
    port: PORTS.rGamehost,
    env: { PORT: String(PORTS.rGamehost), GAMES_DIR: join(VAR_DIR, "games"), PLAY_ORIGIN: `http://localhost:${PORTS.rWeb}`, GAMES_BASE_URL: `http://games.localhost:${PORTS.rGamehost}` },
  },
  "r-api": {
    cwd: join(ROOT, "apps/api"),
    entry: "src/main.ts",
    port: PORTS.rApi,
    env: {},
  },
  gamehost: {
    cwd: join(ROOT, "apps/gamehost"),
    entry: "src/main.ts",
    port: PORTS.gamehost,
    env: { GAMES_DIR: join(VAR_DIR, "games"), PLAY_ORIGIN: `http://localhost:${PORTS.web}`, GAMES_BASE_URL: `http://games.localhost:${PORTS.gamehost}` },
  },
};

export function startService(name: string, extraEnv: Record<string, string> = {}): number {
  const s = SERVICES[name];
  if (!s) throw new Error(`unknown service ${name}`);
  const entry = join(s.cwd, s.entry);
  return startDetached({
    name: `svc-${name}`,
    command: process.execPath,
    args: s.args ? ["--no-deprecation", entry, ...s.args] : ["--no-deprecation", "--import", "tsx", entry],
    cwd: s.cwd,
    env: { ...(name === "api" || name === "e2e-api" ? apiEnv() : name === "r-api" ? rehearsalApiEnv() : {}), ...s.env, ...extraEnv },
    logFile: join(VAR_DIR, `${name}.log`),
    marker: entry,
  });
}

export function stopService(name: string): Promise<boolean> {
  const s = SERVICES[name]!;
  return stopRecorded(`svc-${name}`, join(s.cwd, s.entry));
}


if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...names] = process.argv.slice(2);
  for (const name of names) {
    const s = SERVICES[name];
    if (!s) throw new Error(`unknown service ${name}`);
    if (cmd === "stop" || cmd === "restart") console.log(`${name}: ${(await stopService(name)) ? "stopped" : "not running"}`);
    if (cmd === "start" || cmd === "restart") console.log(`${name}: pid ${startService(name)} on :${s.port}`);
    if (cmd === "status") console.log(`${name}: ${runningPid(`svc-${name}`, join(s.cwd, s.entry)) ?? "stopped"}`);
  }
}
