/**
 * The minute engine, as a pure reducer so every rule is unit tested with a fake clock.
 *
 * Play time is counted in active milliseconds across sessions. Minute i (0-based) is playable when it is
 * covered: the first F minutes are free, then each paid or crash-credit minute covers one more.
 * The next minute is paid ahead, at `payAheadMs` into the last covered minute. If it is not covered by
 * the boundary, play pauses exactly at the boundary, so a player never plays an unpaid second.
 *
 * Billing pause reasons (consent, wallet-setup, connection, budget, wallet-low, payment-failed,
 * awaiting-payment) are recomputed on every step from state; the other reasons come from events.
 */

export type PauseReason =
  | "not-ready"
  | "hidden"
  | "idle"
  | "user"
  | "consent"
  | "wallet-setup"
  | "awaiting-payment"
  | "connection"
  | "payment-failed"
  | "budget"
  | "wallet-low"
  | "other-tab"
  | "unresponsive"
  | "reported";

const BILLING_REASONS: readonly PauseReason[] = [
  "consent",
  "wallet-setup",
  "awaiting-payment",
  "connection",
  "payment-failed",
  "budget",
  "wallet-low",
];

const HOLD_BILLING: readonly PauseReason[] = ["not-ready", "hidden", "unresponsive", "reported", "other-tab"];

/** Most important first: the overlay shows the first reason present. */
export const REASON_PRIORITY: readonly PauseReason[] = [
  "other-tab",
  "unresponsive",
  "reported",
  "consent",
  "budget",
  "wallet-low",
  "payment-failed",
  "connection",
  "wallet-setup",
  "awaiting-payment",
  "not-ready",
  "hidden",
  "idle",
  "user",
];

export type Blocker = "budget" | "wallet-low" | "payment-failed";

export interface MeterConfig {
  minuteMs: number;
  freeMinutes: number;
  /** Paid minutes needed to own the game (N = M - F). */
  paidMinutesToOwn: number;
  idleTimeoutMs: number;
  /** Offset inside the last covered minute at which the next minute is requested and paid. */
  payAheadMs: number;
  /** A payment starts only after the link to the hub has been up this long (fnn issue 1791). */
  stableLinkMs: number;
  /** Attempts on one invoice before giving up and pausing. */
  maxAttempts: number;
  /** Longer gaps between ticks (sleep, frozen tab) are not counted as play. */
  maxTickGapMs: number;
}

export function meterConfig(c: Pick<MeterConfig, "freeMinutes" | "paidMinutesToOwn"> & Partial<MeterConfig>): MeterConfig {
  const minuteMs = c.minuteMs ?? 60_000;
  return {
    minuteMs,
    freeMinutes: c.freeMinutes,
    paidMinutesToOwn: c.paidMinutesToOwn,
    idleTimeoutMs: c.idleTimeoutMs ?? 60_000,
    payAheadMs: c.payAheadMs ?? Math.round((minuteMs * 45) / 60),
    stableLinkMs: c.stableLinkMs ?? 5_000,
    maxAttempts: c.maxAttempts ?? 3,
    maxTickGapMs: c.maxTickGapMs ?? 5_000,
  };
}

export interface PendingPayment {
  minute: number;
  attempts: number;
  inflight: boolean;
}

export interface MeterState {
  cfg: MeterConfig;
  activeMs: number;
  paidMinutes: number;
  creditsUsed: number;
  consent: boolean;
  walletReady: boolean;
  link: { up: boolean; since: number };
  lastTickAt: number | null;
  lastInputAt: number;
  reasons: PauseReason[];
  blocker: Blocker | null;
  pending: PendingPayment | null;
  owned: boolean;
}

export interface MeterInit {
  activeMs?: number;
  paidMinutes?: number;
  creditsUsed?: number;
  consent?: boolean;
  walletReady?: boolean;
  linkUp?: boolean;
  now: number;
}

export type MeterEvent =
  | { type: "tick"; now: number }
  | { type: "input"; now: number }
  | { type: "visibility"; hidden: boolean; now: number }
  | { type: "link"; up: boolean; now: number }
  | { type: "wallet"; ready: boolean; now: number }
  | { type: "consent"; now: number }
  | { type: "game-ready"; now: number }
  | { type: "game-unresponsive"; unresponsive: boolean; now: number }
  | { type: "user-pause"; now: number }
  | { type: "user-resume"; now: number }
  | { type: "report"; now: number }
  | { type: "other-tab"; active: boolean; now: number }
  | { type: "payment-started"; minute: number; now: number }
  | { type: "minute-covered"; minute: number; kind: "paid" | "credit"; now: number }
  | { type: "payment-failed"; minute: number; failure: "retryable" | "fatal" | Blocker; now: number }
  | { type: "unblock"; blocker: Blocker; now: number }
  /** The server counts more play than this page (time under a play token counts there): catch up, never past what is covered. */
  | { type: "server-active"; activeMs: number; now: number };

