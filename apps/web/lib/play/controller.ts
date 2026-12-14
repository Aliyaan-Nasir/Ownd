/**
 * The play controller: the client half of the minute engine.
 *
 * It owns one session of one game. A 250 ms tick drives core's pure `step()` reducer; shim messages,
 * visibility, the wallet's status, the network and the server's event stream are fed in as events,
 * and the reducer's `pay` effects are executed here:
 *
 *   sign evidence -> POST /api/minutes -> (credit | covered | invoice)
 *   invoice -> store the hash -> wallet.pay -> poll getPayment every 1 s -> report the result
 *   -> on the page's own Success only: `minute-covered` (the ring fills only then)
 *
 * Money rules enforced here: a hash is written to durable storage before it is paid; an Inflight
 * payment is never paid again (after a reconnect or reload the stored hash is checked first);
 * failures are classified (`classifyFailure`) and retried after 2 s and 4 s; API errors map to
 * meter blockers (`budget_exhausted` -> budget).
 *
 * The controller is framework-free: React subscribes with useSyncExternalStore.
 */
import {
  canonicalEvidence,
  centsToShannons,
  classifyFailure,
  currentMinute,
  EMPTY_WALLET_STATUS,
  EVIDENCE_RECORD_KEY,
  encodeEvidenceRecord,
  initMeter,
  isRunning,
  meterConfig,
  ownership,
  PAUSE_COPY,
  parseGameMessage,
  PLAY_TOKEN_REFRESH_MS,
  primaryReason,
  READY_TIMEOUT_MS,
  SHIM_PROTOCOL,
  step,
  toDecimal,
  UNRESPONSIVE_AFTER_MS,
  type Arm,
  type Budget,
  type Evidence,
  type GamePublic,
  type MeterConfig,
  type MeterEvent,
  type MeterState,
  type MinuteInvoice,
  type Ownership,
  type ParentToGame,
  type PauseReason,
  type PaymentOutcome,
  type PlayTokenResponse,
  type PricePlan,
  type ReceiptRow,
  type StartSessionResponse,
  type StreamEvent,
  type Wallet,
  type WalletStatus,
} from "@ownd/core";
import { describeError, isApiError, OwndApiError } from "../api/errors";
import type { NetworkInfo, OwndApi, SessionReceipt } from "../api/types";
import { gamePlan, money, plural, priceShort, rateText } from "../format";
import { signInPlayer } from "../player-auth";
import { KEYS, readJson, writeJson, type KeyValue } from "../storage";
import { PaymentStore } from "./payment-store";
import type { TabCoordinator } from "./tabs";

export const TICK_MS = 250;
export const HEARTBEAT_MS = 15_000;
export const POLL_MS = 1_000;
/** Retry after a failed play token request. */
export const PLAY_TOKEN_RETRY_MS = 5_000;
/** The server has no play token key: ask again rarely. */
export const PLAY_TOKEN_UNAVAILABLE_MS = 60_000;
/** Backoff before retry attempt n (n >= 2): 2 s, 4 s. */
export function retryDelay(attempt: number): number {
  return attempt <= 1 ? 0 : 2_000 * 2 ** (attempt - 2);
}

export type MintState =
  | { step: "idle" }
  | { step: "preparing" }
  | { step: "minting"; depositCkb: number }
  | { step: "confirming"; txHash: string }
  | { step: "done"; txHash: string; sporeId: string }
  | { step: "error"; message: string };

export type NoticeKind = "crash" | "price_drop" | "budget50" | "budget90" | "budget100" | "owned" | "report" | "sponsor" | "error";

export interface Notice {
  id: string;
  kind: NoticeKind;
  title: string;
  body?: string;
  /** Stays until dismissed. */
  sticky?: boolean;
}

export type Stage = "loading" | "adult-gate" | "other-tab" | "playing" | "ended" | "error";

export interface PaymentProgress {
  minute: number;
  attempt: number;
  phase: "waiting" | "requesting" | "paying" | "confirming";
}

export interface PlayView {
  stage: Stage;
  game: GamePublic | null;
  arm: Arm | null;
  plan: PricePlan | null;
  sessionId: string | null;
  minuteMs: number;
  activeMs: number;
  running: boolean;
  /** Reason shown on the overlay (a lost link outranks "Confirming..." while a payment waits). */
  reason: PauseReason | null;
  reasons: PauseReason[];
  owned: boolean;
  ownership: Ownership | null;
  paidMinutes: number;
  inFreeMinutes: boolean;
  freeMinutesLeft: number;
  statusLine: string;
  wallet: WalletStatus;
  linkUp: boolean;
  online: boolean;
  budget: Budget | null;
  receipts: ReceiptRow[];
  notices: Notice[];
  consent: boolean;
  prompt: { open: boolean; busy: boolean; error: string | null };
  celebration: boolean;
  mint: MintState;
  licence: { sporeId: string; txHash: string | null } | null;
  otherTab: "none" | "blocked" | "moved" | "device";
  takingOver: boolean;
  receipt: SessionReceipt | null;
  ending: boolean;
  error: string | null;
  payment: PaymentProgress | null;
  gameError: string | null;
  /** The wallet's keys are passkey-protected and still locked in this page. */
  needsUnlock: boolean;
  unlock: { busy: boolean; error: string | null };
  /** Mainnet rules: the player funds the wallet; null when this deployment's sponsor funds it. */
  deposit: DepositView | null;
}

/**
 * The player's own deposit (mainnet rules). The address is shown only once it is safe to send to: the deployment
 * admits new wallets, and (when the rules ask) the keys are behind a passkey with the server backup stored, so a
 * cleared browser can still restore the wallet.
 */
export interface DepositView {
  /** The card is open (the player asked to add CKB, or free minutes are over without funds). */
  open: boolean;
  closable: boolean;
  /** The wallet is still short of what its channel needs. */
  needed: boolean;
  address: string | null;
  balance: bigint | null;
  need: bigint;
  suggested: bigint;
  admitting: boolean;
  notice: string | null;
  /** "unsupported": this device cannot hold a passkey-protected wallet, so it cannot take a deposit. */
  passkey: WalletStatus["passkey"];
  protectedAndBackedUp: boolean;
  /** Safe to show the address and accept CKB. */
  ready: boolean;
  protecting: boolean;
  error: string | null;
}

export interface FrameTarget {
  postMessage(message: ParentToGame, targetOrigin: string): void;
}

export interface PlayHost {
  isHidden(): boolean;
  isOnline(): boolean;
  onVisibility(cb: () => void): () => void;
  onOnline(cb: () => void): () => void;
  onPageHide(cb: () => void): () => void;
  onMessage(cb: (e: { origin: string; source: unknown; data: unknown }) => void): () => void;
}

export interface PlayDeps {
  api: OwndApi;
  wallet: Wallet;
  slug: string;
  kv: KeyValue;
  tabs: TabCoordinator;
  visitorId: string;
  deviceId: string;
  host?: PlayHost;
  now?: () => number;
  /** Hands the session's hub to the wallet factory before ensureChannel() runs. */
  onHub?: (hub: { pubkey: string; peerAddress: string }) => void;
}

