/**
 * Database schema. Shannon amounts are int8 mapped to JS bigint; times are timestamptz.
 * Status columns are plain text with the allowed values listed beside them.
 */
import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, jsonb, pgTable, primaryKey, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const shannons = (name: string) => bigint(name, { mode: "bigint" });
const ms = (name: string) => bigint(name, { mode: "number" });

export const players = pgTable(
  "players",
  {
    id: text("id").primaryKey(),
    ckbAddress: text("ckb_address").notNull(),
    ckbLockHash: text("ckb_lock_hash").notNull().unique(),
    nodePubkey: text("node_pubkey").notNull(),
    passkeyCredentialId: text("passkey_credential_id"),
    prfSalt: text("prf_salt"),
    encryptedBackup: text("encrypted_backup"),
    dailyBudget: shannons("daily_budget").notNull(),
    adultConfirmedAt: ts("adult_confirmed_at").notNull(),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [index("players_passkey_credential").on(t.passkeyCredentialId).where(sql`passkey_credential_id is not null`)],
);

export const authNonces = pgTable("auth_nonces", {
  nonce: text("nonce").primaryKey(),
  purpose: text("purpose").notNull(), // player | developer
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  createdAt: ts("created_at").notNull(),
});

export const playerTokens = pgTable(
  "player_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    playerId: text("player_id")
      .notNull()
      .references(() => players.id),
    createdAt: ts("created_at").notNull(),
    expiresAt: ts("expires_at").notNull(),
  },
  (t) => [index("player_tokens_player").on(t.playerId)],
);

export const developers = pgTable("developers", {
  id: text("id").primaryKey(),
  ckbLockHash: text("ckb_lock_hash").notNull().unique(),
  ckbAddress: text("ckb_address").notNull(),
  name: text("name"),
  payoutMode: text("payout_mode").notNull().default("pilot_account"), // own_node | pilot_account
  nodePubkey: text("node_pubkey"),
  nodeRpcUrl: text("node_rpc_url"),
  /** Invoice-only Biscuit token for the developer's own node; never returned or logged. */
  nodeToken: text("node_token"),
  hubChannelId: text("hub_channel_id"),
  nodeOnline: boolean("node_online").notNull().default(true),
  nodeCheckedAt: ts("node_checked_at"),
  liquidityLow: boolean("liquidity_low").notNull().default(false),
  createdAt: ts("created_at").notNull(),
});

export const developerTokens = pgTable(
  "developer_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    developerId: text("developer_id")
      .notNull()
      .references(() => developers.id),
    createdAt: ts("created_at").notNull(),
    expiresAt: ts("expires_at").notNull(),
  },
  (t) => [index("developer_tokens_developer").on(t.developerId)],
);

export const games = pgTable(
  "games",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull().unique(),
    developerId: text("developer_id")
      .notNull()
      .references(() => developers.id),
    title: text("title").notNull(),
    blurb: text("blurb").notNull().default(""),
    authorCredit: text("author_credit").notNull(),
    licenceSpdx: text("licence_spdx").notNull(),
    sourceUrl: text("source_url"),
    permission: text("permission").notNull(), // granted | not_endorsed
    permissionStatement: text("permission_statement").notNull(),
    coverUrl: text("cover_url"),
    priceShannons: shannons("price_shannons").notNull(),
    medianMinutes: integer("median_minutes").notNull(),
    freeMinutes: integer("free_minutes").notNull(),
    minutesToOwn: integer("minutes_to_own").notNull(),
    paidMinutes: integer("paid_minutes").notNull(),
    rateShannons: shannons("rate_shannons").notNull(),
    idleTimeoutS: integer("idle_timeout_s").notNull(),
    /** Design viewport in CSS px (both set or both null): the play page scales the frame down to fit. */
    viewportWidth: integer("viewport_width"),
    viewportHeight: integer("viewport_height"),
    priceVersion: integer("price_version").notNull().default(1),
    /** draft | review (hidden from new players until approved) | live | delisted */
    status: text("status").notNull().default("draft"),
    activeBuildId: text("active_build_id"),
    entryPath: text("entry_path").notNull().default("index.html"),
    delistedAt: ts("delisted_at"),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [
    index("games_developer").on(t.developerId),
    index("games_status").on(t.status),
    check("games_viewport_pair", sql`(${t.viewportWidth} is null) = (${t.viewportHeight} is null)`),
  ],
);

