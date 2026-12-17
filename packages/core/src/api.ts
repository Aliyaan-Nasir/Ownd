/**
 * HTTP API contract between apps/web and apps/api.
 * Amounts travel as decimal strings of shannons; times as Unix milliseconds.
 * Player routes use `Authorization: Bearer <token>`; the token is issued after the player signs a
 * server nonce with their CKB key. Developer routes use a separate developer token.
 */
import { z } from "zod";
import { evidenceSchema } from "./evidence";
import { SLUG_RE } from "./protocol";
import { viewportSchema } from "./viewport";

const amount = z.string().regex(/^\d+$/, "decimal shannons");
const hash32 = z.string().regex(/^0x[0-9a-f]{64}$/);
const pubkey = z.string().regex(/^0[23][0-9a-f]{64}$/);
const slug = z.string().regex(SLUG_RE);
const id = z.string().min(1).max(64);

export const ARMS = ["A", "B"] as const;
export const armSchema = z.enum(ARMS);
export type Arm = z.infer<typeof armSchema>;

/** The 7-stage funnel. */
export const FUNNEL_STAGES = ["opened", "pressed_play", "channel_ready", "first_paid_minute", "paid_minutes", "second_session", "reached_cap"] as const;
export const funnelStageSchema = z.enum(FUNNEL_STAGES);
export type FunnelStage = z.infer<typeof funnelStageSchema>;

/** CCC `Signature` object as produced by `signer.signMessage(message)`. */
export const cccSignatureSchema = z.object({
  // CkbSecp256k1 is 65 bytes of hex; a JoyID passkey signature is JSON carrying a WebAuthn assertion.
  signature: z.string().min(1).max(4096),
  identity: z.string().min(1).max(256),
  signType: z.string().min(1).max(64),
});
export type CccSignature = z.infer<typeof cccSignatureSchema>;

export const errorSchema = z.object({ code: z.string(), message: z.string() });
export type ApiError = z.infer<typeof errorSchema>;

