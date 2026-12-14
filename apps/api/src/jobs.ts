/**
 * In-process background jobs with a start/stop lifecycle. Each job is also callable once (tests).
 * A job never overlaps itself; errors are logged and the next tick tries again.
 */
import { and, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { Ctx } from "./context";
import * as s from "./db/schema";
import { NodeRpcError } from "./gateways/fiber";
import { checkBudgetNotices } from "./services/budget";
import { confirmLicences } from "./services/licences";
import { DEAD_AFTER_EXPIRY_MS, setInvoiceStatus, targetOf } from "./services/minutes";
import { monitorChannels } from "./services/monitor";
import { reconcilePayouts } from "./services/payouts";
import { classifySilent, closeSession, grantCrashCredit, isSilentCrash } from "./services/sessions";
import { settle } from "./services/settle";
import { acceptPlayerChannels } from "./services/channels";
import { trackRecoveries } from "./services/recovery";
import { confirmForwards, forwardSettlements } from "./services/settlements";
import { confirmSponsorGrants } from "./services/sponsor";
import { utcDay } from "./lib/util";
import type { InvoiceRow } from "./services/plan";

/** A `creating` row this old belongs to a crashed request. */
const STALE_CREATING_MS = 5 * 60_000;

export const JOB_INTERVALS_MS = {
  sessionMeter: 5_000,
  minuteConfirmer: 1_000,
  budgetNotices: 5_000,
  licenceConfirmer: 10_000,
  payouts: 5 * 60_000,
  channelMonitor: 30_000,
  sponsorConfirmer: 15_000,
  housekeeping: 10 * 60_000,
  settlementForwarder: 60_000,
  channelAcceptor: 2_000,
} as const;

export type JobName = keyof typeof JOB_INTERVALS_MS;

export class Jobs {
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly running = new Set<JobName>();

  constructor(private readonly ctx: Ctx) {}

  start(): void {
    for (const name of Object.keys(JOB_INTERVALS_MS) as JobName[]) {
      const t = setInterval(() => void this.run(name), JOB_INTERVALS_MS[name]);
      t.unref();
      this.timers.push(t);
    }
  }

  stop(): void {
    for (const t of this.timers.splice(0)) clearInterval(t);
  }

  /** Runs a job once unless it is already running. */
  async run(name: JobName): Promise<void> {
    if (this.running.has(name)) return;
    this.running.add(name);
    try {
      await this.impl(name)();
    } catch (err) {
      this.ctx.log.error({ job: name, err: (err as Error).message }, "job failed");
    } finally {
      this.running.delete(name);
    }
  }

  private impl(name: JobName): () => Promise<unknown> {
    switch (name) {
      case "sessionMeter":
        return () => meterSessions(this.ctx);
      case "minuteConfirmer":
        return () => confirmMinutes(this.ctx);
      case "budgetNotices":
        return () => sweepBudgetNotices(this.ctx);
      case "licenceConfirmer":
        return () => confirmLicences(this.ctx);
      case "payouts":
        return () => reconcilePayouts(this.ctx);
      case "channelMonitor":
        return () => monitorChannels(this.ctx);
      case "sponsorConfirmer":
        return () => confirmSponsorGrants(this.ctx);
      case "housekeeping":
        return () => housekeeping(this.ctx);
      case "channelAcceptor":
        return () => acceptPlayerChannels(this.ctx);
      case "settlementForwarder":
        return async () => {
          await trackRecoveries(this.ctx);
          await forwardSettlements(this.ctx);
          await confirmForwards(this.ctx);
        };
    }
  }
}

/** Closes sessions silent for SESSION_SILENCE_MS and classifies them as quit, idle or crash. */
export async function meterSessions(ctx: Ctx): Promise<number> {
  const cutoff = new Date(ctx.clock.now() - ctx.config.sessionSilenceMs);
  const silent = await ctx.db
    .select({ session: s.sessions, idleTimeoutS: s.games.idleTimeoutS })
    .from(s.sessions)
    .innerJoin(s.games, eq(s.games.id, s.sessions.gameId))
    .where(and(isNull(s.sessions.endedAt), lt(s.sessions.lastHeartbeatAt, cutoff)));
  for (const { session, idleTimeoutS } of silent) {
    let reason: "idle" | "crash" | "quit" = "quit";
    if (classifySilent(session, idleTimeoutS * 1000) === "idle") reason = "idle";
    else if (await isSilentCrash(ctx, session)) reason = "crash";
    const closed = await closeSession(ctx, session, reason, null);
    if (closed && reason === "crash") {
      const granted = await grantCrashCredit(ctx, session);
      ctx.log.info({ sessionId: session.id, minute: session.lastMinute, granted }, "session crashed in a paid minute");
    }
  }
  return silent.length;
}

/** Wait before the next read of an invoice after `failures` consecutive failed reads: 2 s doubling to 10 min. */
export function pollBackoffMs(failures: number): number {
  return Math.min(10 * 60_000, 1000 * 2 ** Math.min(Math.max(failures, 1), 10));
}

/**
 * Polls invoices still in flight, paid ones not yet confirmed by their node, and `unknown` ones (past
 * expiry on a node that could not be read). Nothing is ever assumed expired: an unreadable invoice is
 * retried with backoff until its node answers.
 */
export async function confirmMinutes(ctx: Ctx): Promise<number> {
  const now = new Date(ctx.clock.now());
  const rows = await ctx.db
    .select()
    .from(s.invoices)
    .where(
      and(
        or(isNull(s.invoices.nextPollAt), lte(s.invoices.nextPollAt, now)),
        or(inArray(s.invoices.status, [...POLLED]), and(eq(s.invoices.status, "paid"), isNull(s.invoices.arrivedAt))),
      ),
    )
    .orderBy(sql`${s.invoices.nextPollAt} nulls first`, s.invoices.createdAt)
    .limit(500);
  const chunk = 16;
  for (let i = 0; i < rows.length; i += chunk) {
    await Promise.all(rows.slice(i, i + chunk).map((inv) => confirmOne(ctx, inv).catch((err) => ctx.log.warn({ err: (err as Error).message, paymentHash: inv.paymentHash }, "confirm failed"))));
  }
  return rows.length;
}

const POLLED = ["creating", "invoiced", "inflight", "failed", "abandoned", "unknown"] as const;

async function noteReadFailure(ctx: Ctx, inv: InvoiceRow): Promise<void> {
  const now = ctx.clock.now();
  // A live invoice past expiry on a node that cannot be read stops being handed out, but is never
  // assumed unpaid: it becomes `unknown` and keeps being polled.
  if ((s.LIVE_INVOICE_STATUSES as readonly string[]).includes(inv.status) && now > inv.expiresAt.getTime() + DEAD_AFTER_EXPIRY_MS)
    await ctx.locks.run(`minute:${inv.playerId}:${inv.gameId}`, async () => {
      const [fresh] = await ctx.db.select().from(s.invoices).where(eq(s.invoices.paymentHash, inv.paymentHash));
      if (fresh && fresh.status === inv.status) await setInvoiceStatus(ctx, fresh, "unknown", "node unreachable after expiry");
    });
  const failures = inv.pollFailures + 1;
  await ctx.db
    .update(s.invoices)
    .set({ pollFailures: failures, nextPollAt: new Date(now + pollBackoffMs(failures)) })
    .where(eq(s.invoices.paymentHash, inv.paymentHash));
}

async function noteReadOk(ctx: Ctx, inv: InvoiceRow): Promise<void> {
  if (inv.pollFailures > 0 || inv.nextPollAt)
    await ctx.db.update(s.invoices).set({ pollFailures: 0, nextPollAt: null }).where(eq(s.invoices.paymentHash, inv.paymentHash));
}

async function confirmOne(ctx: Ctx, inv: InvoiceRow): Promise<void> {
  const now = ctx.clock.now();
  if (inv.status === "creating") {
    if (now - inv.createdAt.getTime() < STALE_CREATING_MS) return;
    await ctx.locks.run(`minute:${inv.playerId}:${inv.gameId}`, async () => {
      const [fresh] = await ctx.db.select().from(s.invoices).where(eq(s.invoices.paymentHash, inv.paymentHash));
      if (fresh?.status === "creating") await setInvoiceStatus(ctx, fresh, "abandoned", "creation did not complete");
    });
    return;
  }
  const target = await targetOf(ctx, inv);
  if (inv.status === "abandoned") {
    try {
      await ctx.fiber.cancelInvoice(target, inv.paymentHash);
      await setInvoiceStatus(ctx, inv, "cancelled");
    } catch (err) {
      if (!(err instanceof NodeRpcError)) return noteReadFailure(ctx, inv);
      const view = await ctx.fiber.getInvoice(target, inv.paymentHash).catch(() => undefined);
      if (view?.status === "Paid") await settle(ctx, inv.paymentHash, "node");
      else if (view === null || view?.status === "Cancelled") await setInvoiceStatus(ctx, inv, "cancelled");
    }
    return;
  }
  let view;
  try {
    view = await ctx.fiber.getInvoice(target, inv.paymentHash);
  } catch {
    return noteReadFailure(ctx, inv);
  }
  await noteReadOk(ctx, inv);
  if (!view) {
    if (inv.status === "unknown") await setInvoiceStatus(ctx, inv, "cancelled", "unknown to its node");
    return;
  }
  switch (view.status) {
    case "Paid":
      await settle(ctx, inv.paymentHash, "node");
      return;
    case "Cancelled":
      if (inv.status !== "paid") await setInvoiceStatus(ctx, inv, "cancelled");
      return;
    case "Expired":
      if (inv.status !== "paid") await setInvoiceStatus(ctx, inv, "expired");
      return;
    case "Open":
      if (inv.status === "unknown") {
        // It is no longer handed out, so nobody should pay it: cancel it now that the node answers.
        await ctx.fiber
          .cancelInvoice(target, inv.paymentHash)
          .then(() => setInvoiceStatus(ctx, inv, "cancelled", "replaced while its node was unreachable"))
          .catch(() => undefined);
        return;
      }
      if (inv.status === "invoiced" || inv.status === "failed") await cancelIfSessionEnded(ctx, inv);
      return;
    default:
      return;
  }
}

/**
 * Nobody is paying an open invoice whose session ended: cancel it after a grace period, never while
 * Inflight. Under the minute lock, with the invoice and its (current) session re-read, because a
 * reload or takeover may have handed the invoice to a new session meanwhile.
 */
async function cancelIfSessionEnded(ctx: Ctx, inv: InvoiceRow): Promise<void> {
  await ctx.locks.run(`minute:${inv.playerId}:${inv.gameId}`, async () => {
    const [fresh] = await ctx.db.select().from(s.invoices).where(eq(s.invoices.paymentHash, inv.paymentHash));
    if (!fresh || (fresh.status !== "invoiced" && fresh.status !== "failed")) return;
    const [session] = await ctx.db.select({ endedAt: s.sessions.endedAt }).from(s.sessions).where(eq(s.sessions.id, fresh.sessionId));
    const endedAt = session?.endedAt?.getTime();
    if (endedAt === undefined || ctx.clock.now() - endedAt <= ctx.config.invoiceCancelGraceMs) return;
    try {
      await ctx.fiber.cancelInvoice(await targetOf(ctx, fresh), fresh.paymentHash);
      await setInvoiceStatus(ctx, fresh, "cancelled", "session ended");
    } catch {
      // Next tick re-reads the status.
    }
  });
}

/** Removes used or expired sign-in nonces and expired tokens. */
export async function housekeeping(ctx: Ctx): Promise<{ nonces: number; tokens: number }> {
  const now = new Date(ctx.clock.now());
  const nonces = await ctx.db.delete(s.authNonces).where(lt(s.authNonces.expiresAt, now)).returning({ n: s.authNonces.nonce });
  const players = await ctx.db.delete(s.playerTokens).where(lt(s.playerTokens.expiresAt, now)).returning({ h: s.playerTokens.tokenHash });
  const devs = await ctx.db.delete(s.developerTokens).where(lt(s.developerTokens.expiresAt, now)).returning({ h: s.developerTokens.tokenHash });
  return { nonces: nonces.length, tokens: players.length + devs.length };
}

/** Safety net for budget notices (settle raises them immediately as well). */
export async function sweepBudgetNotices(ctx: Ctx): Promise<number> {
  const day = utcDay(ctx.clock.now());
  const rows = await ctx.db
    .select({ playerId: s.budgets.playerId })
    .from(s.budgets)
    .innerJoin(s.players, eq(s.players.id, s.budgets.playerId))
    .where(
      and(
        eq(s.budgets.day, day),
        or(
          and(eq(s.budgets.alerted50, false), sql`${s.budgets.spent} * 2 >= ${s.players.dailyBudget}`),
          and(eq(s.budgets.alerted90, false), sql`${s.budgets.spent} * 10 >= ${s.players.dailyBudget} * 9`),
          and(eq(s.budgets.alerted100, false), sql`${s.budgets.spent} >= ${s.players.dailyBudget}`),
        ),
      ),
    );
  for (const r of rows) await checkBudgetNotices(ctx, r.playerId);
  return rows.length;
}