export type MeterEffect = { type: "pay"; minute: number; attempt: number } | { type: "owned" };

export interface StepResult {
  state: MeterState;
  effects: MeterEffect[];
}

export function initMeter(cfg: MeterConfig, init: MeterInit): MeterState {
  const paidMinutes = init.paidMinutes ?? 0;
  const owned = paidMinutes >= cfg.paidMinutesToOwn;
  return {
    cfg,
    activeMs: init.activeMs ?? 0,
    paidMinutes,
    creditsUsed: init.creditsUsed ?? 0,
    consent: init.consent ?? false,
    walletReady: init.walletReady ?? false,
    link: { up: init.linkUp ?? false, since: init.now },
    lastTickAt: null,
    lastInputAt: init.now,
    reasons: owned ? [] : ["not-ready"],
    blocker: null,
    pending: null,
    owned,
  };
}

/** Number of minutes (from index 0) the player may play: free + paid + credits. */
export function coveredMinutes(s: MeterState): number {
  return s.cfg.freeMinutes + s.paidMinutes + s.creditsUsed;
}

export function currentMinute(s: MeterState): number {
  return Math.floor(s.activeMs / s.cfg.minuteMs);
}

export function isRunning(s: MeterState): boolean {
  return s.reasons.length === 0;
}

export function primaryReason(s: MeterState): PauseReason | null {
  return REASON_PRIORITY.find((r) => s.reasons.includes(r)) ?? null;
}

export function linkStable(s: MeterState, now: number): boolean {
  return s.link.up && now - s.link.since >= s.cfg.stableLinkMs;
}

function withReason(reasons: PauseReason[], r: PauseReason, on: boolean): PauseReason[] {
  const has = reasons.includes(r);
  if (on && !has) return [...reasons, r];
  if (!on && has) return reasons.filter((x) => x !== r);
  return reasons;
}

/** Recomputes billing reasons and starts the next payment when it is due. */
function evaluate(s: MeterState, now: number, effects: MeterEffect[]): MeterState {
  let reasons = s.reasons.filter((r) => !BILLING_REASONS.includes(r));
  if (s.owned) return { ...s, reasons };

  const covered = coveredMinutes(s);
  const boundary = covered * s.cfg.minuteMs;
  const atBoundary = s.activeMs >= boundary;
  const due = atBoundary || s.activeMs >= (covered - 1) * s.cfg.minuteMs + s.cfg.payAheadMs;
  if (!due) return { ...s, reasons };

  // No billing before the game is ready, while it is not visible or not responding, after a report, or
  // while another tab holds the meter: no new payment starts until those clear.
  const holdBilling = reasons.some((r) => HOLD_BILLING.includes(r));

  if (s.pending) {
    if (atBoundary) reasons = withReason(reasons, "awaiting-payment", true);
    return { ...s, reasons };
  }

  if (holdBilling) return { ...s, reasons };

  const next = covered;
  let blocking: PauseReason | null = null;
  if (next >= s.cfg.freeMinutes && !s.consent) blocking = "consent";
  else if (s.blocker) blocking = s.blocker;
  else if (!s.walletReady) blocking = "wallet-setup";
  else if (!linkStable(s, now)) blocking = "connection";

  if (blocking) {
    if (atBoundary) reasons = withReason(reasons, blocking, true);
    return { ...s, reasons };
  }

  effects.push({ type: "pay", minute: next, attempt: 1 });
  if (atBoundary) reasons = withReason(reasons, "awaiting-payment", true);
  return { ...s, reasons, pending: { minute: next, attempts: 1, inflight: false } };
}