/** Error codes the web app maps to UI states. */
export const ERROR_CODES = [
  "unauthorized",
  "not_found",
  "invalid_request",
  "device_conflict",
  "budget_exhausted",
  "owned",
  "not_due",
  "free_minute",
  "minute_conflict",
  "invoice_failed",
  "developer_node_offline",
  "rate_limited",
  "sponsor_unavailable",
  "wrong_network",
  "game_unavailable",
  /** The wallet's watchtower link is down: the page restarts its node (which reconnects it) and asks again. */
  "watchtower_offline",
  "internal",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

// ---------- auth and players ----------

export const nonceResponse = z.object({ nonce: z.string(), expiresAt: z.number() });

/** The message a player or developer signs: binds the nonce to this service. */
export function authMessage(nonce: string, purpose: "player" | "developer"): string {
  return `Ownd ${purpose} sign-in\nnonce: ${nonce}`;
}

export const registerPlayerRequest = z.object({
  nonce: z.string().min(16).max(128),
  ckbAddress: z.string().min(10).max(200),
  nodePubkey: pubkey,
  signature: cccSignatureSchema,
  adultConfirmed: z.literal(true),
});
export const registerPlayerResponse = z.object({ playerId: id, token: z.string(), ckbLockHash: hash32 });

export const budgetSchema = z.object({
  dailyLimit: amount,
  spentToday: amount,
  alerted50: z.boolean(),
  alerted90: z.boolean(),
  day: z.string(),
});
export type Budget = z.infer<typeof budgetSchema>;
export const BUDGET_PRESETS_CENTS = [100, 300, 500, 1000] as const;
export const DEFAULT_DAILY_BUDGET_CENTS = 100;

export const progressSchema = z.object({
  slug,
  title: z.string(),
  activeMs: z.number().int().min(0),
  freeMinutesUsed: z.number().min(0),
  paidMinutes: z.number().int().min(0),
  paidShannons: amount,
  creditsAvailable: z.number().int().min(0),
  creditsUsed: z.number().int().min(0),
  lockedPriceShannons: amount.nullable(),
  ownedAt: z.number().nullable(),
  sporeId: hash32.nullable(),
  licenceTxHash: hash32.nullable(),
  /** "pending": minted and sent, waiting for the chain to confirm it (sporeId is filled once confirmed). */
  licenceStatus: z.enum(["none", "pending", "confirmed", "failed"]).default("none"),
});
export type ProgressDto = z.infer<typeof progressSchema>;

export const meResponse = z.object({
  playerId: id,
  ckbAddress: z.string(),
  nodePubkey: pubkey,
  budget: budgetSchema,
  progress: z.array(progressSchema),
  sponsor: z.object({ status: z.enum(["none", "sent", "confirmed"]), txHash: hash32.nullable(), amount: amount.nullable() }),
  passkey: z.object({ credentialId: z.string(), prfSalt: z.string() }).nullable(),
});
export type MeResponse = z.infer<typeof meResponse>;

export const putBudgetRequest = z.object({ dailyLimit: amount });

export const sponsorResponse = z.object({ status: z.enum(["sent", "already", "confirmed"]), txHash: hash32, amount });

export const passkeyRecordRequest = z.object({
  credentialId: z.string().min(8).max(512),
  prfSalt: z.string().min(8).max(256),
  /** Should-have: AES-GCM blob of the two keys, unusable without the passkey. */
  encryptedBackup: z.string().max(4096).nullable(),
});

/**
 * `GET /api/passkeys/:credentialId` (no auth): what a cleared browser needs to restore its wallet with
 * the passkey. Nothing in it is usable without the passkey's PRF output.
 */
export const passkeyBackupResponse = z.object({
  credentialId: z.string(),
  prfSalt: z.string(),
  encryptedBackup: z.string().nullable(),
});

// ---------- lost channels ----------

/**
 * A channel's live state (who holds how much right now) lives only in the browser that opened it. After a cleared
 * browser the restored wallet has its keys but not that state, so it cannot use or close the channel; the hub still
 * holds it. Recovery: the player signs a request naming the channels, the hub force-closes them, Ownd's watchtower
 * (which holds each channel's settlement key and latest balances) claims the player's share after the commitment
 * delay, and the API forwards it to the player's own address.
 */
export const RECOVERY_STATUSES = [
  /** The hub was asked to force-close the channel. */
  "closing",
  /** The commitment is on chain; the share can be claimed once the commitment delay has passed. */
  "waiting",
  /** The watchtower claimed the share; the API is sending it to the player. */
  "claimed",
  /** The share is back on the player's own address. */
  "returned",
] as const;
export const recoveryStatusSchema = z.enum(RECOVERY_STATUSES);
export type RecoveryStatus = z.infer<typeof recoveryStatusSchema>;

export const hubChannelSchema = z.object({
  channelId: hash32,
  /** The hub's view of the channel: ChannelReady, ShuttingDown, Closed... */
  state: z.string(),
  /**
   * What the player gets back if the channel closes, in shannons: their balance plus the reserve they put up when they
   * opened it (CHANNEL_RESERVE). The hub's side pays the closing fees.
   */
  playerBalance: amount,
  /** Whether Ownd's watchtower watches this channel for this wallet (only a watched channel can be recovered). */
  watched: z.boolean(),
  /** A payment is in flight on it right now. */
  busy: z.boolean(),
  recovery: z
    .object({
      status: recoveryStatusSchema,
      requestedAt: z.number().int(),
      /** When the share is expected back (the measured commitment delay after the close). */
      expectedBy: z.number().int().nullable(),
      returnedAmount: amount.nullable(),
      returnedTxHash: hash32.nullable(),
    })
    .nullable(),
});
export type HubChannelDto = z.infer<typeof hubChannelSchema>;

/** `GET /api/me/channels`: every channel the hub holds (or held, while recovering) with this wallet's node. */
export const myChannelsResponse = z.object({
  channels: z.array(hubChannelSchema),
  /** Whether this deployment closes lost channels on request (CHANNEL_RECOVERY); when off, they are shown only. */
  recoveryEnabled: z.boolean().default(true),
});
export type MyChannelsResponse = z.infer<typeof myChannelsResponse>;

/** The message a wallet signs to have the hub close channels it lost. It names every channel, so consent is exact. */
export function recoverMessage(nonce: string, channelIds: string[]): string {
  return `Ownd channel recovery\nnonce: ${nonce}\nclose: ${channelIds.join(",")}`;
}

/** `POST /api/me/channels/recover`, after `POST /api/auth/nonce`. */
export const recoverChannelsRequest = z.object({
  nonce: z.string().min(16).max(128),
  channelIds: z.array(hash32).min(1).max(20),
  /** Every channel the wallet's own node still knows (any state): none of these may be closed by recovery. */
  knownChannelIds: z.array(hash32).max(100),
  signature: cccSignatureSchema,
});
export type RecoverChannelsRequest = z.infer<typeof recoverChannelsRequest>;

// ---------- games and store ----------

export const PERMISSIONS = ["granted", "not_endorsed"] as const;

export const gamePublicSchema = z.object({
  id,
  slug,
  title: z.string(),
  developerName: z.string(),
  authorCredit: z.string(),
  licenceSpdx: z.string(),
  sourceUrl: z.string().nullable(),
  permission: z.enum(PERMISSIONS),
  coverUrl: z.string().nullable(),
  blurb: z.string(),
  priceShannons: amount,
  medianMinutes: z.number().int(),
  freeMinutes: z.number().int(),
  minutesToOwn: z.number().int(),
  paidMinutes: z.number().int(),
  rateShannons: amount,
  idleTimeoutS: z.number().int(),
  priceVersion: z.number().int(),
  gameUrl: z.string(),
  gameOrigin: z.string(),
  /** The smallest screen the game was designed for; the play page scales it down to fit. Null: fills any screen. */
  viewport: viewportSchema.nullable().default(null),
  /** `review`: hidden from new players until approved (first upload, or reports from paying players). */
  status: z.enum(["draft", "review", "live", "delisted"]),
});
export type GamePublic = z.infer<typeof gamePublicSchema>;

export const gamesResponse = z.object({ games: z.array(gamePublicSchema) });
export const gameResponse = z.object({ game: gamePublicSchema, arm: armSchema });

export const funnelRequest = z.object({ visitorId: z.string().min(8).max(64), slug, arm: armSchema, stage: funnelStageSchema });

// ---------- sessions ----------

export const meterSettingsSchema = z.object({
  minuteMs: z.number().int().positive(),
  freeMinutes: z.number().int().min(0),
  minutesToOwn: z.number().int().positive(),
  paidMinutesToOwn: z.number().int().positive(),
  idleTimeoutMs: z.number().int().positive(),
});
export type MeterSettings = z.infer<typeof meterSettingsSchema>;

export const startSessionRequest = z.object({ slug, deviceId: z.string().min(8).max(64), arm: armSchema, takeover: z.boolean().default(false) });
export const startSessionResponse = z.object({
  sessionId: id,
  meter: meterSettingsSchema,
  progress: progressSchema,
  /** Shown once on the play screen: "Crashed at minute 37 - your next minute is free". */
  crashNotice: z.object({ minute: z.number().int() }).nullable(),
  priceDropNotice: z.boolean(),
  hub: z.object({ pubkey, peerAddress: z.string() }),
  /**
   * EventSource cannot send headers: open `/api/sessions/:id/stream?ticket=<streamTicket>`.
   * The ticket is scoped to this one session and works only while the session is open.
   */
  streamTicket: z.string(),
});
export type StartSessionResponse = z.infer<typeof startSessionResponse>;

export const heartbeatRequest = z.object({
  activeMs: z.number().int().min(0),
  minute: z.number().int().min(0),
  lastInputAt: z.number().int().min(0),
  level: z.number().int().min(0).nullable(),
  paused: z.array(z.string().max(32)).max(16),
});
export const noticeSchema = z.object({ kind: z.enum(["budget50", "budget90", "budget100", "price_drop", "owned"]), message: z.string() });
export const heartbeatResponse = z.object({ ok: z.literal(true), notices: z.array(noticeSchema) });

export const END_REASONS = ["quit", "idle", "crash", "owned", "budget", "error"] as const;
export const endSessionRequest = z.object({
  reason: z.enum(END_REASONS),
  activeMs: z.number().int().min(0),
  /** sendBeacon cannot set headers, so the beacon carries the token in the body. */
  token: z.string().optional(),
});
export const sessionReceiptSchema = z.object({
  sessionId: id,
  slug,
  minutesPlayed: z.number(),
  paidMinutes: z.number().int(),
  paidShannons: amount,
  feeShannons: amount,
  percentOwned: z.number().int(),
  priceShannons: amount,
});
export const endSessionResponse = z.object({ receipt: sessionReceiptSchema });

// ---------- minutes ----------

export const hopHintSchema = z.object({
  pubkey,
  channel_outpoint: z.string().regex(/^0x[0-9a-f]{72}$/),
  fee_rate: z.string().regex(/^0x[0-9a-f]+$/),
  tlc_expiry_delta: z.string().regex(/^0x[0-9a-f]+$/),
});
export type HopHint = z.infer<typeof hopHintSchema>;

export const minuteRequest = z.object({
  sessionId: id,
  minute: z.number().int().min(0),
  evidence: evidenceSchema,
  signature: cccSignatureSchema,
});

export const MINUTE_STATUSES = ["invoiced", "inflight", "paid", "failed", "cancelled"] as const;

export const minuteInvoiceSchema = z.object({
  kind: z.literal("invoice"),
  minute: z.number().int(),
  paidIndex: z.number().int().min(1),
  // A Fiber invoice of either network: "fibt" (testnet) or "fibb" (mainnet). The wallet's node refuses the wrong one.
  invoice: z.string().regex(/^fib[tb]/, "a Fiber invoice"),
  paymentHash: hash32,
  invoiceAmount: amount,
  expectedFee: amount,
  total: amount,
  hopHints: z.array(hopHintSchema),
  maxFeeRate: z.string().regex(/^0x[0-9a-f]+$/),
  expiresAt: z.number(),
  status: z.enum(MINUTE_STATUSES),
});
export type MinuteInvoice = z.infer<typeof minuteInvoiceSchema>;

export const minuteResponse = z.discriminatedUnion("kind", [
  minuteInvoiceSchema,
  z.object({ kind: z.literal("credit"), minute: z.number().int() }),
  z.object({ kind: z.literal("covered"), minute: z.number().int(), paymentHash: hash32.nullable() }),
]);
export type MinuteResponse = z.infer<typeof minuteResponse>;

export const minuteResultRequest = z.object({
  status: z.enum(["Created", "Inflight", "Success", "Failed"]),
  fee: amount.nullable(),
  preimage: hash32.nullable(),
  error: z.string().max(500).nullable(),
});

export const receiptRowSchema = z.object({
  minute: z.number().int(),
  kind: z.enum(["paid", "credit"]),
  paymentHash: hash32.nullable(),
  total: amount,
  invoiceAmount: amount,
  fee: amount,
  status: z.enum(MINUTE_STATUSES),
  arrivedAt: z.number().nullable(),
  createdAt: z.number(),
  route: z.string(),
});
export type ReceiptRow = z.infer<typeof receiptRowSchema>;
export const receiptsResponse = z.object({ rows: z.array(receiptRowSchema), priceShannons: amount });

/** Server-sent events on /api/sessions/:id/stream. */
export const streamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("minute-arrived"), minute: z.number().int(), paymentHash: hash32, at: z.number() }),
  z.object({ type: z.literal("budget"), budget: budgetSchema }),
  z.object({ type: z.literal("notice"), notice: noticeSchema }),
  z.object({ type: z.literal("owned"), slug }),
  z.object({ type: z.literal("takeover"), by: z.string() }),
]);
export type StreamEvent = z.infer<typeof streamEventSchema>;