export const builds = pgTable(
  "builds",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id),
    path: text("path").notNull(),
    sha256: text("sha256").notNull(),
    bytes: ms("bytes").notNull(),
    files: integer("files").notNull(),
    entry: text("entry").notNull(),
    externalHosts: jsonb("external_hosts").$type<string[]>().notNull(),
    warnings: jsonb("warnings").$type<string[]>().notNull(),
    shimVersion: text("shim_version"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [index("builds_game").on(t.gameId)],
);

/**
 * One row per (player, game). The plan is snapshotted when the player starts, so later price
 * increases never apply to them; a price decrease only lowers `cap_shannons`.
 */
export const progress = pgTable(
  "progress",
  {
    playerId: text("player_id")
      .notNull()
      .references(() => players.id),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id),
    visitorId: text("visitor_id"),
    arm: text("arm"),
    activeMs: ms("active_ms").notNull().default(0),
    maxLevel: integer("max_level"),
    planPriceShannons: shannons("plan_price_shannons").notNull(),
    planMedianMinutes: integer("plan_median_minutes").notNull(),
    planFreeMinutes: integer("plan_free_minutes").notNull(),
    planPaidMinutes: integer("plan_paid_minutes").notNull(),
    capShannons: shannons("cap_shannons").notNull(),
    priceVersion: integer("price_version").notNull(),
    lockedAt: ts("locked_at"),
    paidMinutes: integer("paid_minutes").notNull().default(0),
    /** Sum of minute charges credited toward the cap; reaches the cap exactly at ownership. */
    paidShannons: shannons("paid_shannons").notNull().default(sql`0`),
    /** Sum of what the player actually paid (invoice + fee), a few shannons under the charges. */
    spentShannons: shannons("spent_shannons").notNull().default(sql`0`),
    feeShannons: shannons("fee_shannons").notNull().default(sql`0`),
    /** Credit minutes consumed; available credits live in credit_grants (unused and unexpired). */
    creditsUsed: integer("credits_used").notNull().default(0),
    ownedAt: ts("owned_at"),
    ownedVia: text("owned_via"), // paid | price_drop
    crashNoticeMinute: integer("crash_notice_minute"),
    priceDropNotice: boolean("price_drop_notice").notNull().default(false),
    sessionsCount: integer("sessions_count").notNull().default(0),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.playerId, t.gameId] }), index("progress_game").on(t.gameId)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    playerId: text("player_id")
      .notNull()
      .references(() => players.id),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id),
    deviceId: text("device_id").notNull(),
    arm: text("arm").notNull(),
    /** Owners play with no meter, so their sessions hold no device lease. */
    metered: boolean("metered").notNull(),
    streamTicketHash: text("stream_ticket_hash").notNull(),
    startedAt: ts("started_at").notNull(),
    endedAt: ts("ended_at"),
    endReason: text("end_reason"), // quit | idle | crash | owned | budget | error | takeover | replaced
    startActiveMs: ms("start_active_ms").notNull(),
    activeMs: ms("active_ms").notNull(),
    lastHeartbeatAt: ts("last_heartbeat_at").notNull(),
    lastMinute: integer("last_minute").notNull().default(0),
    lastInputAt: ts("last_input_at"),
    lastPaused: jsonb("last_paused").$type<string[]>().notNull().default([]),
    level: integer("level"),
  },
  (t) => [
    index("sessions_open_player").on(t.playerId).where(sql`ended_at is null`),
    index("sessions_open_heartbeat").on(t.lastHeartbeatAt).where(sql`ended_at is null`),
    index("sessions_game").on(t.gameId),
  ],
);

