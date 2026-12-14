/**
 * In-memory stand-in for apps/api, close enough to the real backend for UI work and tests:
 * idempotent minute invoices keyed by (player, game, minute), the daily budget with 50/90/100%
 * notices, crash credits, price locking, ownership at the cap, licences, SSE-style events and a
 * synthesized developer dashboard. Requests are validated with the same zod schemas as the server.
 * Development builds with NEXT_PUBLIC_OWND_MOCK=1 only.
 */
import {
  authMessage,
  bare,
  createGameRequest,
  DEFAULT_DAILY_BUDGET_CENTS,
  encodeLicence,
  endSessionRequest,
  deviceCheckRequest,
  exitRequest,
  funnelRequest,
  heartbeatRequest,
  licenceDepositCkb,
  maxFeeRatePerThousand,
  minuteCharge,
  minuteRequest,
  minuteResultRequest,
  ownership,
  payoutRequest,
  PLAY_TOKEN_GRACE_MS,
  PLAY_TOKEN_TTL_MS,
  planPrice,
  putBudgetRequest,
  registerPlayerRequest,
  reportRequest,
  sha256Hex,
  splitCharge,
  startSessionRequest,
  toDecimal,
  toHex,
  updateGameSettingsRequest,
  updatePriceRequest,
  validatePlan,
  averageRate,
  centsToShannons,
  confirmLicenceRequest,
  devAuthRequest,
  FUNNEL_STAGES,
  type Arm,
  type Budget,
  type BuildReport,
  type Dashboard,
  type FunnelStage,
  type GamePublic,
  type MeResponse,
  type MinuteResponse,
  type PlayTokenClaimsDto,
  type PlayTokenResponse,
  type ProgressDto,
  type ReceiptRow,
  type StreamEvent,
} from "@ownd/core";
import type { z } from "zod";
import { checkBuild } from "../dev/zip";
import { DEMO_DEVELOPER, MOCK_HUB, mockGamesBase, mockGameOrigin, mockInvoice, randomHash, SEED_GAMES, seeded, seedToPublic } from "../mock/data";
import { KEYS, MemoryKeyValue, randomId, readJson, writeJson, type KeyValue } from "../storage";
import { DISPLAY_RATE, NETWORK, NETWORK_RULES } from "../env";
import { OwndApiError } from "./errors";
import type * as T from "./types";

export interface MockConfig {
  /** Length of a metered minute; e2e tests accelerate it. */
  minuteMs?: number;
  idleTimeoutMs?: number;
  /** Simulated network latency per call. */
  latencyMs?: number;
  /** Delay between a paid minute and the "arrived at developer node" tick. */
  arrivalDelayMs?: number;
  forceArm?: Arm;
  /** Seeds a player's progress on their first session for a game. */
  progress?: Record<string, { activeMinutes?: number; paidMinutes?: number; credits?: number }>;
  dailyBudgetCents?: number;
  /** FakeWallet knobs (mock mode): phase durations and passkey support. */
  walletTimings?: Partial<Record<"starting" | "funding" | "connecting" | "opening", number>>;
  passkeySupported?: boolean;
  /** FakeWallet: passkey-wrapped keys start locked in a new page (default true, like the real wallet). */
  passkeyLocks?: boolean;
  /** GET /api/network: whether new wallets are admitted (mainnet rules), and the notice when not. */
  admitting?: boolean;
  admissionNotice?: string;
  /** GET /api/me/channels: channels the mock hub holds that this browser does not know (a cleared browser). */
  lostChannels?: Array<{ channelId: string; playerBalance: string; watched?: boolean }>;
}

interface PlayerRow {
  id: string;
  ckbAddress: string;
  nodePubkey: string;
  ckbLockHash: string;
  budget: Budget;
  passkey: { credentialId: string; prfSalt: string; encryptedBackup: string | null } | null;
  sponsor: { status: "none" | "sent" | "confirmed"; txHash: string | null; amount: string | null };
  creditsGranted: Record<string, number>; // `${slug}:${day}` -> count
}

interface ProgressRow {
  playerId: string;
  slug: string;
  activeMs: number;
  paidMinutes: number;
  paidShannons: string;
  creditsAvailable: number;
  creditsUsed: number;
  lockedPriceShannons: string | null;
  lockedPriceVersion: number | null;
  ownedAt: number | null;
  sporeId: string | null;
  licenceTxHash: string | null;
}

interface SessionRow {
  id: string;
  playerId: string;
  slug: string;
  deviceId: string;
  arm: Arm;
  startedAt: number;
  endedAt: number | null;
  endReason: string | null;
  startActiveMs: number;
  activeMs: number;
  lastHeartbeatAt: number;
  paidMinutes: number;
  paidShannons: string;
  feeShannons: string;
  streamTicket: string;
}

interface MinuteRow {
  playerId: string;
  slug: string;
  minute: number;
  sessionId: string;
  kind: "paid" | "credit";
  paidIndex: number;
  invoice: string | null;
  paymentHash: string | null;
  invoiceAmount: string;
  fee: string;
  total: string;
  status: "invoiced" | "inflight" | "paid" | "failed" | "cancelled";
  createdAt: number;
  arrivedAt: number | null;
  expiresAt: number;
}

interface GameRow extends GamePublic {
  developerId: string;
  permissionStatement: string;
  build: BuildReport | null;
}

interface DeveloperRow {
  id: string;
  address: string;
  name: string | null;
  payout: { mode: "own_node" | "pilot_account"; nodePubkey: string | null; channelId: string | null };
}

interface MockDb {
  v: 5;
  games: GameRow[];
  developers: Record<string, DeveloperRow>;
  players: Record<string, PlayerRow>;
  tokens: Record<string, { kind: "player" | "dev"; id: string }>;
  nonces: Record<string, number>;
  progress: Record<string, ProgressRow>;
  sessions: Record<string, SessionRow>;
  minutes: MinuteRow[];
  funnel: { visitorId: string; slug: string; arm: Arm; stage: FunnelStage; at: number }[];
  exits: z.infer<typeof exitRequest>[];
  reports: z.infer<typeof reportRequest>[];
  pendingNotices: Record<string, T.NoticeDto[]>;
}

const LEASE_MS = 45_000;