// ---------- licences ----------

/** Content is `encodeLicence(...)` from licence.ts: compact and self-verifying (spike 2). */
export const prepareLicenceResponse = z.object({
  content: z.string(),
  contentType: z.literal("application/json"),
  depositCkb: z.number().int(),
  /** Ownd licence public key that signed it, published in the README. */
  issuerPubkey: z.string().regex(/^0x0[23][0-9a-f]{64}$/),
});
export const confirmLicenceRequest = z.object({ txHash: hash32, sporeId: hash32 });
export const confirmLicenceResponse = z.object({ status: z.enum(["pending", "confirmed"]), sporeId: hash32, txHash: hash32 });

// ---------- feedback ----------

export const exitRequest = z.object({
  slug,
  arm: armSchema,
  sessionId: id.nullable(),
  stress: z.number().int().min(1).max(5).nullable(),
  fairCentsPerMinute: z.number().min(0).max(100).nullable(),
  comment: z.string().max(1000).nullable(),
});
export const reportRequest = z.object({ slug, sessionId: id.nullable(), reason: z.string().min(3).max(500) });

// ---------- device check (phone tests) ----------

/** Public: what a browser needs to dial the hub in the device check. */
export const hubInfoResponse = z.object({ pubkey: z.string(), peerAddress: z.string() });
/** Public: `GET /api/health`, answered with 200, or 503 when the database is down. `ok` also needs the hub to answer. */
export const healthResponse = z.object({
  ok: z.boolean(),
  db: z.boolean(),
  hub: z.object({ ok: z.boolean(), pubkey: z.string().nullable() }),
  /** Whether this API accepts game uploads. */
  builds: z.boolean(),
  /** Server time, Unix milliseconds. */
  time: z.number(),
});
/** What a deployment is: its network, the rules it applies, its dollar display rate and whether it admits new wallets. */
export const networkResponse = z.object({
  network: z.enum(["testnet", "mainnet"]),
  rules: z.enum(["testnet", "mainnet"]),
  sponsor: z.boolean(),
  deposit: z.boolean(),
  passkeyBeforeDeposit: z.boolean(),
  channelFunding: amount,
  channelNeed: amount,
  suggestedDeposit: amount,
  maxPrice: amount,
  rate: z.object({ kind: z.enum(["demo", "market"]), usdPerCkb: z.number(), asOf: z.string().nullable() }),
  /** New wallets may open a channel now. When false, `notice` says why in a sentence for players. */
  admitting: z.boolean(),
  notice: z.string().nullable(),
  /** Channels of in-page wallets are watched: after a force close the watchtower claims the player's share and the API forwards it to them. */
  watchtower: z.boolean(),
});
export type NetworkResponse = z.infer<typeof networkResponse>;
export const deviceCheckStep = z.object({
  name: z.string().min(1).max(60),
  ok: z.boolean(),
  detail: z.string().max(400),
  ms: z.number().int().min(0).max(600_000),
});
/** The device check's results, sent by the tester's own browser so nobody has to copy them by hand. */
export const deviceCheckRequest = z.object({
  steps: z.array(deviceCheckStep).min(1).max(30),
  screen: z.object({ width: z.number().int().min(0).max(20_000), height: z.number().int().min(0).max(20_000), dpr: z.number().min(0).max(10) }),
  verdict: z.enum(["ready", "no-passkey", "blocked"]),
});
export const deviceCheckResponse = z.object({ code: z.string().regex(/^[A-Z0-9]{6}$/) });