/** One row per covered minute beyond the free ones (paid or credit); mirrors its current invoice. */
export const minutes = pgTable(
  "minutes",
  {
    id: serial("id").primaryKey(),
    playerId: text("player_id")
      .notNull()
      .references(() => players.id),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id),
    minuteIndex: integer("minute_index").notNull(),
    sessionId: text("session_id").notNull(),
    kind: text("kind").notNull(), // paid | credit
    paymentHash: text("payment_hash").unique(),
    charge: shannons("charge").notNull().default(sql`0`),
    amount: shannons("amount").notNull().default(sql`0`),
    fee: shannons("fee").notNull().default(sql`0`),
    status: text("status").notNull(), // invoiced | inflight | paid | failed | cancelled
    level: integer("level"),
    paidAt: ts("paid_at"),
    arrivedAt: ts("arrived_at"),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [uniqueIndex("minutes_player_game_minute").on(t.playerId, t.gameId, t.minuteIndex), index("minutes_game_status").on(t.gameId, t.status)],
);

/** Invoice statuses that can still be paid (or might be): at most one per minute. */
export const LIVE_INVOICE_STATUSES = ["creating", "invoiced", "inflight", "failed"] as const;

/** Every invoice ever created, on a developer node (route dev) or on the hub (route hub, fallback). */
export const invoices = pgTable(
  "invoices",
  {
    paymentHash: text("payment_hash").primaryKey(),
    playerId: text("player_id")
      .notNull()
      .references(() => players.id),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id),
    developerId: text("developer_id")
      .notNull()
      .references(() => developers.id),
    minuteIndex: integer("minute_index").notNull(),
    sessionId: text("session_id").notNull(),
    route: text("route").notNull(), // dev | hub
    /** The node that issued it (null for the hub), so later polls go to the same node. */
    nodeRpcUrl: text("node_rpc_url"),
    invoiceAddress: text("invoice_address"),
    paidIndex: integer("paid_index").notNull(),
    /** Credited toward the cap. */
    charge: shannons("charge").notNull(),
    /** Face amount of the invoice on its node. */
    invoiceAmount: shannons("invoice_amount").notNull(),
    /** Routing fee the payer adds (the hub's forwarding fee; 0 when the hub is the payee). */
    fee: shannons("fee").notNull(),
    /** What the player pays: invoiceAmount + fee. */
    total: shannons("total").notNull(),
    /** The developer's revenue from this minute (on a hub invoice it is owed via payouts). */
    developerShare: shannons("developer_share").notNull(),
    /** Ownd's revenue from this minute. */
    owndFee: shannons("ownd_fee").notNull(),
    hubFeePpm: integer("hub_fee_ppm").notNull(),
    hopHints: jsonb("hop_hints").$type<Array<{ pubkey: string; channel_outpoint: string; fee_rate: string; tlc_expiry_delta: string }>>().notNull(),
    maxFeeRate: text("max_fee_rate").notNull(),
    evidence: jsonb("evidence").notNull(),
    evidenceHash: text("evidence_hash").notNull(),
    /**
     * creating | invoiced | inflight | failed (live: at most one per minute) |
     * unknown (past expiry on a node that cannot be read; polled until it answers) |
     * paid | cancelled | expired | abandoned (its address never left this server)
     */
    status: text("status").notNull(),
    failure: text("failure"),
    paidSource: text("paid_source"), // page | node
    /** Consecutive failed reads of this invoice; drives the confirmer's backoff. */
    pollFailures: integer("poll_failures").notNull().default(0),
    nextPollAt: ts("next_poll_at"),
    expiresAt: ts("expires_at").notNull(),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
    paidAt: ts("paid_at"),
    arrivedAt: ts("arrived_at"),
  },
  (t) => [
    uniqueIndex("invoices_one_live_per_minute")
      .on(t.playerId, t.gameId, t.minuteIndex)
      .where(sql`status in ('creating', 'invoiced', 'inflight', 'failed')`),
    index("invoices_to_poll")
      .on(t.nextPollAt, t.createdAt)
      .where(sql`status in ('creating', 'invoiced', 'inflight', 'failed', 'abandoned', 'unknown') or (status = 'paid' and arrived_at is null)`),
    index("invoices_game_status").on(t.gameId, t.status),
    index("invoices_player_created").on(t.playerId, t.createdAt),
  ],
);