function today(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function fail(code: ConstructorParameters<typeof OwndApiError>[0], message: string, status = 400): never {
  throw new OwndApiError(code, message, status);
}

/** A price plan the API would accept on this network (apps/api games.ts checkedPlan), or the API's refusal. */
function checkedPlan(priceCents: number, medianMinutes: number, freeMinutes: number) {
  const plan = planPrice({ priceShannons: centsToShannons(priceCents), medianMinutes, freeMinutes });
  const errors = validatePlan(plan, NETWORK_RULES.maxPrice);
  if (errors.length) fail("invalid_request", errors.join(" "));
  return plan;
}

function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const r = schema.safeParse(value);
  if (!r.success) fail("invalid_request", r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return r.data;
}

/** Unpadded base64url of UTF-8 text. */
function base64url(text: string): string {
  let bin = "";
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Mock play tokens carry real claims and an all-zero signature that no key verifies, so no game server accepts them. */
const MOCK_TOKEN_KID = "0000000000000000";
const MOCK_SIGNATURE = base64url("\0".repeat(64));

function clone<V>(v: V): V {
  return JSON.parse(JSON.stringify(v)) as V;
}

export class MockApi implements T.OwndApi {
  readonly kind = "mock" as const;
  private db: MockDb;
  private readonly listeners = new Map<string, Set<T.StreamHandlers>>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    private readonly kv: KeyValue = new MemoryKeyValue(),
    private readonly cfg: MockConfig = {},
    private readonly opts: { persist?: boolean; gamesBase?: string; now?: () => number } = {},
  ) {
    const stored = opts.persist ? readJson<MockDb | null>(kv, KEYS.mockDb, null) : null;
    this.db = stored && stored.v === 5 ? stored : this.seed();
  }

  // ---------- plumbing ----------

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  private seed(): MockDb {
    const base = this.opts.gamesBase ?? mockGamesBase();
    const developers: Record<string, DeveloperRow> = {};
    for (const s of SEED_GAMES)
      developers[s.developerId] = {
        id: s.developerId,
        address: s.developerId === DEMO_DEVELOPER.id ? DEMO_DEVELOPER.address : `ckt1qmock${s.developerId}`,
        name: s.developerId === DEMO_DEVELOPER.id ? DEMO_DEVELOPER.name : s.developerName,
        payout: { mode: "pilot_account", nodePubkey: null, channelId: `0x${"c4".repeat(32)}` },
      };
    return {
      v: 5,
      games: SEED_GAMES.map((s) => ({
        ...seedToPublic(s, base),
        developerId: s.developerId,
        permissionStatement:
          s.permission === "granted" ? "I made this game and I list it on Ownd." : "Listed under its MIT licence with credit. The author has not endorsed this listing.",
        build: { files: 42, bytes: 3_412_118, entry: "index.html", externalHosts: [], warnings: [], sha256: "9f2c".repeat(16) },
      })),
      developers,
      players: {},
      tokens: {},
      nonces: {},
      progress: {},
      sessions: {},
      minutes: [],
      funnel: [],
      exits: [],
      reports: [],
      pendingNotices: {},
    };
  }

  private save(): void {
    if (this.opts.persist) writeJson(this.kv, KEYS.mockDb, this.db);
  }

  private async latency(): Promise<void> {
    const ms = this.cfg.latencyMs ?? 0;
    if (ms > 0) await new Promise((r) => setTimeout(r, ms));
  }

  private later(ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
  }

  /** Stops pending timers (tests). */
  dispose(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.listeners.clear();
  }

  private auth(kind: "player" | "dev"): string {
    const token = this.kv.get(kind === "player" ? KEYS.playerToken : KEYS.devToken);
    const row = token ? this.db.tokens[token] : undefined;
    if (!row || row.kind !== kind) fail("unauthorized", "Sign in first.", 401);
    return row.id;
  }

  private player(id: string): PlayerRow {
    const p = this.db.players[id];
    if (!p) fail("unauthorized", "Unknown player.", 401);
    this.rollBudget(p);
    return p;
  }

  private rollBudget(p: PlayerRow): void {
    const day = today(this.now());
    if (p.budget.day !== day) p.budget = { ...p.budget, day, spentToday: "0", alerted50: false, alerted90: false };
  }

  private game(slug: string): GameRow {
    const g = this.db.games.find((x) => x.slug === slug);
    if (!g || g.status === "delisted") fail("not_found", "No such game.", 404);
    return g;
  }

  private plan(g: GameRow, locked: string | null) {
    return planPrice({ priceShannons: BigInt(locked ?? g.priceShannons), medianMinutes: g.medianMinutes, freeMinutes: g.freeMinutes });
  }

  private minuteMs(): number {
    return this.cfg.minuteMs ?? 60_000;
  }

  private progressRow(playerId: string, slug: string): ProgressRow {
    const key = `${playerId}:${slug}`;
    let row = this.db.progress[key];
    if (!row) {
      const seed = this.cfg.progress?.[slug];
      const g = this.game(slug);
      const paid = Math.min(seed?.paidMinutes ?? 0, g.paidMinutes);
      const plan = this.plan(g, null);
      row = {
        playerId,
        slug,
        activeMs: Math.round((seed?.activeMinutes ?? (paid > 0 ? g.freeMinutes + paid : 0)) * this.minuteMs()),
        paidMinutes: paid,
        paidShannons: toDecimal(paid > 0 ? (plan.priceShannons * BigInt(paid)) / BigInt(plan.paidMinutes) : 0n),
        creditsAvailable: seed?.credits ?? 0,
        creditsUsed: 0,
        lockedPriceShannons: paid > 0 ? g.priceShannons : null,
        lockedPriceVersion: paid > 0 ? g.priceVersion : null,
        ownedAt: paid >= g.paidMinutes ? this.now() : null,
        sporeId: null,
        licenceTxHash: null,
      };
      this.db.progress[key] = row;
    }
    return row;
  }

  private progressDto(row: ProgressRow): ProgressDto {
    const g = this.game(row.slug);
    return {
      slug: row.slug,
      title: g.title,
      activeMs: Math.round(row.activeMs),
      freeMinutesUsed: Math.min(g.freeMinutes, row.activeMs / this.minuteMs()),
      paidMinutes: row.paidMinutes,
      paidShannons: row.paidShannons,
      creditsAvailable: row.creditsAvailable,
      creditsUsed: row.creditsUsed,
      lockedPriceShannons: row.lockedPriceShannons,
      ownedAt: row.ownedAt,
      sporeId: row.sporeId,
      licenceTxHash: row.licenceTxHash,
      licenceStatus: row.sporeId ? "confirmed" : "none",
    };
  }

  private publicGame(g: GameRow): GamePublic {
    const { developerId: _d, permissionStatement: _p, build: _b, ...pub } = g;
    return clone(pub);
  }

  private emit(sessionId: string, ev: StreamEvent): void {
    for (const h of this.listeners.get(sessionId) ?? []) h.onEvent(clone(ev));
  }

  private notify(playerId: string, sessionId: string, notice: T.NoticeDto): void {
    if (this.listeners.get(sessionId)?.size) this.emit(sessionId, { type: "notice", notice });
    else (this.db.pendingNotices[playerId] ??= []).push(notice);
  }

  private armFor(visitorId: string): Arm {
    return this.cfg.forceArm ?? (parseInt(sha256Hex(visitorId).slice(0, 2), 16) % 2 === 0 ? "A" : "B");
  }

  /** Stages after "pressed Play" are recorded by the server, once per visitor, game and stage. */
  private serverFunnel(slug: string, arm: Arm, stage: FunnelStage): void {
    const visitorId = this.kv.get(KEYS.visitor) ?? "v_unknown_visitor";
    if (this.db.funnel.some((f) => f.visitorId === visitorId && f.slug === slug && f.stage === stage)) return;
    this.db.funnel.push({ visitorId, slug, arm, stage, at: this.now() });
  }

  // ---------- auth and players ----------

  async nonce(_purpose: "player" | "developer") {
    await this.latency();
    const nonce = randomId(16);
    const expiresAt = this.now() + 5 * 60_000;
    this.db.nonces[nonce] = expiresAt;
    this.save();
    return { nonce, expiresAt };
  }

  private takeNonce(nonce: string): void {
    const exp = this.db.nonces[nonce];
    if (!exp || exp < this.now()) fail("unauthorized", "The sign-in request expired. Try again.", 401);
    delete this.db.nonces[nonce];
  }

  async registerPlayer(req: T.RegisterPlayerRequest) {
    await this.latency();
    const r = parse(registerPlayerRequest, req);
    this.takeNonce(r.nonce);
    if (r.signature.identity.length < 4) fail("unauthorized", "Bad signature.", 401);
    void authMessage(r.nonce, "player"); // the real server verifies the signature over this message
    let player = Object.values(this.db.players).find((p) => p.nodePubkey === r.nodePubkey);
    if (!player) {
      const id = `p_${randomId(8)}`;
      const limit = centsToShannons(this.cfg.dailyBudgetCents ?? DEFAULT_DAILY_BUDGET_CENTS);
      player = {
        id,
        ckbAddress: r.ckbAddress,
        nodePubkey: r.nodePubkey,
        ckbLockHash: "0x" + sha256Hex(r.ckbAddress),
        budget: { dailyLimit: toDecimal(limit), spentToday: "0", alerted50: false, alerted90: false, day: today(this.now()) },
        passkey: null,
        sponsor: { status: "none", txHash: null, amount: null },
        creditsGranted: {},
      };
      this.db.players[id] = player;
    }
    const token = `pt_${randomId(16)}`;
    this.db.tokens[token] = { kind: "player", id: player.id };
    this.save();
    return { playerId: player.id, token, ckbLockHash: player.ckbLockHash };
  }

  async sponsor() {
    await this.latency();
    const p = this.player(this.auth("player"));
    if (!NETWORK_RULES.sponsor) fail("sponsor_unavailable", "Ownd does not send CKB on this network: add your own CKB to your wallet's address.", 503);
    const already = p.sponsor.status !== "none";
    if (!already) p.sponsor = { status: "sent", txHash: randomHash(), amount: toDecimal(100_000_000_000n) };
    this.save();
    return { status: already ? ("already" as const) : ("sent" as const), txHash: p.sponsor.txHash ?? randomHash(), amount: p.sponsor.amount ?? "0" };
  }

  async me(): Promise<MeResponse> {
    await this.latency();
    const p = this.player(this.auth("player"));
    const progress = Object.values(this.db.progress)
      .filter((r) => r.playerId === p.id)
      .map((r) => this.progressDto(r));
    this.save();
    const passkey = p.passkey ? { credentialId: p.passkey.credentialId, prfSalt: p.passkey.prfSalt } : null;
    return clone({ playerId: p.id, ckbAddress: p.ckbAddress, nodePubkey: p.nodePubkey, budget: p.budget, progress, sponsor: p.sponsor, passkey });
  }

  async putBudget(req: T.PutBudgetRequest) {
    await this.latency();
    const r = parse(putBudgetRequest, req);
    const p = this.player(this.auth("player"));
    const spent = BigInt(p.budget.spentToday);
    const limit = BigInt(r.dailyLimit);
    p.budget = { ...p.budget, dailyLimit: r.dailyLimit, alerted50: spent * 2n >= limit, alerted90: spent * 10n >= limit * 9n };
    this.save();
    for (const s of Object.values(this.db.sessions)) if (s.playerId === p.id && !s.endedAt) this.emit(s.id, { type: "budget", budget: clone(p.budget) });
    return clone(p.budget);
  }

  async recordPasskey(req: T.PasskeyRecordRequest) {
    await this.latency();
    const p = this.player(this.auth("player"));
    p.passkey = { credentialId: req.credentialId, prfSalt: req.prfSalt, encryptedBackup: req.encryptedBackup ?? null };
    this.save();
  }

  /** Mock mode has no hub: a wallet never loses a channel here. */
  /** Lost channels the player asked to recover (in memory): id -> requested at. */
  private recovering = new Map<string, number>();

  async myChannels(): Promise<T.MyChannels> {
    await this.latency();
    this.player(this.auth("player"));
    const channels = (this.cfg.lostChannels ?? []).map((c) => {
      const at = this.recovering.get(c.channelId.toLowerCase());
      return {
        channelId: c.channelId.toLowerCase() as `0x${string}`,
        state: at === undefined ? "ChannelReady" : "Closed",
        playerBalance: c.playerBalance,
        watched: c.watched ?? true,
        busy: false,
        recovery:
          at === undefined
            ? null
            : { status: "waiting" as const, requestedAt: at, expectedBy: at + 4.5 * 3600_000, returnedAmount: null, returnedTxHash: null },
      };
    });
    return { channels, recoveryEnabled: true };
  }

  async recoverChannels(req: T.RecoverChannelsRequest): Promise<T.MyChannels> {
    await this.latency();
    this.player(this.auth("player"));
    const held = new Set((this.cfg.lostChannels ?? []).filter((c) => c.watched !== false).map((c) => c.channelId.toLowerCase()));
    for (const id of req.channelIds) {
      if (!held.has(id.toLowerCase())) throw new OwndApiError("invalid_request", "The mock hub has no such channel to recover", 400);
      this.recovering.set(id.toLowerCase(), Date.now());
    }
    return this.myChannels();
  }

  async passkeyBackup(credentialId: string) {
    await this.latency();
    const p = Object.values(this.db.players).find((x) => x.passkey?.credentialId === credentialId);
    return p?.passkey ? { credentialId, prfSalt: p.passkey.prfSalt, encryptedBackup: p.passkey.encryptedBackup } : null;
  }

  // ---------- games: the library and game pages ----------

  async listGames() {
    await this.latency();
    return this.db.games.filter((g) => g.status === "live").map((g) => this.publicGame(g));
  }

  async getGame(slug: string, visitorId: string) {
    await this.latency();
    const g = this.game(slug);
    if (g.status === "draft") fail("not_found", "No such game.", 404);
    return { game: this.publicGame(g), arm: this.armFor(visitorId) };
  }

  async funnel(req: T.FunnelRequest) {
    const r = parse(funnelRequest, req);
    if (r.stage !== "opened" && r.stage !== "pressed_play") fail("invalid_request", "The server records that stage itself.");
    if (this.db.funnel.some((f) => f.visitorId === r.visitorId && f.slug === r.slug && f.stage === r.stage)) return;
    this.db.funnel.push({ ...r, at: this.now() });
    this.save();
  }

  // ---------- sessions ----------

  async startSession(req: T.StartSessionRequest) {
    await this.latency();
    const r = parse(startSessionRequest, req);
    const playerId = this.auth("player");
    const p = this.player(playerId);
    const g = this.game(r.slug);
    const now = this.now();

    // One metered session per player: a live session on another device blocks unless taken over.
    for (const s of Object.values(this.db.sessions)) {
      if (s.playerId !== playerId || s.endedAt) continue;
      const live = now - s.lastHeartbeatAt < LEASE_MS;
      if (live && s.deviceId !== r.deviceId && !r.takeover) fail("device_conflict", "Ownd is open on another device.", 409);
      if (live && s.deviceId !== r.deviceId) {
        this.emit(s.id, { type: "takeover", by: r.deviceId });
        s.endedAt = now;
        s.endReason = "takeover";
      }
    }

    const row = this.progressRow(playerId, r.slug);

    if (row.activeMs > 0) this.serverFunnel(r.slug, r.arm, "second_session");

    // Close abandoned sessions; a paid session that never ended cleanly was a crash.
    let crashNotice: { minute: number } | null = null;
    for (const s of Object.values(this.db.sessions)) {
      if (s.playerId !== playerId || s.endedAt) continue;
      const crashed = s.slug === r.slug && s.paidMinutes > 0 && s.deviceId === r.deviceId;
      s.endedAt = now;
      s.endReason = crashed ? "crash" : "quit";
      if (crashed && !row.ownedAt) {
        const key = `${r.slug}:${today(now)}`;
        const granted = p.creditsGranted[key] ?? 0;
        if (granted < 3) {
          p.creditsGranted[key] = granted + 1;
          row.creditsAvailable += 1;
          crashNotice = { minute: Math.floor(s.activeMs / this.minuteMs()) + 1 };
        }
      }
    }

    // A price drop lowers the cap for started players; an increase never applies to them.
    let priceDropNotice = false;
    if (row.lockedPriceShannons && BigInt(g.priceShannons) < BigInt(row.lockedPriceShannons)) {
      priceDropNotice = true;
      row.lockedPriceShannons = g.priceShannons;
      row.lockedPriceVersion = g.priceVersion;
      if (BigInt(row.paidShannons) >= BigInt(g.priceShannons) || row.paidMinutes >= g.paidMinutes) row.ownedAt ??= now;
    }

    const id = `s_${randomId(8)}`;
    this.db.sessions[id] = {
      id,
      playerId,
      slug: r.slug,
      deviceId: r.deviceId,
      arm: r.arm,
      startedAt: now,
      endedAt: null,
      endReason: null,
      startActiveMs: row.activeMs,
      activeMs: row.activeMs,
      lastHeartbeatAt: now,
      paidMinutes: 0,
      paidShannons: "0",
      feeShannons: "0",
      streamTicket: `st_${randomId(16)}`,
    };
    this.save();
    const plan = this.plan(g, row.lockedPriceShannons);
    return clone({
      sessionId: id,
      meter: {
        minuteMs: this.minuteMs(),
        freeMinutes: g.freeMinutes,
        minutesToOwn: plan.minutesToOwn,
        paidMinutesToOwn: plan.paidMinutes,
        idleTimeoutMs: this.cfg.idleTimeoutMs ?? g.idleTimeoutS * 1000,
      },
      progress: this.progressDto(row),
      crashNotice,
      priceDropNotice,
      hub: MOCK_HUB,
      streamTicket: this.db.sessions[id]?.streamTicket ?? "",
    });
  }

  /** Same answers as the API's sessionEndedError. */
  private sessionEndedError(s: SessionRow): never {
    if (s.endReason === "takeover") fail("device_conflict", "This game continued on another device.", 409);
    fail("invalid_request", "this session has ended; start a new one");
  }

  /** Test hook: the server closes a silent session (laptop sleep). */
  closeSession(id: string, reason = "idle"): void {
    const s = this.db.sessions[id];
    if (s && !s.endedAt) {
      s.endedAt = this.now();
      s.endReason = reason;
      this.save();
    }
  }

  private session(id: string, playerId: string): SessionRow {
    const s = this.db.sessions[id];
    if (!s || s.playerId !== playerId) fail("not_found", "No such session.", 404);
    return s;
  }

  async heartbeat(sessionId: string, req: T.HeartbeatRequest) {
    await this.latency();
    const r = parse(heartbeatRequest, req);
    const playerId = this.auth("player");
    const s = this.session(sessionId, playerId);
    if (s.endedAt) this.sessionEndedError(s);
    s.activeMs = Math.max(s.activeMs, r.activeMs);
    s.lastHeartbeatAt = this.now();
    const row = this.progressRow(playerId, s.slug);
    row.activeMs = Math.max(row.activeMs, r.activeMs);
    const notices = this.db.pendingNotices[playerId] ?? [];
    delete this.db.pendingNotices[playerId];
    this.save();
    return { ok: true as const, notices: clone(notices) };
  }

  /** Test counter: play token requests served. */
  playTokenCalls = 0;

  async playToken(sessionId: string): Promise<PlayTokenResponse> {
    await this.latency();
    const playerId = this.auth("player");
    const s = this.session(sessionId, playerId);
    if (s.endedAt) this.sessionEndedError(s);
    this.playTokenCalls += 1;
    const g = this.game(s.slug);
    const row = this.progressRow(playerId, s.slug);
    const now = this.now();
    const m = this.minuteMs();
    let claims: PlayTokenClaimsDto;
    const base = { v: 1 as const, iss: "ownd", kid: MOCK_TOKEN_KID, net: "testnet", game: s.slug, sub: base64url(`mock:${playerId}`).slice(0, 22), sid: s.id, iat: now };
    if (row.ownedAt) claims = { ...base, state: "owned", paidUntil: null, exp: now + PLAY_TOKEN_TTL_MS };
    else {
      const remaining = (g.freeMinutes + row.paidMinutes + row.creditsUsed) * m - row.activeMs;
      if (remaining <= 0) return { ok: false, reason: "not_covered", activeMs: Math.round(row.activeMs) };
      const paidUntil = now + remaining;
      claims = { ...base, state: row.activeMs < g.freeMinutes * m ? "free" : "paid", paidUntil, exp: Math.min(now + PLAY_TOKEN_TTL_MS, paidUntil + PLAY_TOKEN_GRACE_MS) };
    }
    return { ok: true, token: `${base64url(JSON.stringify(claims))}.${MOCK_SIGNATURE}`, claims, activeMs: Math.round(row.activeMs) };
  }

  private receiptFor(s: SessionRow) {
    const g = this.game(s.slug);
    const row = this.progressRow(s.playerId, s.slug);
    const plan = this.plan(g, row.lockedPriceShannons);
    const own = ownership(plan, row.activeMs, this.minuteMs(), row.paidMinutes);
    return {
      sessionId: s.id,
      slug: s.slug,
      minutesPlayed: Math.max(0, s.activeMs - s.startActiveMs) / this.minuteMs(),
      paidMinutes: s.paidMinutes,
      paidShannons: s.paidShannons,
      feeShannons: s.feeShannons,
      percentOwned: own.percent,
      priceShannons: toDecimal(plan.priceShannons),
    };
  }

  async endSession(sessionId: string, req: T.EndSessionRequest) {
    await this.latency();
    return this.endNow(sessionId, req);
  }

  private endNow(sessionId: string, req: T.EndSessionRequest) {
    const r = parse(endSessionRequest, req);
    const playerId = this.auth("player");
    const s = this.session(sessionId, playerId);
    s.activeMs = Math.max(s.activeMs, r.activeMs);
    const row = this.progressRow(playerId, s.slug);
    row.activeMs = Math.max(row.activeMs, r.activeMs);
    if (!s.endedAt) {
      s.endedAt = this.now();
      s.endReason = r.reason;
    }
    this.save();
    return { receipt: this.receiptFor(s) };
  }

  /** Synchronous, like a beacon that is queued before the page goes away. */
  endSessionBeacon(sessionId: string, req: T.EndSessionRequest): boolean {
    try {
      this.endNow(sessionId, req);
      return true;
    } catch {
      return false;
    }
  }

  stream(sessionId: string, ticket: string, handlers: T.StreamHandlers): () => void {
    const s = this.db.sessions[sessionId];
    if (!s || s.streamTicket !== ticket) {
      handlers.onStatus?.(false);
      return () => undefined;
    }
    let set = this.listeners.get(sessionId);
    if (!set) this.listeners.set(sessionId, (set = new Set()));
    set.add(handlers);
    handlers.onStatus?.(true);
    return () => {
      set.delete(handlers);
    };
  }

  // ---------- minutes ----------

  async requestMinute(req: T.MinuteRequest): Promise<MinuteResponse> {
    await this.latency();
    const r = parse(minuteRequest, req);
    const playerId = this.auth("player");
    const p = this.player(playerId);
    const s = this.session(r.sessionId, playerId);
    if (s.endedAt) this.sessionEndedError(s);
    if (r.evidence.session !== s.id || r.evidence.minute !== r.minute || r.evidence.game !== s.slug) fail("invalid_request", "Evidence does not match the request.");
    const g = this.game(s.slug);
    const row = this.progressRow(playerId, s.slug);
    if (row.ownedAt) fail("owned", "You own this game.", 409);
    if (r.minute < g.freeMinutes) fail("free_minute", "This minute is free.");

    this.serverFunnel(s.slug, s.arm, "channel_ready"); // the wallet reached a payable channel
    const existing = this.db.minutes.find((m) => m.playerId === playerId && m.slug === s.slug && m.minute === r.minute);
    const expected = g.freeMinutes + row.paidMinutes + row.creditsUsed;
    if (existing) {
      if (existing.kind === "credit") return { kind: "credit", minute: r.minute };
      if (existing.status === "paid") return { kind: "covered", minute: r.minute, paymentHash: existing.paymentHash };
      return this.invoiceDto(existing);
    }
    if (r.minute < expected) return { kind: "covered", minute: r.minute, paymentHash: null };
    if (r.minute > expected) fail("not_due", "That minute is not due yet.", 409);

    const now = this.now();
    if (row.creditsAvailable > 0) {
      row.creditsAvailable -= 1;
      row.creditsUsed += 1;
      this.db.minutes.push({
        playerId,
        slug: s.slug,
        minute: r.minute,
        sessionId: s.id,
        kind: "credit",
        paidIndex: 0,
        invoice: null,
        paymentHash: null,
        invoiceAmount: "0",
        fee: "0",
        total: "0",
        status: "paid",
        createdAt: now,
        arrivedAt: now,
        expiresAt: now,
      });
      this.save();
      return { kind: "credit", minute: r.minute };
    }

    const plan = this.plan(g, row.lockedPriceShannons);
    const paidIndex = row.paidMinutes + 1;
    const split = splitCharge(minuteCharge(plan, paidIndex));
    if (BigInt(p.budget.spentToday) + split.total > BigInt(p.budget.dailyLimit)) fail("budget_exhausted", "Today's budget is used.", 402);
    if (!row.lockedPriceShannons) {
      row.lockedPriceShannons = g.priceShannons;
      row.lockedPriceVersion = g.priceVersion;
    }
    const paymentHash = randomHash();
    const m: MinuteRow = {
      playerId,
      slug: s.slug,
      minute: r.minute,
      sessionId: s.id,
      kind: "paid",
      paidIndex,
      invoice: mockInvoice(split.invoiceAmount, paymentHash),
      paymentHash,
      invoiceAmount: toDecimal(split.invoiceAmount),
      fee: toDecimal(split.fee),
      total: toDecimal(split.total),
      status: "invoiced",
      createdAt: now,
      arrivedAt: null,
      expiresAt: now + 300_000,
    };
    this.db.minutes.push(m);
    this.save();
    return this.invoiceDto(m);
  }

  private invoiceDto(m: MinuteRow): MinuteResponse {
    return {
      kind: "invoice",
      minute: m.minute,
      paidIndex: m.paidIndex,
      invoice: m.invoice ?? "",
      paymentHash: m.paymentHash ?? "",
      invoiceAmount: m.invoiceAmount,
      expectedFee: m.fee,
      total: m.total,
      hopHints: [{ pubkey: MOCK_HUB.pubkey, channel_outpoint: "0x" + "ab".repeat(36), fee_rate: toHex(111_111), tlc_expiry_delta: toHex(14_400_000) }],
      maxFeeRate: toHex(maxFeeRatePerThousand()),
      expiresAt: m.expiresAt,
      status: m.status,
    };
  }

  async minuteResult(paymentHash: string, req: T.MinuteResultRequest) {
    await this.latency();
    const r = parse(minuteResultRequest, req);
    const playerId = this.auth("player");
    const m = this.db.minutes.find((x) => x.paymentHash === paymentHash && x.playerId === playerId);
    if (!m) fail("not_found", "Unknown payment.", 404);
    if (m.status !== "paid") {
      if (r.status === "Inflight" || r.status === "Created") m.status = "inflight";
      else if (r.status === "Failed") m.status = "failed";
      else if (r.status === "Success") {
        if (!r.preimage) fail("invalid_request", "A successful payment carries its preimage.");
        this.markPaid(m);
      }
      this.save();
    }
    return { paymentHash, minute: m.minute, status: m.status };
  }

  private markPaid(m: MinuteRow): void {
    const now = this.now();
    m.status = "paid";
    const p = this.player(m.playerId);
    const row = this.progressRow(m.playerId, m.slug);
    const g = this.game(m.slug);
    row.paidMinutes += 1;
    const sess = this.db.sessions[m.sessionId];
    if (sess) this.serverFunnel(m.slug, sess.arm, row.paidMinutes === 1 ? "first_paid_minute" : "paid_minutes");
    row.paidShannons = toDecimal(BigInt(row.paidShannons) + BigInt(m.total));
    const before = BigInt(p.budget.spentToday);
    const after = before + BigInt(m.total);
    const limit = BigInt(p.budget.dailyLimit);
    p.budget.spentToday = toDecimal(after);
    const s = this.db.sessions[m.sessionId];
    if (s) {
      s.paidMinutes += 1;
      s.paidShannons = toDecimal(BigInt(s.paidShannons) + BigInt(m.total));
      s.feeShannons = toDecimal(BigInt(s.feeShannons) + BigInt(m.fee));
    }
    if (!p.budget.alerted50 && after * 2n >= limit) {
      p.budget.alerted50 = true;
      this.notify(p.id, m.sessionId, { kind: "budget50", message: "Half of today's budget is used." });
    }
    if (!p.budget.alerted90 && after * 10n >= limit * 9n) {
      p.budget.alerted90 = true;
      this.notify(p.id, m.sessionId, { kind: "budget90", message: "90% of today's budget is used." });
    }
    this.emit(m.sessionId, { type: "budget", budget: clone(p.budget) });
    const plan = this.plan(g, row.lockedPriceShannons);
    if (row.paidMinutes >= plan.paidMinutes && !row.ownedAt) {
      if (sess) this.serverFunnel(m.slug, sess.arm, "reached_cap");
      row.ownedAt = now;
      this.emit(m.sessionId, { type: "owned", slug: m.slug });
    }
    // The minute confirmer sees the invoice Paid on the developer node shortly after.
    this.later(this.cfg.arrivalDelayMs ?? 700, () => {
      m.arrivedAt = this.now();
      this.save();
      if (m.paymentHash) this.emit(m.sessionId, { type: "minute-arrived", minute: m.minute, paymentHash: m.paymentHash, at: m.arrivedAt });
    });
  }

  async receipts(slug: string) {
    await this.latency();
    const playerId = this.auth("player");
    const g = this.game(slug);
    const row = this.progressRow(playerId, slug);
    const dev = this.db.developers[g.developerId];
    const route = `Your wallet > Ownd hub > ${dev?.payout.mode === "own_node" ? `${g.developerName} node` : "pilot account run by Ownd"}`;
    const rows: ReceiptRow[] = this.db.minutes
      .filter((m) => m.playerId === playerId && m.slug === slug && m.status !== "cancelled" && m.status !== "invoiced")
      .sort((a, b) => a.minute - b.minute)
      .map((m) => ({
        minute: m.minute,
        kind: m.kind,
        paymentHash: m.paymentHash,
        total: m.total,
        invoiceAmount: m.invoiceAmount,
        fee: m.fee,
        status: m.status,
        arrivedAt: m.arrivedAt,
        createdAt: m.createdAt,
        route,
      }));
    return clone({ rows, priceShannons: toDecimal(this.plan(g, row.lockedPriceShannons).priceShannons) });
  }

  // ---------- licences ----------

  async prepareLicence(slug: string) {
    await this.latency();
    const playerId = this.auth("player");
    const p = this.player(playerId);
    const row = this.progressRow(playerId, slug);
    if (!row.ownedAt) fail("invalid_request", "You don't own this game yet.");
    const content = encodeLicence({ v: 1, g: slug, p: bare(p.ckbLockHash), n: row.paidShannons, t: Math.floor(this.now() / 1000), s: "ab".repeat(65) });
    return { content, contentType: "application/json" as const, depositCkb: licenceDepositCkb(content), issuerPubkey: "0x03" + "5e".repeat(32) };
  }

  async confirmLicence(slug: string, req: T.ConfirmLicenceRequest) {
    await this.latency();
    const r = parse(confirmLicenceRequest, req);
    const playerId = this.auth("player");
    const row = this.progressRow(playerId, slug);
    row.sporeId = r.sporeId;
    row.licenceTxHash = r.txHash;
    this.save();
    return { status: "confirmed" as const, sporeId: r.sporeId, txHash: r.txHash };
  }

  // ---------- device check ----------

  async hubInfo(): Promise<T.HubInfo> {
    await this.latency();
    return { pubkey: MOCK_HUB.pubkey, peerAddress: MOCK_HUB.peerAddress };
  }

  async network(): Promise<T.NetworkInfo> {
    await this.latency();
    const r = NETWORK_RULES;
    const admitting = this.cfg.admitting ?? true;
    return {
      network: NETWORK,
      rules: r.rules,
      sponsor: r.sponsor,
      deposit: r.deposit,
      passkeyBeforeDeposit: r.passkeyBeforeDeposit,
      channelFunding: toDecimal(r.channelFunding),
      channelNeed: toDecimal(r.channelNeed),
      suggestedDeposit: toDecimal(r.suggestedDeposit),
      maxPrice: toDecimal(r.maxPrice),
      rate: { kind: DISPLAY_RATE.kind, usdPerCkb: DISPLAY_RATE.usdPerCkb, asOf: DISPLAY_RATE.asOf },
      admitting,
      notice: admitting ? null : (this.cfg.admissionNotice ?? "New wallets are paused while Ownd tops up its payment hub. Nothing has been charged."),
      watchtower: false,
    };
  }

  async sendDeviceCheck(req: T.DeviceCheckRequest): Promise<T.DeviceCheckResponse> {
    await this.latency();
    parse(deviceCheckRequest, req);
    return { code: "MOCK42" };
  }

  // ---------- feedback ----------

  async exit(req: T.ExitRequest) {
    await this.latency();
    this.db.exits.push(parse(exitRequest, req));
    this.save();
  }

  async report(req: T.ReportRequest) {
    await this.latency();
    const playerId = this.auth("player");
    const r = parse(reportRequest, req);
    this.db.reports.push(r);
    // A report pauses billing and frees the next minute, at most once a day per game.
    const p = this.player(playerId);
    const row = this.progressRow(playerId, r.slug);
    const key = `report:${r.slug}:${today(this.now())}`;
    const creditGranted = !row.ownedAt && !p.creditsGranted[key];
    if (creditGranted) {
      p.creditsGranted[key] = 1;
      row.creditsAvailable += 1;
    }
    this.save();
    return { ok: true as const, creditGranted, review: false };
  }

  // ---------- developer ----------

  async devAuth(req: T.DevAuthRequest) {
    await this.latency();
    const r = parse(devAuthRequest, req);
    this.takeNonce(r.nonce);
    let dev = Object.values(this.db.developers).find((d) => d.address === r.address);
    if (!dev) {
      const id = `dev_${randomId(6)}`;
      dev = { id, address: r.address, name: null, payout: { mode: "pilot_account", nodePubkey: null, channelId: null } };
      this.db.developers[id] = dev;
    }
    const token = `dt_${randomId(16)}`;
    this.db.tokens[token] = { kind: "dev", id: dev.id };
    this.save();
    return { developerId: dev.id, token, name: dev.name };
  }

  private devGame(id: string): GameRow {
    const devId = this.auth("dev");
    const g = this.db.games.find((x) => x.id === id && x.developerId === devId);
    if (!g) fail("not_found", "No such game.", 404);
    return g;
  }

  async devGames() {
    await this.latency();
    const devId = this.auth("dev");
    return this.db.games.filter((g) => g.developerId === devId).map((g) => this.publicGame(g));
  }

  async createGame(req: T.CreateGameRequest) {
    await this.latency();
    const r = parse(createGameRequest, req);
    const devId = this.auth("dev");
    const dev = this.db.developers[devId];
    if (this.db.games.some((g) => g.slug === r.slug)) fail("invalid_request", "That link is already taken. Pick another.", 409);
    const plan = checkedPlan(r.priceCents, r.medianMinutes, r.freeMinutes);
    const base = this.opts.gamesBase ?? mockGamesBase();
    const origin = mockGameOrigin(r.slug, base);
    const g: GameRow = {
      id: `g_${randomId(6)}`,
      slug: r.slug,
      title: r.title,
      developerName: dev?.name ?? r.authorCredit,
      authorCredit: r.authorCredit,
      licenceSpdx: r.licenceSpdx,
      sourceUrl: r.sourceUrl,
      permission: r.permission,
      coverUrl: null,
      blurb: r.blurb,
      priceShannons: toDecimal(plan.priceShannons),
      medianMinutes: plan.medianMinutes,
      freeMinutes: plan.freeMinutes,
      minutesToOwn: plan.minutesToOwn,
      paidMinutes: plan.paidMinutes,
      rateShannons: toDecimal(averageRate(plan)),
      idleTimeoutS: r.idleTimeoutS,
      priceVersion: 1,
      gameUrl: `${origin}/mock-game/${r.slug}`,
      gameOrigin: origin,
      viewport: r.viewport,
      status: "draft",
      developerId: devId,
      permissionStatement: r.permissionStatement,
      build: null,
    };
    this.db.games.push(g);
    this.save();
    return this.publicGame(g);
  }

  async uploadBuild(gameId: string, file: File | Blob, fileName: string) {
    await this.latency();
    const g = this.devGame(gameId);
    const { report, errors } = await checkBuild(file, fileName);
    if (errors.length) fail("invalid_request", errors.join(" "));
    g.build = report;
    g.status = "live";
    this.save();
    return clone(report);
  }

  async updatePrice(gameId: string, req: T.UpdatePriceRequest) {
    await this.latency();
    const r = parse(updatePriceRequest, req);
    const g = this.devGame(gameId);
    const plan = checkedPlan(r.priceCents, r.medianMinutes, g.freeMinutes);
    Object.assign(g, {
      priceShannons: toDecimal(plan.priceShannons),
      medianMinutes: plan.medianMinutes,
      minutesToOwn: plan.minutesToOwn,
      paidMinutes: plan.paidMinutes,
      rateShannons: toDecimal(averageRate(plan)),
      priceVersion: g.priceVersion + 1,
    });
    this.save();
    return this.publicGame(g);
  }

  async updateSettings(gameId: string, req: T.UpdateGameSettingsRequest) {
    await this.latency();
    const r = parse(updateGameSettingsRequest, req);
    const g = this.devGame(gameId);
    g.viewport = r.viewport;
    this.save();
    return this.publicGame(g);
  }

  async setPayout(req: T.PayoutRequest) {
    await this.latency();
    const r = parse(payoutRequest, req);
    const dev = this.db.developers[this.auth("dev")];
    if (!dev) fail("unauthorized", "Sign in first.", 401);
    dev.payout = r.mode === "own_node" ? { mode: "own_node", nodePubkey: r.nodePubkey, channelId: null } : { mode: "pilot_account", nodePubkey: null, channelId: `0x${"c4".repeat(32)}` };
    this.save();
  }

  async pilotDashboard(slug: string): Promise<Dashboard> {
    await this.latency();
    const g = this.db.games.find((x) => x.slug === slug && x.status === "live");
    if (!g) fail("not_found", "game not found", 404);
    const dev = this.db.developers[g.developerId];
    return clone(synthDashboard(this.publicGame(g), this.db, dev?.payout ?? { mode: "pilot_account", nodePubkey: null, channelId: null }, this.now()));
  }

  async dashboard(gameId: string): Promise<Dashboard> {
    await this.latency();
    const g = this.devGame(gameId);
    const dev = this.db.developers[g.developerId];
    return clone(synthDashboard(this.publicGame(g), this.db, dev?.payout ?? { mode: "pilot_account", nodePubkey: null, channelId: null }, this.now()));
  }

  // ---------- test and demo hooks ----------

  /** Raw view of the mock database (tests). */
  inspect(): Readonly<MockDb> {
    return this.db;
  }

  /** Changes a game's price, as a developer would (tests the price-drop notice). */
  setGamePrice(slug: string, priceShannons: bigint): void {
    const g = this.game(slug);
    const plan = planPrice({ priceShannons, medianMinutes: g.medianMinutes, freeMinutes: g.freeMinutes });
    g.priceShannons = toDecimal(priceShannons);
    g.rateShannons = toDecimal(averageRate(plan));
    g.priceVersion += 1;
    this.save();
  }

  /** Makes the next session for the slug inherit an unfinished paid session (tests the crash credit). */
  sessionsFor(slug: string): SessionRow[] {
    return Object.values(this.db.sessions).filter((s) => s.slug === slug);
  }
}

/** Plausible dashboard numbers for a game: a deterministic base plus live mock activity. */
function synthDashboard(game: GamePublic, db: MockDb, payout: DeveloperRow["payout"], now: number): Dashboard {
  const rand = seeded(game.slug);
  const seededGame = SEED_GAMES.some((s) => s.slug === game.slug);
  const scale = seededGame ? 1 : 0;
  const M = game.minutesToOwn;
  const F = game.freeMinutes;
  const opened = Math.round((1400 + rand() * 400) * scale);

  // Players still playing at each minute: a steep early drop, a step at the paywall, a long tail.
  const dropOff: Dashboard["dropOff"] = [];
  const started = Math.round(opened * 0.46);
  for (let m = 0; m <= M; m += 1) {
    let share = Math.exp(-m / 9) * 0.55 + 0.45 * Math.exp(-m / 70);
    if (m >= F) share *= 0.42 + 0.06 * rand() * 0.2;
    dropOff.push({ minute: m, players: Math.max(0, Math.round(started * share)) });
  }
  const live = db.minutes.filter((x) => x.slug === game.slug && x.status === "paid");
  const livePlayers = new Set(live.map((x) => x.playerId));
  for (const m of live) {
    const row = dropOff[m.minute];
    if (row) row.players += 1;
  }

  const atFree = dropOff[F]?.players ?? 0;
  const payingPlayers = Math.round(atFree * 0.92) + livePlayers.size;
  const owners = Math.round((dropOff[M]?.players ?? 0) * 0.9);
  const paidMinutes = dropOff.slice(F).reduce((s, d) => s + d.players, 0);
  const freeMinutes = dropOff.slice(0, F).reduce((s, d) => s + d.players, 0);
  const rate = BigInt(game.rateShannons);
  const charges = rate * BigInt(paidMinutes) + live.reduce((s, x) => s + BigInt(x.total), 0n);
  const fee = charges / 10n;
  const revenue = charges - fee;
  const minutes = paidMinutes + freeMinutes;
  const per1000 = minutes > 0 ? (revenue * 1000n) / BigInt(minutes) : 0n;

  const stageShare: Record<FunnelStage, number> = {
    opened: 1,
    pressed_play: 0.46,
    channel_ready: 0.41,
    first_paid_minute: 0.19,
    paid_minutes: 0.15,
    second_session: 0.09,
    reached_cap: 0.035,
  };
  const funnel: Dashboard["funnel"] = [];
  for (const arm of ["A", "B"] as const) {
    const armBase = Math.round(opened / 2);
    const lift = arm === "A" ? 1.08 : 0.94;
    for (const stage of FUNNEL_STAGES) {
      const share = stage === "opened" || stage === "pressed_play" ? stageShare[stage] : stageShare[stage] * lift;
      const liveCount = db.funnel.filter((f) => f.slug === game.slug && f.arm === arm && f.stage === stage).length;
      funnel.push({ arm, stage, visitors: Math.round(armBase * share) + liveCount });
    }
  }

  const recentLive = live
    .filter((x) => x.paymentHash)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 8)
    .map((x) => ({ paymentHash: x.paymentHash as string, minute: x.minute, invoiceAmount: x.invoiceAmount, fee: x.fee, arrivedAt: x.arrivedAt }));
  const recentSynth = seededGame
    ? Array.from({ length: Math.max(0, 8 - recentLive.length) }, (_, i) => {
        const split = splitCharge(rate > 0n ? rate : 1n);
        const h = seeded(`${game.slug}:${i}`);
        const hash = "0x" + Array.from({ length: 32 }, () => Math.floor(h() * 256).toString(16).padStart(2, "0")).join("");
        return { paymentHash: hash, minute: F + 3 + Math.floor(h() * (M - F - 3)), invoiceAmount: toDecimal(split.invoiceAmount), fee: toDecimal(split.fee), arrivedAt: now - (i + 1) * 47_000 };
      })
    : [];

  const levels: Dashboard["levels"] = seededGame
    ? Array.from({ length: 8 }, (_, i) => ({ level: i + 1, players: Math.round(started * Math.exp(-i / 3.2) * (0.9 + rand() * 0.1)) }))
    : [];

  return {
    game,
    totals: {
      minutes,
      paidMinutes,
      players: started + livePlayers.size,
      payingPlayers,
      pastFreeShare: started > 0 ? atFree / started : 0,
      owningShare: started > 0 ? owners / started : 0,
      revenue: toDecimal(revenue),
      owndFee: toDecimal(fee),
      revenuePer1000Minutes: toDecimal(per1000),
      adsBaselinePer1000MinutesCents: { low: 100, high: 300 },
      owed: "0",
    },
    dropOff,
    levels,
    funnel,
    recentPayments: [...recentLive, ...recentSynth],
    payout: { mode: payout.mode, nodePubkey: payout.nodePubkey, channelId: payout.channelId },
  };
}