// ---------- developer ----------

export const devAuthRequest = z.object({ nonce: z.string().min(16).max(128), address: z.string().min(10).max(200), signature: cccSignatureSchema });
export const devAuthResponse = z.object({ developerId: id, token: z.string(), name: z.string().nullable() });

export const createGameRequest = z.object({
  title: z.string().min(2).max(80),
  slug,
  blurb: z.string().max(400).default(""),
  authorCredit: z.string().min(2).max(200),
  licenceSpdx: z.string().min(2).max(64),
  sourceUrl: z.string().url().nullable(),
  permission: z.enum(PERMISSIONS),
  permissionStatement: z.string().min(10).max(1000),
  priceCents: z.number().int().min(100).max(500),
  medianMinutes: z.number().int().min(20).max(300),
  freeMinutes: z.number().int().min(0).max(30).default(10),
  idleTimeoutS: z.number().int().min(30).max(300).default(60),
  viewport: viewportSchema.nullable().default(null),
});
export const updatePriceRequest = z.object({ priceCents: z.number().int().min(100).max(500), medianMinutes: z.number().int().min(20).max(300) });

/** Listing settings that never change the price or any player's plan. */
export const updateGameSettingsRequest = z.object({ viewport: viewportSchema.nullable() });

export const PAYOUT_MODES = ["own_node", "pilot_account"] as const;
export const payoutRequest = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("own_node"), nodePubkey: pubkey, rpcUrl: z.string().url(), rpcToken: z.string().max(2048).nullable() }),
  z.object({ mode: z.literal("pilot_account") }),
]);