/** Fallback queue: the hub received the full charge and owes the developer share. */
export const payouts = pgTable(
  "payouts",
  {
    id: serial("id").primaryKey(),
    developerId: text("developer_id")
      .notNull()
      .references(() => developers.id),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id),
    paymentHash: text("payment_hash").notNull().unique(),
    amount: shannons("amount").notNull(),
    // pending (minute unpaid) | queued | sending | sent | paid | unknown | void
    status: text("status").notNull(),
    keysendHash: text("keysend_hash"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [index("payouts_status").on(t.status), index("payouts_game").on(t.gameId)],
);

export const licences = pgTable(
  "licences",
  {
    id: text("id").primaryKey(),
    playerId: text("player_id")
      .notNull()
      .references(() => players.id),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id),
    /** Exact Spore content bytes (UTF-8) as prepared; the confirmer compares byte for byte. */
    content: text("content").notNull(),
    signature: text("signature").notNull(),
    priceVersion: integer("price_version").notNull(),
    lastPaymentHash: text("last_payment_hash"),
    totalPaid: shannons("total_paid").notNull(),
    status: text("status").notNull(), // prepared | pending | confirmed | invalid | failed
    txHash: text("tx_hash"),
    sporeId: text("spore_id"),
    confirmRequestedAt: ts("confirm_requested_at"),
    failure: text("failure"),
    createdAt: ts("created_at").notNull(),
    confirmedAt: ts("confirmed_at"),
  },
  (t) => [uniqueIndex("licences_player_game").on(t.playerId, t.gameId), index("licences_status").on(t.status)],
);

export const funnelEvents = pgTable(
  "funnel_events",
  {
    id: serial("id").primaryKey(),
    visitorId: text("visitor_id").notNull(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id),
    arm: text("arm").notNull(),
    stage: text("stage").notNull(),
    at: ts("at").notNull(),
  },
  (t) => [uniqueIndex("funnel_once").on(t.visitorId, t.gameId, t.stage), index("funnel_game").on(t.gameId)],
);

export const exitAnswers = pgTable("exit_answers", {
  id: serial("id").primaryKey(),
  gameId: text("game_id")
    .notNull()
    .references(() => games.id),
  arm: text("arm").notNull(),
  sessionId: text("session_id"),
  stress: integer("stress"),
  fairCentsPerMinute: text("fair_cents_per_minute"),
  comment: text("comment"),
  createdAt: ts("created_at").notNull(),
});

export const sponsorGrants = pgTable(
  "sponsor_grants",
  {
    id: serial("id").primaryKey(),
    playerId: text("player_id")
      .notNull()
      .unique()
      .references(() => players.id),
    /** sha256 of day and IP: links grants within one UTC day only. */
    ipHash: text("ip_hash").notNull(),
    day: text("day").notNull(),
    amount: shannons("amount").notNull(),
    /**
     * sending | sent | unknown (broadcast outcome unclear) | confirmed | failed.
     * A row with a tx hash is never deleted: the sponsor confirmer settles it from the chain.
     */
    status: text("status").notNull(),
    txHash: text("tx_hash"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [index("sponsor_day_ip").on(t.day, t.ipHash)],
);

export const budgets = pgTable(
  "budgets",
  {
    playerId: text("player_id")
      .notNull()
      .references(() => players.id),
    day: text("day").notNull(),
    spent: shannons("spent").notNull().default(sql`0`),
    alerted50: boolean("alerted_50").notNull().default(false),
    alerted90: boolean("alerted_90").notNull().default(false),
    alerted100: boolean("alerted_100").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.playerId, t.day] })],
);

