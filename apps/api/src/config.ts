/**
 * Environment configuration, validated with zod. Every variable is documented in .env.example.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { z } from "zod";
import { CHAINS, DEMO_RATE, marketRate, OWND_FEE_PPM, parseOrigins, RULES, type ChainProfile, type DisplayRate, type NetworkRules } from "@ownd/core";

/** Repository root (apps/api/src -> ../../..). */
export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const int = (def: number) => z.coerce.number().int().positive().default(def);
const bool = (def: boolean) =>
  z
    .enum(["true", "false", "1", "0"])
    .default(def ? "true" : "false")
    .transform((v) => v === "true" || v === "1");

const envSchema = z.object({
  /** The chain this process serves. One API process (and database) per network. */
  NETWORK: z.enum(["testnet", "mainnet"]).default("testnet"),
  /** The rules it applies; defaults to the network's own. "mainnet" rules on testnet rehearse mainnet with test CKB. */
  RULES: z.enum(["testnet", "mainnet"]).optional(),
  /** Market CKB price in US dollars for the display rate (required on mainnet), and the day it was taken. */
  USD_PER_CKB: z.coerce.number().positive().optional(),
  USD_RATE_DATE: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** The standalone watchtower that settles players' channels if one is force-closed (localhost fnn RPC). */
  WATCHTOWER_RPC_URL: z.string().url().optional(),
  /** The hub's auto-accept is off and the API accepts player channels (required on mainnet). */
  HUB_MANUAL_ACCEPT: bool(false),
  /** The watchtower node's CKB key: settlements land on it and are forwarded from it to players. */
  WATCHTOWER_KEY_FILE: z.string().optional(),
  /** Lost-channel recovery (services/recovery.ts): on unless set to off (an emergency switch; lost channels are still shown). */
  CHANNEL_RECOVERY: z.enum(["on", "off"]).optional(),
  PORT: int(43001),
  HOST: z.string().default("127.0.0.1"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /** The play page's origins, comma-separated, the primary first (the game host reads the same value). */
  PLAY_ORIGIN: z
    .string()
    .default("http://localhost:43000")
    .transform((v, ctx) => {
      try {
        return parseOrigins(v, "");
      } catch (err) {
        ctx.addIssue({ code: "custom", message: (err as Error).message });
        return z.NEVER;
      }
    }),
  GAMES_BASE_URL: z.string().url().default("http://games.localhost:43002"),
  GAMES_DIR: z.string().default(join(REPO_ROOT, "var", "games")),
  /** Where phone device-check reports are appended, one JSON object per line. */
  DEVICE_CHECKS_FILE: z.string().default(join(REPO_ROOT, "var", "device-checks.jsonl")),
  DATABASE_URL: z
    .string()
    .regex(/^(pglite:\/\/|postgres(ql)?:\/\/|memory:)/, "pglite://<dir>, postgres://... or memory:")
    .default(`pglite://${join(REPO_ROOT, "var", "db")}`),
  HUB_RPC_URL: z.string().url().default("http://127.0.0.1:43011"),
  HUB_RPC_TOKEN: z.string().optional(),
  HUB_PEER_ADDRESS: z.string().default(""),
  /** Defaults to the network's public endpoint. */
  CKB_RPC_URL: z.string().url().optional(),
  TREASURY_KEY_FILE: z.string().default(join(REPO_ROOT, "keys", "treasury.key")),
  LICENCE_KEY_FILE: z.string().default(join(REPO_ROOT, "keys", "licence.key")),
  SPONSOR_AMOUNT_CKB: int(1100),
  SPONSOR_DAILY_CEILING: int(50_000),
  SPONSOR_PER_IP_DAILY: int(3),
  MINUTE_MS: int(60_000),
  FEE_PPM: int(Number(OWND_FEE_PPM)),
  INVOICE_EXPIRY_S: int(300),
  SESSION_SILENCE_MS: int(45_000),
  INVOICE_CANCEL_GRACE_MS: int(30_000),
  TRUST_PROXY: z.string().default("loopback"),
  RATE_LIMIT: bool(true),
  RATE_LIMIT_MAX: int(600),
  PLAYER_RATE_LIMIT_MAX: int(300),
  /** host:port pairs a developer may name as a plain-http node RPC (the pilot nodes); https is always allowed. */
  ALLOWED_NODE_HOSTS: z.string().default("127.0.0.1:43021,127.0.0.1:43031"),
  MAX_UPLOAD_MB: int(200),
  BUILDS_PACKAGE: z.string().default("@ownd/builds"),
  JOBS: bool(true),

  // ---------- play tokens (server-side metering for multiplayer and streamed games) ----------
  /** Ed25519 seed (0x-prefixed 32-byte hex) that signs play tokens; without it the play token routes answer "unavailable". */
  PLAY_TOKEN_KEY_FILE: z.string().default(join(REPO_ROOT, "keys", "play-token.key")),
});

export interface Config {
  network: ChainProfile;
  rules: NetworkRules;
  rate: DisplayRate;
  watchtowerRpcUrl: string | null;
  watchtowerKeyFile: string | null;
  /** Whether a restored wallet may have the hub close a channel its browser lost. */
  channelRecovery: boolean;
  hubManualAccept: boolean;
  port: number;
  host: string;
  logLevel: string;
  /** Not read by any route (the web app proxies `/api`, so there is no CORS); validated so a bad value fails the boot. */
  playOrigins: string[];
  gamesBaseUrl: string;
  gamesDir: string;
  deviceChecksFile: string;
  databaseUrl: string;
  hubRpcUrl: string;
  hubRpcToken: string | null;
  hubPeerAddress: string;
  ckbRpcUrl: string;
  treasuryKeyFile: string;
  licenceKeyFile: string;
  sponsorAmountCkb: number;
  sponsorDailyCeilingCkb: number;
  sponsorPerIpDaily: number;
  minuteMs: number;
  feePpm: bigint;
  invoiceExpiryS: number;
  sessionSilenceMs: number;
  invoiceCancelGraceMs: number;
  trustProxy: boolean | string;
  rateLimit: boolean;
  rateLimitMax: number;
  playerRateLimitMax: number;
  allowedNodeHosts: string[];
  maxUploadBytes: number;
  buildsPackage: string;
  jobs: boolean;

  // ---------- play tokens ----------
  playTokenKeyFile: string;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`invalid environment: ${problems}`);
  }
  const e = parsed.data;
  const network = CHAINS[e.NETWORK];
  const rules = RULES[e.RULES ?? e.NETWORK];
  const ckbRpcUrl = e.CKB_RPC_URL ?? network.ckbRpcUrls[1] ?? network.ckbRpcUrls[0]!;
  const rate = e.USD_PER_CKB !== undefined ? marketRate(e.USD_PER_CKB, e.USD_RATE_DATE ?? "") : DEMO_RATE;
  if (e.NETWORK === "mainnet") {
    // Fail closed: a mainnet process with test settings refuses to start rather than run with real money.
    const problems: string[] = [];
    if (rules.rules !== "mainnet") problems.push("RULES must be mainnet");
    if (e.MINUTE_MS !== 60_000) problems.push("MINUTE_MS must be 60000");
    if (e.USD_PER_CKB === undefined || e.USD_RATE_DATE === undefined) problems.push("USD_PER_CKB and USD_RATE_DATE are required");
    if (/testnet/i.test(ckbRpcUrl)) problems.push("CKB_RPC_URL points at testnet");
    if (!e.RATE_LIMIT) problems.push("RATE_LIMIT must stay on");
    if (!e.HUB_MANUAL_ACCEPT) problems.push("HUB_MANUAL_ACCEPT must be on (the API, not the hub, decides whose channel is accepted)");
    if (!e.PLAY_ORIGIN.every((o) => o.startsWith("https://"))) problems.push("PLAY_ORIGIN must be https");
    // Ownd never sends CKB to players on mainnet: no treasury key may even be readable by this process.
    if (existsSync(e.TREASURY_KEY_FILE)) problems.push("TREASURY_KEY_FILE must not exist (no sponsor on mainnet)");
    // The watchtower settles players' shares to its own key: without the key nothing would forward them to the player.
    if (e.WATCHTOWER_RPC_URL && !(e.WATCHTOWER_KEY_FILE && existsSync(e.WATCHTOWER_KEY_FILE))) problems.push("WATCHTOWER_KEY_FILE must exist when WATCHTOWER_RPC_URL is set");
    if (problems.length) throw new Error(`refusing to start on mainnet: ${problems.join("; ")}`);
  }
  const trustProxy = e.TRUST_PROXY === "true" ? true : e.TRUST_PROXY === "false" ? false : e.TRUST_PROXY;
  return {
    network,
    rules,
    rate,
    watchtowerRpcUrl: e.WATCHTOWER_RPC_URL ?? null,
    watchtowerKeyFile: e.WATCHTOWER_KEY_FILE ?? null,
    channelRecovery: (e.CHANNEL_RECOVERY ?? "on") === "on",
    hubManualAccept: e.HUB_MANUAL_ACCEPT,
    port: e.PORT,
    host: e.HOST,
    logLevel: e.LOG_LEVEL,
    playOrigins: e.PLAY_ORIGIN,
    gamesBaseUrl: e.GAMES_BASE_URL,
    gamesDir: e.GAMES_DIR,
    deviceChecksFile: e.DEVICE_CHECKS_FILE,
    databaseUrl: e.DATABASE_URL,
    hubRpcUrl: e.HUB_RPC_URL,
    hubRpcToken: e.HUB_RPC_TOKEN ?? null,
    hubPeerAddress: e.HUB_PEER_ADDRESS,
    ckbRpcUrl,
    treasuryKeyFile: e.TREASURY_KEY_FILE,
    licenceKeyFile: e.LICENCE_KEY_FILE,
    sponsorAmountCkb: e.SPONSOR_AMOUNT_CKB,
    sponsorDailyCeilingCkb: e.SPONSOR_DAILY_CEILING,
    sponsorPerIpDaily: e.SPONSOR_PER_IP_DAILY,
    minuteMs: e.MINUTE_MS,
    feePpm: BigInt(e.FEE_PPM),
    invoiceExpiryS: e.INVOICE_EXPIRY_S,
    sessionSilenceMs: e.SESSION_SILENCE_MS,
    invoiceCancelGraceMs: e.INVOICE_CANCEL_GRACE_MS,
    trustProxy,
    rateLimit: e.RATE_LIMIT,
    rateLimitMax: e.RATE_LIMIT_MAX,
    playerRateLimitMax: e.PLAYER_RATE_LIMIT_MAX,
    allowedNodeHosts: e.ALLOWED_NODE_HOSTS.split(",")
      .map((h) => h.trim())
      .filter(Boolean),
    maxUploadBytes: e.MAX_UPLOAD_MB * 1024 * 1024,
    buildsPackage: e.BUILDS_PACKAGE,
    jobs: e.JOBS,

    // ---------- play tokens ----------
    playTokenKeyFile: e.PLAY_TOKEN_KEY_FILE,
  };
}