export const buildReportSchema = z.object({
  files: z.number().int(),
  bytes: z.number().int(),
  entry: z.string(),
  externalHosts: z.array(z.string()),
  warnings: z.array(z.string()),
  sha256: z.string(),
});
export type BuildReport = z.infer<typeof buildReportSchema>;

export const dashboardSchema = z.object({
  game: gamePublicSchema,
  totals: z.object({
    minutes: z.number().int(),
    paidMinutes: z.number().int(),
    players: z.number().int(),
    payingPlayers: z.number().int(),
    pastFreeShare: z.number(),
    owningShare: z.number(),
    revenue: amount,
    owndFee: amount,
    revenuePer1000Minutes: amount,
    adsBaselinePer1000MinutesCents: z.object({ low: z.number(), high: z.number() }),
    owed: amount,
  }),
  dropOff: z.array(z.object({ minute: z.number().int(), players: z.number().int() })),
  levels: z.array(z.object({ level: z.number().int(), players: z.number().int() })),
  funnel: z.array(z.object({ arm: armSchema, stage: funnelStageSchema, visitors: z.number().int() })),
  recentPayments: z.array(z.object({ paymentHash: hash32, minute: z.number().int(), invoiceAmount: amount, fee: amount, arrivedAt: z.number().nullable() })),
  payout: z.object({ mode: z.enum(PAYOUT_MODES), nodePubkey: pubkey.nullable(), channelId: z.string().nullable() }),
});
export type Dashboard = z.infer<typeof dashboardSchema>;

// ---------- response shapes added by apps/api ----------

export const okResponse = z.object({ ok: z.literal(true) });
export const putBudgetResponse = z.object({ budget: budgetSchema });
/** `POST /api/minutes/:hash/result`: the invoice's status after the report. */
export const minuteResultResponse = z.object({ paymentHash: hash32, minute: z.number().int(), status: z.enum(MINUTE_STATUSES) });
/** `review`: this report sent the game to review. */
export const reportResponse = z.object({ ok: z.literal(true), creditGranted: z.boolean(), review: z.boolean() });
/** `POST /api/dev/games`, `PUT /api/dev/games/:id/price`. */
export const devGameResponse = z.object({ game: gamePublicSchema });
export const buildUploadResponse = z.object({ buildId: id, report: buildReportSchema, game: gamePublicSchema });
export const payoutResponse = z.object({ payout: z.object({ mode: z.enum(PAYOUT_MODES), nodePubkey: pubkey.nullable(), channelId: z.string().nullable() }) });