export function step(s0: MeterState, ev: MeterEvent): StepResult {
  const effects: MeterEffect[] = [];
  let s: MeterState = s0;

  switch (ev.type) {
    case "tick": {
      // Count play up to the moment the idle timeout passes, then pause.
      const countUntil = s.owned ? ev.now : Math.min(ev.now, s.lastInputAt + s.cfg.idleTimeoutMs);
      const gap = s.lastTickAt === null ? 0 : Math.min(Math.max(countUntil - s.lastTickAt, 0), s.cfg.maxTickGapMs);
      if (isRunning(s) && gap > 0) {
        const limit = s.owned ? Number.POSITIVE_INFINITY : coveredMinutes(s) * s.cfg.minuteMs;
        s = { ...s, activeMs: Math.min(s.activeMs + gap, Math.max(limit, s.activeMs)) };
      }
      s = { ...s, lastTickAt: ev.now };
      if (!s.owned) {
        if (isRunning(s)) {
          if (ev.now - s.lastInputAt >= s.cfg.idleTimeoutMs) s = { ...s, reasons: withReason(s.reasons, "idle", true) };
        } else if (!s.reasons.includes("idle")) {
          // Idle time only counts while the game runs: during any other pause (the minute-10 prompt,
          // wallet setup, a payment, a hidden tab) the window slides, so play resumes with a full allowance.
          s = { ...s, lastInputAt: ev.now };
        }
      }
      break;
    }
    case "input":
      s = { ...s, lastInputAt: ev.now, reasons: withReason(s.reasons, "idle", false) };
      break;
    case "visibility":
      if (s.owned) break;
      s = { ...s, reasons: withReason(s.reasons, "hidden", ev.hidden) };
      if (!ev.hidden) s = { ...s, lastInputAt: ev.now, reasons: withReason(s.reasons, "idle", false) };
      break;
    case "link":
      if (ev.up !== s.link.up) s = { ...s, link: { up: ev.up, since: ev.now } };
      break;
    case "wallet":
      s = { ...s, walletReady: ev.ready };
      break;
    case "consent":
      s = { ...s, consent: true };
      break;
    case "game-ready":
      s = { ...s, reasons: withReason(s.reasons, "not-ready", false), lastInputAt: ev.now };
      break;
    case "game-unresponsive":
      s = { ...s, reasons: withReason(s.reasons, "unresponsive", ev.unresponsive) };
      break;
    case "user-pause":
      s = { ...s, reasons: withReason(s.reasons, "user", true) };
      break;
    case "user-resume":
      s = {
        ...s,
        lastInputAt: ev.now,
        blocker: s.blocker === "payment-failed" ? null : s.blocker,
        reasons: s.reasons.filter((r) => r !== "user" && r !== "reported" && r !== "idle"),
      };
      break;
    case "report":
      s = { ...s, reasons: withReason(s.reasons, "reported", true) };
      break;
    case "other-tab":
      s = { ...s, reasons: withReason(s.reasons, "other-tab", ev.active) };
      break;
    case "payment-started":
      if (s.pending?.minute === ev.minute) s = { ...s, pending: { ...s.pending, inflight: true } };
      break;
    case "minute-covered": {
      if (s.owned || ev.minute !== coveredMinutes(s)) break; // duplicate or out of order: idempotent no-op
      const paidMinutes = s.paidMinutes + (ev.kind === "paid" ? 1 : 0);
      const creditsUsed = s.creditsUsed + (ev.kind === "credit" ? 1 : 0);
      const owned = paidMinutes >= s.cfg.paidMinutesToOwn;
      s = {
        ...s,
        paidMinutes,
        creditsUsed,
        owned,
        pending: s.pending?.minute === ev.minute ? null : s.pending,
        blocker: s.blocker === "payment-failed" ? null : s.blocker,
      };
      if (owned) {
        s = { ...s, pending: null, blocker: null, reasons: s.reasons.filter((r) => r === "not-ready" || r === "other-tab") };
        effects.push({ type: "owned" });
      }
      break;
    }
    case "payment-failed": {
      if (!s.pending || s.pending.minute !== ev.minute) break;
      if (ev.failure === "retryable" && s.pending.attempts < s.cfg.maxAttempts) {
        const attempts = s.pending.attempts + 1;
        s = { ...s, pending: { minute: ev.minute, attempts, inflight: false } };
        effects.push({ type: "pay", minute: ev.minute, attempt: attempts });
      } else {
        const blocker: Blocker = ev.failure === "budget" || ev.failure === "wallet-low" ? ev.failure : "payment-failed";
        s = { ...s, pending: null, blocker };
      }
      break;
    }
    case "unblock":
      if (s.blocker === ev.blocker) s = { ...s, blocker: null };
      break;
    case "server-active": {
      const limit = s.owned ? Number.POSITIVE_INFINITY : coveredMinutes(s) * s.cfg.minuteMs;
      const target = Math.min(ev.activeMs, Math.max(limit, s.activeMs));
      if (Number.isFinite(target) && target > s.activeMs) s = { ...s, activeMs: target };
      break;
    }
  }

  s = evaluate(s, ev.now, effects);
  return { state: s, effects };
}