export const reports = pgTable(
  "reports",
  {
    id: serial("id").primaryKey(),
    playerId: text("player_id")
      .notNull()
      .references(() => players.id),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id),
    sessionId: text("session_id"),
    reason: text("reason").notNull(),
    creditGranted: boolean("credit_granted").notNull(),
    /** The reporter had paid for at least one minute of this game, so the report counts toward review. */
    counts: boolean("counts").notNull().default(false),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [index("reports_game_created").on(t.gameId, t.createdAt)],
);

/**
 * Free-minute credits: granted for a crash, a report, or in kind for a minute paid twice.
 * Unused, unexpired rows are the player's available credits; crash and report credits expire at the
 * end of the UTC day they were granted (no minutes bank), refunds never expire.
 */
export const creditGrants = pgTable(
  "credit_grants",
  {
    id: serial("id").primaryKey(),
    playerId: text("player_id")
      .notNull()
      .references(() => players.id),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id),
    kind: text("kind").notNull(), // crash | report | refund
    day: text("day").notNull(),
    /** The minute the credit is for: the crashed or double-paid minute. */
    minute: integer("minute"),
    sessionId: text("session_id"),
    expiresAt: ts("expires_at"),
    usedAt: ts("used_at"),
    usedMinute: integer("used_minute"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [
    index("credit_grants_daily").on(t.playerId, t.gameId, t.kind, t.day),
    index("credit_grants_unused").on(t.playerId, t.gameId).where(sql`used_at is null`),
  ],
);

/** Player notices, pushed over SSE and also drained by the next heartbeat. */
export const notices = pgTable(
  "notices",
  {
    id: serial("id").primaryKey(),
    playerId: text("player_id")
      .notNull()
      .references(() => players.id),
    kind: text("kind").notNull(), // budget50 | budget90 | budget100 | price_drop | owned
    message: text("message").notNull(),
    createdAt: ts("created_at").notNull(),
    deliveredAt: ts("delivered_at"),
  },
  (t) => [index("notices_undelivered").on(t.playerId).where(sql`delivered_at is null`)],
);

/**
 * Channels of in-page wallets the watchtower watches, and whose they are: the first player to register a channel
 * owns its watch, and only that player may update or remove it.
 */
export const watchBindings = pgTable("watch_bindings", {
  channelId: text("channel_id").primaryKey(),
  playerId: text("player_id")
    .notNull()
    .references(() => players.id),
  createdAt: ts("created_at").notNull(),
  removedAt: ts("removed_at"),
});

/**
 * Channels a player's restored wallet lost (a cleared browser keeps the keys, not the channel's state) and asked the hub
 * to force-close so the watchtower can return the player's share. One row per channel; a row is written before the
 * close is asked, so a channel is never closed twice. Progress after the close is read from the hub and from
 * settlement_forwards (the watchtower's claim and its forward to the player).
 */
export const channelRecoveries = pgTable("channel_recoveries", {
  channelId: text("channel_id").primaryKey(),
  playerId: text("player_id")
    .notNull()
    .references(() => players.id),
  /** The player's side of the channel when the close was asked. */
  amount: shannons("amount").notNull(),
  requestedAt: ts("requested_at").notNull(),
  /** When the hub was first seen with the channel closed on chain. */
  closedAt: ts("closed_at"),
});

/**
 * Shares the watchtower settled for a player from a force-closed channel, and their forwarding to the player's own
 * address. One row per settlement transaction; the forwarding hash is recorded before broadcast, and a row with a hash
 * is never sent again (an unknown outcome is settled from the chain).
 */
export const settlementForwards = pgTable("settlement_forwards", {
  settlementTxHash: text("settlement_tx_hash").primaryKey(),
  channelId: text("channel_id").notNull(),
  playerId: text("player_id")
    .notNull()
    .references(() => players.id),
  amount: shannons("amount").notNull(),
  toAddress: text("to_address").notNull(),
  forwardTxHash: text("forward_tx_hash"),
  status: text("status").notNull(), // sending | sent | unknown | confirmed | failed
  createdAt: ts("created_at").notNull(),
  updatedAt: ts("updated_at").notNull(),
});