export function browserHost(): PlayHost {
  return {
    isHidden: () => document.visibilityState === "hidden",
    isOnline: () => navigator.onLine !== false,
    onVisibility(cb) {
      document.addEventListener("visibilitychange", cb);
      return () => document.removeEventListener("visibilitychange", cb);
    },
    onOnline(cb) {
      window.addEventListener("online", cb);
      window.addEventListener("offline", cb);
      return () => {
        window.removeEventListener("online", cb);
        window.removeEventListener("offline", cb);
      };
    },
    onPageHide(cb) {
      window.addEventListener("pagehide", cb);
      return () => window.removeEventListener("pagehide", cb);
    },
    onMessage(cb) {
      const h = (e: MessageEvent) => cb({ origin: e.origin, source: e.source, data: e.data });
      window.addEventListener("message", h);
      return () => window.removeEventListener("message", h);
    },
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The API answers invalid_request "this session has ended; start a new one" for a server-closed session. */
function sessionEnded(e: unknown): boolean {
  return isApiError(e, "invalid_request") && /session has ended/i.test(e.message);
}
const DEFAULT_ROUTE = "Your wallet > Ownd hub > developer node";

export class PlayController {
  private readonly api: OwndApi;
  private readonly wallet: Wallet;
  private readonly kv: KeyValue;
  private readonly tabs: TabCoordinator;
  private readonly host: PlayHost;
  private readonly store: PaymentStore;
  private readonly clock: () => number;
  readonly slug: string;

  private listeners = new Set<() => void>();
  private snapshot: PlayView;

  private stage: Stage = "loading";
  private game: GamePublic | null = null;
  private arm: Arm | null = null;
  private plan: PricePlan | null = null;
  private session: StartSessionResponse | null = null;
  private cfg: MeterConfig | null = null;
  private meter: MeterState | null = null;

  private walletStatus: WalletStatus = EMPTY_WALLET_STATUS;
  private network: NetworkInfo | null = null;
  private networkFetchedAt = 0;
  private backupSaved = false;
  private depositOpen = false;
  private protect: { busy: boolean; error: string | null } = { busy: false, error: null };
  private walletReady = false;
  private linkUp = false;
  private online = true;
  private budget: Budget | null = null;
  private receipts: ReceiptRow[] = [];
  private arrivals = new Map<string, number>();
  private notices: Notice[] = [];
  private prompt = { open: false, busy: false, error: null as string | null };
  private promptDismissed = false;
  private celebration = false;
  private mint: MintState = { step: "idle" };
  private licence: { sporeId: string; txHash: string | null } | null = null;
  private otherTab: PlayView["otherTab"] = "none";
  private takingOver = false;
  private receipt: SessionReceipt | null = null;
  private ending = false;
  private sessionEnded = false;
  private error: string | null = null;
  private payment: PaymentProgress | null = null;
  private gameError: string | null = null;
  private unlock = { busy: false, error: null as string | null };
  private renewing = false;
  /** Reconciling stored hashes; `reconcileAgain` asks for one more pass when the wallet became ready meanwhile. */
  private reconciling = false;
  private reconcileAgain = false;
  /** Hashes this page is sending right now (between store.put("sending") and the node's answer). */
  private sending = new Set<string>();

  private frame: FrameTarget | null = null;
  /** False until the frame has loaded the game document: before that it is about:blank on our origin. */
  private frameDocLoaded = false;
  private frameWindow: unknown = null;
  private frameAttachedAt: number | null = null;
  private gameReady = false;
  private loadFailed = false;
  private lastFrameAt = 0;
  private errorTimes: number[] = [];
  private postedRunning: boolean | null = null;
  private level: number | null = null;
  private prevHash: string | null = null;

  private stopped = false;
  private booting = false;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private sessionUnsubs: (() => void)[] = [];
  private pageUnsubs: (() => void)[] = [];
  private payRun = 0;
  /** The session stream dropped and has not yet reopened (its missed events are caught up on reopen). */
  private streamWasDown = false;
  private noticeSeq = 0;
  private sessionStartedAt = 0;
  /** Play tokens for the game's own server: fetched only once the game asks (ownd.playToken / onPlayToken). */
  private tokensWanted = false;
  private playToken: string | null = null;
  /** What the game frame was last told (it may still hold a token of an earlier session). */
  private postedToken: string | null = null;
  private tokenTimer: ReturnType<typeof setTimeout> | null = null;
  private tokenFetching = false;
  private tokenAgain = false;

  constructor(private readonly deps: PlayDeps) {
    this.api = deps.api;
    this.wallet = deps.wallet;
    this.kv = deps.kv;
    this.tabs = deps.tabs;
    this.slug = deps.slug;
    this.host = deps.host ?? browserHost();
    this.clock = deps.now ?? (() => Date.now());
    this.store = new PaymentStore(deps.kv);
    this.snapshot = this.buildView();
  }

  // ---------- React binding ----------

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  };

  getSnapshot = (): PlayView => this.snapshot;

  private render(): void {
    this.snapshot = this.buildView();
    for (const l of [...this.listeners]) l();
  }

  private now(): number {
    return this.clock();
  }

  // ---------- lifecycle ----------

  async start(): Promise<void> {
    this.stopped = false;
    this.stage = "loading";
    this.error = null;
    this.render();
    try {
      const { game, arm } = await this.api.getGame(this.slug, this.deps.visitorId);
      if (this.stopped) return;
      this.game = game;
      this.arm = arm;
      this.plan = gamePlan(game);
      this.pageUnsubs.push(
        this.host.onMessage((e) => this.receive(e.origin, e.source, e.data)),
        this.host.onPageHide(() => this.onPageHide()),
        this.tabs.onTakeoverRequest(() => void this.yieldToOtherTab("moved")),
      );
      if (this.kv.get(KEYS.adult) !== "1") {
        this.stage = "adult-gate";
        this.render();
        return;
      }
      await this.boot();
    } catch (e) {
      this.fatal(e);
    }
  }

  /** Adults-only confirmation for players who arrive on /play directly. */
  async confirmAdult(): Promise<void> {
    this.kv.set(KEYS.adult, "1");
    this.stage = "loading";
    this.render();
    try {
      await this.boot();
    } catch (e) {
      this.fatal(e);
    }
  }

  async retry(): Promise<void> {
    this.stopSession();
    for (const u of this.pageUnsubs.splice(0)) u();
    await this.start();
  }

  /** Stops timers and listeners. The wallet keeps running: it belongs to the page, not the component. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.session && !this.sessionEnded) {
      this.sessionEnded = true;
      this.api.endSessionBeacon(this.session.sessionId, { reason: "quit", activeMs: Math.round(this.meter?.activeMs ?? 0) });
    }
    this.stopSession();
    for (const u of this.pageUnsubs.splice(0)) u();
  }

  private fatal(e: unknown): void {
    if (this.stopped) return;
    this.stage = "error";
    this.error = describeError(e);
    this.render();
  }

  private stopSession(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.tickTimer = null;
    this.heartbeatTimer = null;
    this.clearTokenTimer();
    this.playToken = null; // the next session's token replaces it in the game
    this.payRun += 1; // abandons any pay loop in progress
    for (const u of this.sessionUnsubs.splice(0)) u();
  }

  /**
   * Starts a session. `takeover` asks the server to end a live session on another device: only the
   * player's own "Play here instead" sends it, never a quiet renewal or "Play again".
   */
  private async boot(takeover = false): Promise<void> {
    if (this.booting || !this.game) return;
    this.booting = true;
    try {
      const got = await this.tabs.tryAcquire(); // true when this tab already holds it (takeOver() took it first)
      if (this.stopped) return;
      if (!got) {
        this.stage = "other-tab";
        this.otherTab = "blocked";
        this.render();
        return;
      }
      this.otherTab = "none";
      this.sessionEnded = false;
      this.receipt = null;
      this.sessionUnsubs.push(this.wallet.subscribe((s) => this.onWallet(s)));
      this.onWallet(this.wallet.status());
      // Keys and node first (the player signs in with them); the channel needs the hub from the session.
      const walletStarted = this.wallet.start();
      walletStarted.catch((e: unknown) => this.walletProblem(e));

      await this.ensurePlayer();
      if (this.stopped) return;

      let session: StartSessionResponse;
      try {
        session = await this.startSession(takeover);
      } catch (e) {
        if (isApiError(e, "device_conflict")) {
          this.stage = "other-tab";
          this.otherTab = "device";
          this.render();
          return;
        }
        throw e;
      }
      if (this.stopped) {
        this.api.endSessionBeacon(session.sessionId, { reason: "quit", activeMs: session.progress.activeMs });
        return;
      }
      this.initSession(session);
      void this.refreshNetwork();
      // The wallet dials the hub named by the session, gets its CKB (the testnet sponsor through requestFunding, or
      // on mainnet the player's own deposit) and opens its channel, all during the free minutes.
      this.deps.onHub?.(session.hub);
      void walletStarted
        .then(() => (this.wallet.status().phase === "locked" ? undefined : this.wallet.ensureChannel()))
        .catch((e: unknown) => this.walletProblem(e));
    } finally {
      this.booting = false;
    }
  }

  private walletProblem(e: unknown): void {
    if (this.stopped) return;
    const sponsor = isApiError(e, "sponsor_unavailable");
    this.pushNotice({ kind: sponsor ? "sponsor" : "error", title: sponsor ? "Funding is unavailable" : "Wallet problem", body: describeError(e), sticky: true });
  }

  /** GET /api/network: the deployment's rules and whether it admits new wallets (re-read at most every 30 s). */
  private async refreshNetwork(force = false): Promise<void> {
    if (!force && this.network && this.now() - this.networkFetchedAt < 30_000) return;
    this.networkFetchedAt = this.now();
    try {
      this.network = await this.api.network();
    } catch {
      /* keep the last answer; with none, deposits stay closed */
    }
    // Keys already behind a passkey (an earlier visit): re-send the backup without a prompt, so a deposit can start.
    if (this.network?.deposit && this.walletStatus.passkey === "registered" && !this.backupSaved && !this.protect.busy) void this.protectWallet();
    this.render();
  }

  /** "Add CKB": opens the deposit card (mainnet rules) and pauses the game, so free minutes don't run out meanwhile. */
  openDeposit(): void {
    this.depositOpen = true;
    if (this.meter && isRunning(this.meter)) this.pause();
    void this.refreshNetwork(true);
    this.render();
  }

  closeDeposit(): void {
    this.depositOpen = false;
    this.resume();
    this.render();
  }

  /**
   * Before a deposit under mainnet rules: wrap the keys with a passkey and store the encrypted backup on the server,
   * so CKB is never sent to keys that one cleared browser could lose. The backup must be confirmed stored.
   */
  async protectWallet(): Promise<void> {
    if (this.protect.busy) return;
    this.protect = { busy: true, error: null };
    this.render();
    try {
      if (this.wallet.status().passkey === "none") await this.wallet.registerPasskey();
      const rec = this.wallet.passkeyRecord();
      if (!rec) throw new Error("The passkey did not produce a backup. Try again.");
      await this.api.recordPasskey({ credentialId: rec.credentialId, prfSalt: rec.prfSalt, encryptedBackup: rec.encryptedBackup });
      this.backupSaved = true;
      this.protect = { busy: false, error: null };
    } catch (e) {
      this.protect = { busy: false, error: e instanceof Error && /cancel|abort|not allowed/i.test(e.message) ? "The passkey was cancelled. Try again when you're ready." : describeError(e) };
    }
    this.render();
  }

  private depositView(inFree: boolean): DepositView | null {
    const n = this.network;
    if (!n?.deposit) return null;
    const w = this.walletStatus;
    const need = w.fundingNeed ?? BigInt(n.channelNeed);
    const needed = w.phase === "funding";
    const protectedAndBackedUp = !n.passkeyBeforeDeposit || (w.passkey === "registered" && this.backupSaved);
    const ready = n.admitting && protectedAndBackedUp && w.ckbAddress !== null;
    if (needed) void this.refreshNetwork();
    return {
      open: needed && (this.depositOpen || !inFree),
      // During free minutes the card was opened by the player, who may close it and keep playing.
      closable: inFree,
      needed,
      address: ready ? w.ckbAddress : null,
      balance: w.onchainBalance,
      need,
      suggested: BigInt(n.suggestedDeposit) > need ? BigInt(n.suggestedDeposit) : need,
      admitting: n.admitting,
      notice: n.notice,
      passkey: w.passkey,
      protectedAndBackedUp,
      ready,
      protecting: this.protect.busy,
      error: this.protect.error,
    };
  }

  private async startSession(takeover: boolean): Promise<StartSessionResponse> {
    const req = { slug: this.slug, deviceId: this.deps.deviceId, arm: this.arm ?? "A", takeover };
    try {
      return await this.api.startSession(req);
    } catch (e) {
      if (!isApiError(e, "unauthorized")) throw e;
      this.kv.remove(KEYS.playerToken);
      await this.ensurePlayer();
      return this.api.startSession(req);
    }
  }

  /** Registers the in-page wallet as a player (signed server nonce) unless a token exists. */
  private ensurePlayer(): Promise<void> {
    return signInPlayer(this.api, this.wallet, this.kv);
  }

  /**
   * The server closed this session (no heartbeat for a while: a sleeping laptop, a frozen tab).
   * Start a new one quietly; progress and paid minutes live on the server.
   */
  private async renewSession(): Promise<void> {
    // A session this tab quit or handed over is never renewed (a page restored after pagehide still is).
    if (this.renewing || this.stopped || !this.session || this.ending || this.stage !== "playing") return;
    this.renewing = true;
    try {
      this.stopSession();
      this.sessionEnded = true;
      this.session = null;
      await this.boot();
    } catch (e) {
      this.fatal(e);
    } finally {
      this.renewing = false;
    }
  }

  /** "Try again" on the wallet-setup card after a wallet error: re-checks the node, then the channel. */
  async retryWallet(): Promise<void> {
    try {
      await this.wallet.start();
      if (this.session && this.wallet.status().phase !== "locked") await this.wallet.ensureChannel();
    } catch (e) {
      this.walletProblem(e);
    }
    this.render();
  }

  /** "Unlock with passkey": passkey-protected keys stay locked in a new page until the player unlocks. */
  async unlockWallet(): Promise<void> {
    if (this.unlock.busy) return;
    this.unlock = { busy: true, error: null };
    this.render();
    try {
      await this.wallet.unlock();
      this.unlock = { busy: false, error: null };
      if (this.session) void this.wallet.ensureChannel().catch((e: unknown) => this.walletProblem(e));
    } catch (e) {
      this.unlock = { busy: false, error: e instanceof Error && /cancel|abort|not allowed/i.test(e.message) ? "The passkey was cancelled. Try again when you're ready." : describeError(e) };
    }
    this.render();
  }

  private initSession(session: StartSessionResponse): void {
    const game = this.game as GamePublic;
    this.session = session;
    this.sessionStartedAt = this.now();
    const m = session.meter;
    this.cfg = meterConfig({ minuteMs: m.minuteMs, freeMinutes: m.freeMinutes, paidMinutesToOwn: m.paidMinutesToOwn, idleTimeoutMs: m.idleTimeoutMs });
    const p = session.progress;
    this.plan = gamePlan(game, p.lockedPriceShannons);
    const ownedByServer = p.ownedAt !== null;
    const now = this.now();
    this.online = this.host.isOnline();
    this.linkUp = this.walletStatus.linkUp && this.online;
    this.meter = initMeter(this.cfg, {
      activeMs: p.activeMs,
      paidMinutes: ownedByServer ? Math.max(p.paidMinutes, this.cfg.paidMinutesToOwn) : p.paidMinutes,
      creditsUsed: p.creditsUsed,
      consent: p.paidMinutes > 0 || p.lockedPriceShannons !== null,
      walletReady: this.walletReady,
      linkUp: this.linkUp,
      now,
    });
    if (p.sporeId) this.licence = { sporeId: p.sporeId, txHash: p.licenceTxHash };
    if (p.sporeId) this.mint = { step: "done", txHash: p.licenceTxHash ?? "", sporeId: p.sporeId };
    this.promptDismissed = false;
    this.prompt = { open: false, busy: false, error: null };
    this.stage = "playing";

    if (session.crashNotice)
      this.pushNotice({ kind: "crash", title: `Crashed at minute ${session.crashNotice.minute} - your next minute is free`, body: "Nothing was charged for the minute that was cut short.", sticky: true });
    if (session.priceDropNotice)
      this.pushNotice({
        kind: "price_drop",
        title: ownedByServer ? "Price dropped - you own it" : `Price dropped to ${priceShort(this.plan.priceShannons)}`,
        body: ownedByServer ? "You had already paid more than the new price." : "Your cap is lower now. You never pay more than the price.",
        sticky: true,
      });
    if (ownedByServer && !this.wasCelebrated()) this.onOwned();

    this.sessionUnsubs.push(
      this.api.stream(session.sessionId, session.streamTicket, {
        onEvent: (ev) => this.onStream(ev),
        // Back after a gap (an API restart): catch up on the arrivals sent while the stream was down.
        onStatus: (up) => {
          if (up && this.streamWasDown) void this.refreshReceipts().catch(() => undefined);
          this.streamWasDown = !up;
        },
      }),
      this.host.onVisibility(() => this.onVisibility()),
      this.host.onOnline(() => this.updateLink()),
    );
    if (this.host.isHidden()) this.dispatch({ type: "visibility", hidden: true, now });
    if (this.gameReady) this.dispatch({ type: "game-ready", now });
    this.frameAttachedAt ??= now;
    this.lastFrameAt = now;

    this.tickTimer = setInterval(() => this.tick(), TICK_MS);
    this.heartbeatTimer = setInterval(() => void this.heartbeat(), HEARTBEAT_MS);
    void this.loadSideData();
    void this.reconcileStored(); // waits for a ready wallet; onWallet runs it again when it becomes ready
    this.dispatch({ type: "tick", now });
    void this.refreshPlayToken();
  }

  private async loadSideData(): Promise<void> {
    const [me, receipts] = await Promise.allSettled([this.api.me(), this.api.receipts(this.slug)]);
    if (me.status === "fulfilled") this.budget = me.value.budget;
    if (receipts.status === "fulfilled") this.mergeReceipts(receipts.value.rows);
    const last = this.receipts.filter((r) => r.kind === "paid" && r.status === "paid" && r.paymentHash).at(-1);
    this.prevHash ??= last?.paymentHash ?? null;
    this.render();
  }

  /** Re-reads the receipt rows (when the drawer opens). */
  async refreshReceipts(): Promise<void> {
    try {
      const r = await this.api.receipts(this.slug);
      this.mergeReceipts(r.rows);
      this.render();
    } catch {
      /* keep the local rows */
    }
  }

  private mergeReceipts(rows: ReceiptRow[]): void {
    const byMinute = new Map(this.receipts.map((r) => [r.minute, r]));
    for (const r of rows) {
      const local = byMinute.get(r.minute);
      const arrivedAt = r.arrivedAt ?? local?.arrivedAt ?? (r.paymentHash ? (this.arrivals.get(r.paymentHash) ?? null) : null);
      byMinute.set(r.minute, { ...r, arrivedAt });
    }
    this.receipts = [...byMinute.values()].sort((a, b) => a.minute - b.minute);
  }

  // ---------- the meter ----------

  private dispatch(ev: MeterEvent): void {
    if (!this.meter) return;
    const r = step(this.meter, ev);
    this.meter = r.state;
    for (const eff of r.effects) {
      if (eff.type === "pay") void this.runPay(eff.minute, eff.attempt);
      else if (eff.type === "owned") this.onOwned();
    }
    if (primaryReason(this.meter) === "consent" && !this.promptDismissed && !this.prompt.open) this.prompt = { ...this.prompt, open: true };
    this.syncFrame();
    this.render();
  }

  /**
   * The shim stops posting `frame` while the tab is hidden, so liveness restarts on becoming visible.
   * Background timers are throttled, so a heartbeat goes out at once on every change: the backend
   * can then tell a hidden tab from a crash.
   */
  private onVisibility(): void {
    const now = this.now();
    const hidden = this.host.isHidden();
    if (!hidden) this.lastFrameAt = now;
    this.dispatch({ type: "visibility", hidden, now });
    void this.heartbeat();
  }

  private tick(): void {
    if (!this.meter || this.stopped) return;
    const now = this.now();
    this.dispatch({ type: "tick", now });
    this.checkFrame(now);
  }

  private syncFrame(): void {
    if (!this.frame || !this.game) return;
    const running = this.meter ? isRunning(this.meter) : false;
    if (running === this.postedRunning) return;
    this.postedRunning = running;
    if (running) this.lastFrameAt = this.now(); // grace period after a pause
    const reason = this.meter ? (primaryReason(this.meter) ?? "paused") : "loading";
    this.post(running ? { proto: SHIM_PROTOCOL, type: "resume" } : { proto: SHIM_PROTOCOL, type: "pause", reason });
    if (running) void this.refreshPlayToken(); // no tokens are fetched while paused
  }

  private post(msg: ParentToGame): void {
    if (!this.frame || !this.game || !this.frameDocLoaded) return;
    try {
      this.frame.postMessage(msg, this.game.gameOrigin);
    } catch {
      /* frame navigating */
    }
  }

  private checkFrame(now: number): void {
    const m = this.meter;
    if (!m) return;
    if (!this.gameReady) {
      if (this.frameAttachedAt !== null && !this.loadFailed && now - this.frameAttachedAt > READY_TIMEOUT_MS) {
        this.loadFailed = true;
        this.gameError = "The game didn't finish loading.";
        this.dispatch({ type: "game-unresponsive", unresponsive: true, now });
      }
      return;
    }
    // A hidden tab gets no frames (also for owners, whose meter ignores visibility); paused games keep
    // posting them, but other pause reasons already explain any gap.
    const others = m.reasons.filter((r) => r !== "unresponsive");
    if (this.host.isHidden() || others.length > 0) {
      this.lastFrameAt = now;
      return;
    }
    if (!m.reasons.includes("unresponsive") && now - this.lastFrameAt > UNRESPONSIVE_AFTER_MS) {
      this.gameError = "No frames from the game for 10 seconds.";
      this.dispatch({ type: "game-unresponsive", unresponsive: true, now });
    }
  }

  // ---------- the game frame ----------

  /** Called with the iframe's contentWindow as soon as the element exists. */
  attachFrame(win: (FrameTarget & object) | null): void {
    this.frame = win;
    this.frameWindow = win;
    this.frameDocLoaded = false;
    this.postedRunning = null;
    this.postedToken = null;
    if (!win) return;
    this.frameAttachedAt = this.now();
    this.syncFrame();
  }

  /** The iframe finished loading a document: greet the shim with our origin. */
  frameLoaded(parentOrigin: string): void {
    this.frameDocLoaded = true;
    this.post({ proto: SHIM_PROTOCOL, type: "hello", parentOrigin });
    this.postedRunning = null;
    this.syncFrame();
  }

  /** The player reloaded the game frame. */
  frameReloaded(): void {
    this.gameReady = false;
    this.loadFailed = false;
    this.gameError = null;
    this.errorTimes = [];
    this.frameAttachedAt = this.now();
    if (this.meter && !this.meter.reasons.includes("not-ready")) this.meter = { ...this.meter, reasons: [...this.meter.reasons, "not-ready"] };
    this.dispatch({ type: "game-unresponsive", unresponsive: false, now: this.now() });
  }

  /** Every message from the window: only the game's own origin and frame are listened to. */
  receive(origin: string, source: unknown, data: unknown): void {
    if (!this.game || origin !== this.game.gameOrigin) return;
    if (this.frameWindow !== null && source !== this.frameWindow) return;
    const msg = parseGameMessage(data);
    if (!msg) return;
    const now = this.now();
    switch (msg.type) {
      case "ready":
        this.gameReady = true;
        this.loadFailed = false;
        this.gameError = null;
        this.lastFrameAt = now;
        this.postedRunning = null;
        this.dispatch({ type: "game-ready", now });
        if (this.meter?.reasons.includes("unresponsive")) this.dispatch({ type: "game-unresponsive", unresponsive: false, now });
        this.syncFrame();
        // A reloaded frame starts without a token: hand it the current one.
        this.postedToken = null;
        if (this.playToken) this.setPlayToken(this.playToken);
        break;
      case "input":
        this.dispatch({ type: "input", now });
        break;
      case "frame":
        this.lastFrameAt = now;
        if (this.meter?.reasons.includes("unresponsive") && this.gameReady) {
          this.gameError = null;
          this.dispatch({ type: "game-unresponsive", unresponsive: false, now });
        }
        break;
      case "error":
        this.errorTimes = [...this.errorTimes.filter((t) => now - t < 30_000), now];
        if (this.errorTimes.length >= 3) {
          this.gameError = msg.message;
          this.dispatch({ type: "game-unresponsive", unresponsive: true, now });
        }
        break;
      case "level":
        this.level = msg.n;
        break;
      case "finished":
        break;
      case "play-token-request":
        if (!this.tokensWanted) {
          this.tokensWanted = true;
          void this.refreshPlayToken();
        } else if (this.playToken) this.post({ proto: SHIM_PROTOCOL, type: "play-token", token: this.playToken });
        break;
    }
  }

  // ---------- play tokens for the game's own server ----------

  private clearTokenTimer(): void {
    if (this.tokenTimer) clearTimeout(this.tokenTimer);
    this.tokenTimer = null;
  }

  private scheduleToken(ms: number): void {
    this.clearTokenTimer();
    this.tokenTimer = setTimeout(() => {
      this.tokenTimer = null;
      void this.refreshPlayToken();
    }, ms);
  }

  private setPlayToken(token: string | null): void {
    this.playToken = token;
    if (token === this.postedToken) return;
    this.postedToken = token;
    this.post({ proto: SHIM_PROTOCOL, type: "play-token", token });
  }

  /**
   * Fetches a fresh play token while the game runs and wants one: on request, on start, on resume, when a
   * minute is covered and every PLAY_TOKEN_REFRESH_MS. The server counts time under a token as play, so a
   * paused game gets none. Failures never touch the meter; the token just expires at the game server.
   */
  private async refreshPlayToken(): Promise<void> {
    const session = this.session;
    if (!this.tokensWanted || !session || this.sessionEnded || this.stopped || !this.meter || !isRunning(this.meter)) return;
    if (this.tokenFetching) {
      this.tokenAgain = true;
      return;
    }
    this.tokenFetching = true;
    this.clearTokenTimer();
    let next = PLAY_TOKEN_RETRY_MS;
    let r: PlayTokenResponse | null = null;
    try {
      r = await this.api.playToken(session.sessionId);
    } catch (e) {
      // Ended or taken over: the heartbeat renews the session or yields; this session's token is void.
      if (this.session === session && (sessionEnded(e) || isApiError(e, "device_conflict"))) {
        this.setPlayToken(null);
        next = -1;
      }
    } finally {
      this.tokenFetching = false;
    }
    if (this.session !== session || this.sessionEnded || this.stopped) return;
    if (r) {
      if (this.meter && r.activeMs > this.meter.activeMs) this.dispatch({ type: "server-active", activeMs: r.activeMs, now: this.now() });
      if (r.ok) {
        this.setPlayToken(r.token);
        next = Math.max(1_000, Math.min(PLAY_TOKEN_REFRESH_MS, r.claims.exp - r.claims.iat - 5_000));
      } else {
        this.setPlayToken(null);
        next = r.reason === "unavailable" ? PLAY_TOKEN_UNAVAILABLE_MS : PLAY_TOKEN_REFRESH_MS;
      }
    }
    if (this.tokenAgain) {
      this.tokenAgain = false;
      void this.refreshPlayToken();
    } else if (next >= 0) this.scheduleToken(next);
  }

  // ---------- wallet, network, stream ----------

  private onWallet(s: WalletStatus): void {
    const wasFunding = this.walletStatus.phase === "funding";
    this.walletStatus = s;
    // The player's deposit arrived while its card held the game paused: close it and play on.
    if (wasFunding && s.phase !== "funding" && this.depositOpen) {
      this.depositOpen = false;
      this.resume();
    }
    const ready = s.phase === "ready";
    if (ready !== this.walletReady) {
      this.walletReady = ready;
      this.dispatch({ type: "wallet", ready, now: this.now() });
      if (ready) void this.reconcileStored();
    }
    if (s.phase === "other-tab" && this.meter && !this.meter.reasons.includes("other-tab")) this.dispatch({ type: "other-tab", active: true, now: this.now() });
    this.updateLink();
    this.render();
  }

  private updateLink(): void {
    this.online = this.host.isOnline();
    const up = this.walletStatus.linkUp && this.online;
    if (up !== this.linkUp) {
      this.linkUp = up;
      this.dispatch({ type: "link", up, now: this.now() });
    }
    this.render();
  }

  private onStream(ev: StreamEvent): void {
    switch (ev.type) {
      case "minute-arrived": {
        this.arrivals.set(ev.paymentHash, ev.at);
        this.receipts = this.receipts.map((r) => (r.paymentHash === ev.paymentHash ? { ...r, arrivedAt: ev.at } : r));
        break;
      }
      case "budget":
        this.budget = ev.budget;
        if (this.meter?.blocker === "budget" && BigInt(ev.budget.spentToday) < BigInt(ev.budget.dailyLimit)) this.dispatch({ type: "unblock", blocker: "budget", now: this.now() });
        break;
      case "notice":
        this.onNotice(ev.notice.kind, ev.notice.message);
        break;
      case "owned":
        if (ev.slug === this.slug) this.forceOwned();
        break;
      case "takeover":
        void this.yieldToOtherTab("device");
        break;
    }
    this.render();
  }

  private onNotice(kind: "budget50" | "budget90" | "budget100" | "price_drop" | "owned", message: string): void {
    // Notices are player-wide and carry no game: they may only inform, never change this game's ownership.
    // Ownership comes from this game's meter, its slug-checked `owned` stream event or its server progress.
    if (kind === "owned") return;
    const titles: Record<string, string> = {
      budget50: "Half of today's budget is used",
      budget90: "90% of today's budget is used",
      budget100: "Today's budget is used",
      price_drop: "Price dropped",
    };
    this.pushNotice({ kind, title: titles[kind] ?? message, body: kind === "price_drop" ? message : `${this.budgetText()} a day. You can change it any time.` });
  }

  private budgetText(): string {
    return this.budget ? `Your budget is ${money(BigInt(this.budget.dailyLimit))}` : "Your budget is set";
  }

  private async heartbeat(): Promise<void> {
    const m = this.meter;
    const session = this.session;
    if (!m || !session || this.sessionEnded) return;
    try {
      const r = await this.api.heartbeat(session.sessionId, {
        activeMs: Math.round(m.activeMs),
        minute: currentMinute(m),
        lastInputAt: Math.round(m.lastInputAt),
        level: this.level,
        paused: m.reasons.slice(0, 16),
      });
      for (const n of r.notices) this.onNotice(n.kind, n.message);
      this.render();
    } catch (e) {
      // A late answer for a session this tab has since ended or replaced (hand-over, quit) means nothing.
      if (this.session !== session || this.sessionEnded) return;
      if (isApiError(e, "device_conflict")) void this.yieldToOtherTab("device");
      else if (sessionEnded(e)) void this.renewSession();
    }
  }

  // ---------- paying a minute ----------

  private async runPay(minute: number, attempt: number): Promise<void> {
    const run = ++this.payRun;
    const alive = () => run === this.payRun && !this.stopped && this.meter?.pending?.minute === minute;
    this.payment = { minute, attempt, phase: "waiting" };
    this.render();
    const delay = retryDelay(attempt);
    if (delay > 0) await sleep(delay);
    // A retry waits for a steady link, like the first attempt (fnn issue 1791).
    while (alive() && !(this.linkUp && this.now() - (this.meter?.link.since ?? 0) >= (this.cfg?.stableLinkMs ?? 0))) await sleep(500);
    if (!alive()) return;
    try {
      await this.payMinute(minute, attempt, alive);
    } catch (e) {
      if (!alive()) return;
      this.payment = null;
      this.dispatch({ type: "payment-failed", minute, failure: "retryable", now: this.now() });
      if (!(e instanceof OwndApiError)) console.warn("Ownd: paying a minute failed", e);
    }
  }

  private evidence(minute: number): Evidence {
    const m = this.meter as MeterState;
    return {
      v: 1,
      session: (this.session as StartSessionResponse).sessionId,
      game: this.slug,
      minute,
      active_s: Math.floor(m.activeMs / 1000),
      last_input_at: Math.max(0, Math.round(m.lastInputAt)),
      level: this.level,
      prev_payment_hash: this.prevHash,
    };
  }

  private async payMinute(minute: number, attempt: number, alive: () => boolean): Promise<void> {
    const session = this.session as StartSessionResponse;
    this.payment = { minute, attempt, phase: "requesting" };
    this.render();
    const evidence = this.evidence(minute);
    const canonical = canonicalEvidence(evidence);
    const signature = await this.wallet.signMessage(canonical);
    if (!alive()) return;

    let resp;
    try {
      resp = await this.api.requestMinute({ sessionId: session.sessionId, minute, evidence, signature });
    } catch (e) {
      if (alive()) this.onMinuteApiError(minute, e);
      return;
    }
    if (!alive()) return;

    if (resp.kind === "credit") {
      this.addRow({ minute, kind: "credit", paymentHash: null, total: "0", invoiceAmount: "0", fee: "0", status: "paid", arrivedAt: this.now(), createdAt: this.now(), route: "Crash make-good" });
      this.covered(minute, "credit");
      return;
    }
    if (resp.kind === "covered" || resp.status === "paid") {
      // Already paid (an earlier page life). Never pay again; if this node still has the payment in
      // flight, wait for its own Success before the ring moves.
      const hash = resp.paymentHash;
      let known: PaymentOutcome | null = null;
      if (hash) {
        known = await this.safeGetPayment(hash);
        while (known && (known.status === "Inflight" || known.status === "Created") && alive()) {
          await sleep(POLL_MS);
          known = (await this.safeGetPayment(hash)) ?? known;
        }
        this.prevHash = hash;
      }
      if (!alive()) return;
      // The drawer moves with the ring: the invoice carries the amounts, a bare `covered` needs the server's row.
      if (resp.kind === "invoice") this.addRow(this.paidRow(resp, known?.status === "Success" ? known.fee : null));
      else await this.refreshReceipts();
      if (alive()) this.covered(minute, "paid");
      return;
    }
    await this.payInvoice(resp, canonical, signature.signature, alive);
  }

  /** For polling only: a lookup that threw reads as "no news" (null). Never use it to decide a payment is unknown. */
  private async safeGetPayment(hash: string): Promise<PaymentOutcome | null> {
    const r = await this.lookup(hash);
    return r.ok ? r.outcome : null;
  }

  /**
   * Asks the node about a hash. `ok: false` means the lookup itself failed (a locked or still-starting
   * wallet answers "wallet is not started", a worker may time out): that says nothing about the payment.
   * Only `ok: true, outcome: null` from a running node means the node has no such payment.
   */
  private async lookup(hash: string): Promise<{ ok: true; outcome: PaymentOutcome | null } | { ok: false; error: unknown }> {
    try {
      return { ok: true, outcome: await this.wallet.getPayment(hash) };
    } catch (error) {
      return { ok: false, error };
    }
  }

  private async payInvoice(inv: MinuteInvoice, canonical: string, signature: string, alive: () => boolean): Promise<void> {
    const hash = inv.paymentHash;
    const minute = inv.minute;
    let outcome: PaymentOutcome | null = null;

    // Reconcile first: a stored or server-side in-flight hash is asked about, never paid again.
    const stored = this.store.get(hash);
    if (stored || inv.status !== "invoiced") {
      let known = await this.lookup(hash);
      // The node could not answer: never pay on a guess, and never call it a failed payment either; keep asking.
      while (!known.ok && alive()) {
        await sleep(POLL_MS);
        known = await this.lookup(hash);
      }
      if (!known.ok) return;
      outcome = known.outcome;
      if (outcome && outcome.status === "Failed") outcome = null; // a failed attempt may be retried on the same invoice
      else if (!outcome && stored && stored.state === "inflight") {
        // The node lost track of a payment we saw admitted: never guess, keep asking.
        outcome = { paymentHash: hash, status: "Inflight", fee: null, preimage: null, error: null };
      }
    }

    if (!outcome) {
      this.store.put({ paymentHash: hash, slug: this.slug, minute, sessionId: (this.session as StartSessionResponse).sessionId, invoice: inv.invoice, state: "sending", updatedAt: this.now() });
      this.sending.add(hash);
      this.dispatch({ type: "payment-started", minute, now: this.now() });
      this.payment = { minute, attempt: this.meter?.pending?.attempts ?? 1, phase: "paying" };
      this.render();
      try {
        try {
          outcome = await this.wallet.pay({
            invoice: inv.invoice,
            paymentHash: hash,
            customRecords: { [EVIDENCE_RECORD_KEY]: encodeEvidenceRecord(canonical, signature) },
            hopHints: inv.hopHints,
            maxFeeRate: inv.maxFeeRate,
          });
        } catch (e) {
          // A thrown send counts as "not submitted" only once the node confirms it has no such payment.
          const known = await this.lookup(hash);
          if (!known.ok || !known.outcome) {
            if (known.ok) this.store.remove(hash); // else the "sending" record stays and is asked about again
            if (alive()) this.fail(minute, e instanceof Error ? e.message : "send failed");
            return;
          }
          outcome = known.outcome;
        }
        if (outcome.status === "Inflight" || outcome.status === "Created") this.store.update(hash, "inflight", this.now());
      } finally {
        this.sending.delete(hash);
      }
      void this.report(hash, outcome);
    } else {
      this.dispatch({ type: "payment-started", minute, now: this.now() });
    }

    this.payment = { minute, attempt: this.meter?.pending?.attempts ?? 1, phase: "confirming" };
    this.render();
    while (outcome.status === "Inflight" || outcome.status === "Created") {
      await sleep(POLL_MS);
      if (this.stopped) return;
      const next = await this.safeGetPayment(hash);
      if (next) outcome = next;
    }

    if (outcome.status === "Success") {
      this.store.update(hash, "success", this.now());
      void this.report(hash, outcome);
      this.prevHash = hash;
      this.addRow(this.paidRow(inv, outcome.fee));
      if (alive()) this.covered(minute, "paid");
      else if (this.meter && this.meter.pending?.minute === minute) this.covered(minute, "paid");
      return;
    }

    // Failed: nothing was taken; the same invoice may be tried again.
    this.store.update(hash, "failed", this.now());
    void this.report(hash, outcome);
    if (alive()) this.fail(minute, outcome.error);
  }

  /** A paid minute's receipt row: the node's own fee when it reported one, and a total that always adds up. */
  private paidRow(inv: MinuteInvoice, nodeFee: bigint | null): ReceiptRow {
    const fee = nodeFee ?? BigInt(inv.expectedFee);
    return {
      minute: inv.minute,
      kind: "paid",
      paymentHash: inv.paymentHash,
      total: toDecimal(BigInt(inv.invoiceAmount) + fee),
      invoiceAmount: inv.invoiceAmount,
      fee: toDecimal(fee),
      status: "paid",
      arrivedAt: this.arrivals.get(inv.paymentHash) ?? null,
      createdAt: this.now(),
      route: DEFAULT_ROUTE,
    };
  }

  private covered(minute: number, kind: "paid" | "credit"): void {
    this.payment = null;
    this.dispatch({ type: "minute-covered", minute, kind, now: this.now() });
    void this.refreshPlayToken(); // the game server sees the longer cover at once
  }

  private fail(minute: number, error: string | null): void {
    this.payment = null;
    const kind = classifyFailure(error);
    this.dispatch({ type: "payment-failed", minute, failure: kind, now: this.now() });
  }

  private onMinuteApiError(minute: number, e: unknown): void {
    this.payment = null;
    const now = this.now();
    if (!isApiError(e)) return this.dispatch({ type: "payment-failed", minute, failure: "retryable", now });
    switch (e.code) {
      case "budget_exhausted":
        void this.api
          .me()
          .then((me) => {
            this.budget = me.budget;
            this.render();
          })
          .catch(() => undefined);
        return this.dispatch({ type: "payment-failed", minute, failure: "budget", now });
      case "owned":
        return this.forceOwned();
      case "device_conflict":
        void this.yieldToOtherTab("device");
        return;
      case "watchtower_offline":
        // The node's watchtower link dropped (it never redials): restart the node, then the retry pays as usual.
        void this.wallet.reconnectWatchtower().catch((err: unknown) => console.warn("Ownd: reconnecting the watchtower link failed", err));
        return this.dispatch({ type: "payment-failed", minute, failure: "retryable", now });
      case "unauthorized":
        this.kv.remove(KEYS.playerToken);
        void this.ensurePlayer().catch(() => undefined);
        return this.dispatch({ type: "payment-failed", minute, failure: "retryable", now });
      case "invalid_request":
        if (sessionEnded(e)) {
          void this.renewSession();
          return;
        }
        this.pushNotice({ kind: "error", title: "Payment didn't go through - not charged", body: describeError(e) });
        return this.dispatch({ type: "payment-failed", minute, failure: "fatal", now });
      case "wrong_network":
      case "game_unavailable":
        this.pushNotice({ kind: "error", title: "Payment didn't go through - not charged", body: describeError(e) });
        return this.dispatch({ type: "payment-failed", minute, failure: "fatal", now });
      default:
        return this.dispatch({ type: "payment-failed", minute, failure: "retryable", now });
    }
  }

  private async report(hash: string, o: PaymentOutcome): Promise<void> {
    try {
      await this.api.minuteResult(hash, {
        status: o.status,
        fee: o.fee === null ? null : toDecimal(o.fee),
        preimage: o.preimage && /^0x[0-9a-f]{64}$/.test(o.preimage) ? o.preimage : null,
        error: o.error ? o.error.slice(0, 500) : null,
      });
    } catch {
      /* the backend's own confirmer polls the invoice; a lost report is not a lost payment */
    }
  }

  /**
   * Reports payments that settled while the page was away (reload, crash). Never pays.
   * Runs only with a session and a ready wallet: a locked or still-starting wallet has no node to ask.
   */
  private async reconcileStored(): Promise<void> {
    if (!this.session || !this.walletReady || this.stopped) return;
    if (this.reconciling) {
      this.reconcileAgain = true;
      return;
    }
    this.reconciling = true;
    try {
      do {
        this.reconcileAgain = false;
        this.store.prune(this.now());
        for (const rec of this.store.open(this.slug)) {
          if (this.sending.has(rec.paymentHash)) continue; // this page is sending it right now
          const known = await this.lookup(rec.paymentHash);
          if (!known.ok) continue; // the lookup failed: that says nothing about the payment
          const o = known.outcome;
          if (!o) {
            // A running node has no such payment: a "sending" record never reached it.
            if (rec.state === "sending" && !this.sending.has(rec.paymentHash)) this.store.remove(rec.paymentHash);
            continue;
          }
          if (o.status === "Success" || o.status === "Failed") {
            this.store.update(rec.paymentHash, o.status === "Success" ? "success" : "failed", this.now());
            await this.report(rec.paymentHash, o);
          } else if (rec.state === "sending") {
            this.store.update(rec.paymentHash, "inflight", this.now()); // the node admitted it
          }
        }
      } while (this.reconcileAgain && this.walletReady && !this.stopped);
    } finally {
      this.reconciling = false;
    }
  }

  private addRow(row: ReceiptRow): void {
    this.receipts = [...this.receipts.filter((r) => r.minute !== row.minute), row].sort((a, b) => a.minute - b.minute);
  }

  // ---------- ownership and licence ----------

  private wasCelebrated(): boolean {
    return readJson<string[]>(this.kv, KEYS.celebrated, []).includes(this.slug);
  }

  private onOwned(): void {
    this.payment = null;
    this.prompt = { open: false, busy: false, error: null };
    if (!this.wasCelebrated()) {
      this.celebration = true;
      writeJson(this.kv, KEYS.celebrated, [...readJson<string[]>(this.kv, KEYS.celebrated, []), this.slug]);
    }
    this.render();
  }

  private forceOwned(): void {
    if (!this.meter || !this.cfg || this.meter.owned) return;
    const keep = this.meter.reasons.filter((r) => r === "not-ready" || r === "other-tab");
    this.meter = { ...this.meter, owned: true, pending: null, blocker: null, reasons: keep, paidMinutes: Math.max(this.meter.paidMinutes, this.cfg.paidMinutesToOwn) };
    this.payRun += 1;
    this.onOwned();
    this.syncFrame();
    this.render();
  }

  dismissCelebration(): void {
    this.celebration = false;
    this.render();
  }

  async mintLicence(): Promise<void> {
    if (this.mint.step !== "idle" && this.mint.step !== "error") return;
    try {
      this.mint = { step: "preparing" };
      this.render();
      const prep = await this.api.prepareLicence(this.slug);
      this.mint = { step: "minting", depositCkb: prep.depositCkb };
      this.render();
      const minted = await this.wallet.mintLicence(prep.content);
      this.mint = { step: "confirming", txHash: minted.txHash };
      this.render();
      const conf = await this.api.confirmLicence(this.slug, { txHash: minted.txHash, sporeId: minted.sporeId });
      this.mint = { step: "done", txHash: conf.txHash, sporeId: conf.sporeId };
      this.licence = { sporeId: conf.sporeId, txHash: conf.txHash };
    } catch (e) {
      this.mint = { step: "error", message: describeError(e) };
    }
    this.render();
  }

  // ---------- player actions ----------

  async approve(budgetCents?: number): Promise<void> {
    if (this.prompt.busy) return;
    this.prompt = { ...this.prompt, busy: true, error: null };
    this.render();
    try {
      if (this.wallet.status().passkey === "none") {
        await this.wallet.registerPasskey();
        void this.savePasskeyRecord();
      }
      if (budgetCents !== undefined && this.budget && centsToShannons(budgetCents) !== BigInt(this.budget.dailyLimit)) await this.setBudget(budgetCents);
      this.prompt = { open: false, busy: false, error: null };
      this.dispatch({ type: "consent", now: this.now() });
    } catch (e) {
      this.prompt = { open: true, busy: false, error: e instanceof Error && /cancel|abort|not allowed/i.test(e.message) ? "The passkey was cancelled. Try again when you're ready." : describeError(e) };
      this.render();
    }
  }

  /**
   * The credential id, PRF salt and wrapped key backup go to the server: with the passkey they
   * restore a cleared browser ("Restore with passkey"); without it they are useless.
   */
  private async savePasskeyRecord(): Promise<void> {
    const rec = this.wallet.passkeyRecord();
    if (!rec) return;
    try {
      await this.api.recordPasskey({ credentialId: rec.credentialId, prfSalt: rec.prfSalt, encryptedBackup: rec.encryptedBackup });
      this.backupSaved = true;
    } catch {
      /* best effort: the passkey still protects the keys on this device */
    }
  }

  declineConsent(): void {
    this.promptDismissed = true;
    this.prompt = { open: false, busy: false, error: null };
    this.render();
  }

  openPrompt(): void {
    this.prompt = { open: true, busy: false, error: null };
    this.render();
  }

  async setBudget(cents: number): Promise<void> {
    const budget = await this.api.putBudget({ dailyLimit: toDecimal(centsToShannons(cents)) });
    this.budget = budget;
    this.notices = this.notices.filter((n) => !n.kind.startsWith("budget"));
    if (this.meter?.blocker === "budget" && BigInt(budget.spentToday) < BigInt(budget.dailyLimit)) this.dispatch({ type: "unblock", blocker: "budget", now: this.now() });
    this.render();
  }

  pause(): void {
    this.dispatch({ type: "user-pause", now: this.now() });
  }

  resume(): void {
    const now = this.now();
    this.dispatch({ type: "input", now });
    this.dispatch({ type: "user-resume", now });
  }

  async reportProblem(reason: string): Promise<void> {
    this.dispatch({ type: "report", now: this.now() });
    try {
      await this.api.report({ slug: this.slug, sessionId: this.session?.sessionId ?? null, reason });
      this.pushNotice({ kind: "report", title: "Thanks for the report", body: "Billing is paused while we look into it." });
    } catch (e) {
      this.pushNotice({ kind: "error", title: "The report didn't send", body: describeError(e) });
    }
  }

  async quit(): Promise<void> {
    if (!this.session || this.ending || this.sessionEnded) return;
    this.ending = true;
    this.render();
    const activeMs = Math.round(this.meter?.activeMs ?? 0);
    this.stopSession();
    // A minute still in flight may succeed after this (the server counts it and the ring fills), but
    // the meter stays paused, so the game never resumes behind the receipt.
    this.postedRunning = false;
    this.dispatch({ type: "user-pause", now: this.now() });
    this.post({ proto: SHIM_PROTOCOL, type: "pause", reason: "quit" });
    try {
      const r = await this.api.endSession(this.session.sessionId, { reason: "quit", activeMs });
      this.receipt = r.receipt;
    } catch {
      this.receipt = this.localReceipt(activeMs);
    }
    this.sessionEnded = true;
    this.ending = false;
    this.stage = "ended";
    this.render();
  }

  private localReceipt(activeMs: number): SessionReceipt {
    const session = this.session as StartSessionResponse;
    const own = this.snapshot.ownership;
    const mine = this.receipts.filter((r) => r.kind === "paid" && r.status === "paid" && r.createdAt >= this.sessionStartedAt);
    const paid = mine.reduce((s, r) => s + BigInt(r.total), 0n);
    const fee = mine.reduce((s, r) => s + BigInt(r.fee), 0n);
    return {
      sessionId: session.sessionId,
      slug: this.slug,
      minutesPlayed: Math.max(0, activeMs - session.progress.activeMs) / session.meter.minuteMs,
      paidMinutes: Math.max(0, (this.meter?.paidMinutes ?? 0) - session.progress.paidMinutes),
      paidShannons: toDecimal(paid),
      feeShannons: toDecimal(fee),
      percentOwned: own?.percent ?? 0,
      priceShannons: toDecimal(this.plan?.priceShannons ?? 0n),
    };
  }

  /** Plays again after the session receipt. */
  async playAgain(): Promise<void> {
    this.session = null;
    this.meter = null;
    this.stage = "loading";
    this.render();
    try {
      await this.boot();
    } catch (e) {
      this.fatal(e);
    }
  }

  async submitExit(answers: { stress: number | null; fairCentsPerMinute: number | null; comment: string | null }): Promise<void> {
    await this.api.exit({ slug: this.slug, arm: this.arm ?? "A", sessionId: this.receipt?.sessionId ?? this.session?.sessionId ?? null, ...answers });
  }

  // ---------- tabs and devices ----------

  /** This tab gives the wallet to another tab (or another device took the session). */
  async yieldToOtherTab(kind: "moved" | "device"): Promise<void> {
    if (this.otherTab === kind) return;
    if (this.meter) this.dispatch({ type: "other-tab", active: true, now: this.now() });
    if (this.session && !this.sessionEnded) {
      this.sessionEnded = true;
      this.api.endSessionBeacon(this.session.sessionId, { reason: "quit", activeMs: Math.round(this.meter?.activeMs ?? 0) });
    }
    this.stopSession();
    this.postedRunning = null;
    this.post({ proto: SHIM_PROTOCOL, type: "pause", reason: "other-tab" });
    this.otherTab = kind;
    this.stage = "other-tab";
    this.render();
    try {
      await this.wallet.stop();
    } finally {
      if (kind === "moved") this.tabs.release();
    }
  }

  /** "Play here instead": take the wallet back from the other tab or device. */
  async takeOver(): Promise<void> {
    if (this.takingOver) return;
    this.takingOver = true;
    this.render();
    try {
      await this.tabs.takeOver();
      this.session = null;
      this.meter = null;
      this.walletReady = false;
      this.linkUp = false;
      this.stage = "loading";
      this.otherTab = "none";
      this.stopped = false;
      this.render();
      await this.boot(true);
    } catch (e) {
      this.fatal(e);
    } finally {
      this.takingOver = false;
      this.render();
    }
  }

  private onPageHide(): void {
    if (this.session && !this.sessionEnded) {
      this.sessionEnded = true;
      this.api.endSessionBeacon(this.session.sessionId, { reason: "quit", activeMs: Math.round(this.meter?.activeMs ?? 0) });
    }
  }

  // ---------- notices and funnel ----------

  private pushNotice(n: Omit<Notice, "id">): void {
    const dedupe = n.kind === "budget50" || n.kind === "budget90" || n.kind === "budget100" || n.kind === "crash" || n.kind === "price_drop";
    if (dedupe && this.notices.some((x) => x.kind === n.kind)) return;
    // A higher budget notice replaces a lower one.
    const replaced: NoticeKind[] = n.kind === "budget90" ? ["budget50"] : n.kind === "budget100" ? ["budget50", "budget90"] : [];
    this.notices = [...this.notices.filter((x) => !replaced.includes(x.kind)), { ...n, id: `n${++this.noticeSeq}` }];
    this.render();
  }

  dismissNotice(id: string): void {
    this.notices = this.notices.filter((n) => n.id !== id);
    this.render();
  }

  // ---------- view ----------

  private displayReason(): PauseReason | null {
    const m = this.meter;
    if (!m) return null;
    const r = primaryReason(m);
    if (r === "awaiting-payment" && !this.linkUp) return "connection";
    return r;
  }

  private statusLine(reason: PauseReason | null, inFree: boolean, freeLeft: number): string {
    const game = this.game;
    const m = this.meter;
    if (this.stage === "ended") return "Session ended - your progress is saved";
    if (this.stage === "other-tab") return PAUSE_COPY["other-tab"].title;
    if (this.stage === "adult-gate") return "Ownd is for adults";
    if (this.stage === "error") return "The game couldn't start";
    if (this.stage === "loading" || !game || !m) return "Loading...";
    if (m.owned) return "Owned - no meter, play as long as you like";
    if (reason && reason !== "not-ready") return PAUSE_COPY[reason].title;
    if (this.walletStatus.phase === "error" && inFree) return "Free minutes - the wallet hit a problem";
    if (this.walletStatus.phase === "locked") return "Wallet locked - unlock it with your passkey";
    if (this.walletStatus.phase === "funding" && this.network?.deposit && inFree) return `Free for ${plural(Math.max(1, freeLeft), "more minute")} - add CKB to keep playing after`;
    if (inFree) return this.walletReady ? `Wallet ready - ${plural(Math.max(1, freeLeft), "free minute")} left` : `Free for ${game.freeMinutes} minutes - setting up your wallet`;
    if (this.payment?.phase === "paying" || this.payment?.phase === "confirming") return "Paying for the next minute...";
    return `Paying as you go - ${rateText(BigInt(game.rateShannons))} a minute, never more than ${priceShort(this.plan?.priceShannons ?? 0n)}`;
  }

  private buildView(): PlayView {
    const m = this.meter;
    const plan = this.plan;
    const minuteMs = this.cfg?.minuteMs ?? 60_000;
    const activeMs = m?.activeMs ?? 0;
    const own = plan && m ? ownership(plan, activeMs, minuteMs, m.paidMinutes) : null;
    const free = this.game?.freeMinutes ?? 10;
    const inFree = activeMs < free * minuteMs;
    const freeLeft = Math.ceil(free - activeMs / minuteMs);
    const reason = this.displayReason();
    return {
      stage: this.stage,
      game: this.game,
      arm: this.arm,
      plan,
      sessionId: this.session?.sessionId ?? null,
      minuteMs,
      activeMs,
      running: m ? isRunning(m) : false,
      reason,
      reasons: m?.reasons ?? [],
      owned: m?.owned ?? false,
      ownership: own,
      paidMinutes: m?.paidMinutes ?? 0,
      inFreeMinutes: inFree,
      freeMinutesLeft: Math.max(0, freeLeft),
      statusLine: this.statusLine(reason, inFree, freeLeft),
      wallet: this.walletStatus,
      linkUp: this.linkUp,
      online: this.online,
      budget: this.budget,
      receipts: this.receipts,
      notices: this.notices,
      consent: m?.consent ?? false,
      prompt: this.prompt,
      celebration: this.celebration,
      mint: this.mint,
      licence: this.licence,
      otherTab: this.otherTab,
      takingOver: this.takingOver,
      receipt: this.receipt,
      ending: this.ending,
      error: this.error,
      payment: this.payment,
      gameError: this.gameError,
      needsUnlock: this.walletStatus.phase === "locked",
      unlock: this.unlock,
      deposit: this.depositView(inFree),
    };
  }

  // ---------- test hooks ----------

  /** Internal meter state (tests). */
  meterState(): MeterState | null {
    return this.meter;
  }
}
