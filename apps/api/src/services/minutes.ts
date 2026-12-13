/**
 * Minute engine on the server.
 * covered = free + paid + credits used. For the requested minute i:
 * - i < covered: `covered` (idempotent).
 * - i > covered: 409 not_due.
 * - i == covered: the live invoice for i if there is one (idempotency key player, game, minute);
 *   else a crash or report credit; else budget, evidence and a fresh invoice on the developer node
 *   (or the hub in fallback mode).
 * Requests for one (player, game) run one at a time; a partial unique index backs "one live invoice
 * per minute" in the database, and an invoice is replaced only after `cancel_invoice` succeeded.
 */
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  canonicalEvidence,
  evidenceHash,
  formatUsd,
  invoiceDescription,
  maxFeeRatePerThousand,
  splitCharge,
  toDecimal,
  toHex,
  type CccSignature,
  type Evidence,
  type HopHint,
  type MinuteInvoice,
  type MinuteResponse,
  type ReceiptRow,
} from "@ownd/core";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { NodeRpcError, NodeUnavailableError, paymentHashOf, type HubHint, type NodeTarget } from "../gateways/fiber";
import { ApiError, invalid, notFound } from "../lib/errors";
import { hex32 } from "../lib/util";
import { committedToday } from "./budget";
import { consumeCredit } from "./credits";
import { coveredMinutes, nextCharge, type DeveloperRow, type GameRow, type InvoiceRow, type PlayerRow, type ProgressRow, type SessionRow } from "./plan";
import { announceOwned, markOwned, settle } from "./settle";
import { relayLive } from "./watchtower";

/** An invoice with less time left than this is replaced rather than handed out again. */
export const RENEW_MARGIN_MS = 60_000;
/**
 * An unreachable node's invoice this long past expiry stops being handed out (status unknown) so the
 * minute can be invoiced again; it is still polled until its node answers.
 */
export const DEAD_AFTER_EXPIRY_MS = 60_000;
/** After a developer node failed, new minutes go to the hub for this long before the node is retried. */
export const OFFLINE_RECHECK_MS = 60_000;

type ContractStatus = MinuteInvoice["status"];

export function contractStatus(status: string): ContractStatus {
  switch (status) {
    case "creating":
    case "invoiced":
      return "invoiced";
    case "inflight":
    case "paid":
    case "failed":
      return status;
    default:
      return "cancelled";
  }
}

export function invoiceResponse(inv: InvoiceRow): MinuteInvoice {
  return {
    kind: "invoice",
    minute: inv.minuteIndex,
    paidIndex: inv.paidIndex,
    invoice: inv.invoiceAddress ?? "",
    paymentHash: inv.paymentHash,
    invoiceAmount: toDecimal(inv.invoiceAmount),
    expectedFee: toDecimal(inv.fee),
    total: toDecimal(inv.total),
    hopHints: inv.hopHints,
    maxFeeRate: inv.maxFeeRate,
    expiresAt: inv.expiresAt.getTime(),
    status: contractStatus(inv.status),
  };
}

/** Active time is whole seconds in the evidence, so compare in ms with a second of slack. */
export function plausibleActive(activeS: number, minute: number, minuteMs: number): boolean {
  const ms = activeS * 1000;
  const slack = 1000;
  return ms >= (minute - 1) * minuteMs - slack && ms <= minute * minuteMs + slack;
}

export function sessionEndedError(session: SessionRow): ApiError {
  return session.endReason === "takeover"
    ? new ApiError("device_conflict", "This game continued on another device.")
    : invalid("this session has ended; start a new one");
}

export async function targetOf(ctx: Ctx, inv: Pick<InvoiceRow, "route" | "nodeRpcUrl" | "developerId">): Promise<NodeTarget> {
  if (inv.route === "hub" || !inv.nodeRpcUrl) return { kind: "hub" };
  const [dev] = await ctx.db.select({ token: s.developers.nodeToken, url: s.developers.nodeRpcUrl }).from(s.developers).where(eq(s.developers.id, inv.developerId));
  return { kind: "dev", url: inv.nodeRpcUrl, token: dev?.url === inv.nodeRpcUrl ? dev.token : null };
}

/** Moves an invoice from `from` to `to` and mirrors the status on its minute row. */
export async function setInvoiceStatus(ctx: Ctx, inv: InvoiceRow, to: string, failure: string | null = null): Promise<boolean> {
  const at = new Date(ctx.clock.now());
  return ctx.db.transaction(async (tx) => {
    const rows = await tx
      .update(s.invoices)
      .set({ status: to, updatedAt: at, ...(failure !== null ? { failure } : {}) })
      .where(and(eq(s.invoices.paymentHash, inv.paymentHash), eq(s.invoices.status, inv.status)))
      .returning({ hash: s.invoices.paymentHash });
    if (rows.length === 0) return false;
    await tx
      .update(s.minutes)
      .set({ status: contractStatus(to), updatedAt: at })
      .where(and(eq(s.minutes.paymentHash, inv.paymentHash), sql`${s.minutes.status} <> 'paid'`));
    if (inv.route === "hub" && ["cancelled", "expired", "abandoned"].includes(to))
      await tx.update(s.payouts).set({ status: "void", updatedAt: at }).where(and(eq(s.payouts.paymentHash, inv.paymentHash), eq(s.payouts.status, "pending")));
    return true;
  });
}

type LiveOutcome = { kind: "keep"; invoice: InvoiceRow } | { kind: "paid" } | { kind: "retired" };

/** Cancels an invoice before it is replaced. Throws when that cannot be done safely. */
async function retire(ctx: Ctx, inv: InvoiceRow): Promise<LiveOutcome> {
  const target = await targetOf(ctx, inv);
  const now = ctx.clock.now();
  try {
    const status = await ctx.fiber.cancelInvoice(target, inv.paymentHash);
    if (status === "Paid") {
      await settle(ctx, inv.paymentHash, "node");
      return { kind: "paid" };
    }
    await setInvoiceStatus(ctx, inv, "cancelled");
    return { kind: "retired" };
  } catch (err) {
    if (err instanceof NodeRpcError) {
      let view: Awaited<ReturnType<Ctx["fiber"]["getInvoice"]>> | undefined;
      try {
        view = await ctx.fiber.getInvoice(target, inv.paymentHash);
      } catch {
        view = undefined;
      }
      if (view?.status === "Paid") {
        await settle(ctx, inv.paymentHash, "node");
        return { kind: "paid" };
      }
      if (view?.status === "Cancelled") {
        await setInvoiceStatus(ctx, inv, "cancelled");
        return { kind: "retired" };
      }
      if (view === null) {
        await setInvoiceStatus(ctx, inv, "abandoned", "unknown to its node");
        return { kind: "retired" };
      }
      throw new ApiError("minute_conflict", "The previous invoice for this minute could not be cancelled yet. Try again shortly.");
    }
    if (err instanceof NodeUnavailableError) {
      if (now > inv.expiresAt.getTime() + DEAD_AFTER_EXPIRY_MS) {
        // Never assume it expired unpaid: mark it unknown (no longer handed out) and keep polling it.
        // If it turns out paid after a replacement was paid too, settle() refunds the player in kind.
        await setInvoiceStatus(ctx, inv, "unknown", "node unreachable after expiry");
        return { kind: "retired" };
      }
      throw new ApiError(
        "developer_node_offline",
        `The previous invoice for this minute is still open on a node that cannot be reached; it can be replaced after ${new Date(inv.expiresAt.getTime() + DEAD_AFTER_EXPIRY_MS).toISOString()}.`,
      );
    }
    throw err;
  }
}

/** Best-effort cancel of a live invoice; the caller holds the minute lock (or accepts racing it). */
export async function retireQuietly(ctx: Ctx, inv: InvoiceRow): Promise<void> {
  const [fresh] = await ctx.db.select().from(s.invoices).where(eq(s.invoices.paymentHash, inv.paymentHash));
  if (!fresh || !(s.LIVE_INVOICE_STATUSES as readonly string[]).includes(fresh.status)) return;
  try {
    await retire(ctx, fresh);
  } catch (err) {
    ctx.log.warn({ err: (err as Error).message, paymentHash: inv.paymentHash }, "could not cancel a live invoice; it will not be handed out again");
  }
}

/** `remaining`: what is left under the player's cap; an invoice charging more is never handed out again. */
async function resolveLive(ctx: Ctx, inv: InvoiceRow, remaining: bigint): Promise<LiveOutcome> {
  if (inv.charge > remaining) {
    try {
      return await retire(ctx, inv);
    } catch (err) {
      if (err instanceof ApiError)
        throw new ApiError(err.code, "The price dropped below this minute's open invoice, which cannot be cancelled yet. You're not being charged; try again shortly.", err.status);
      throw err;
    }
  }
  const now = ctx.clock.now();
  if (inv.status === "creating") {
    // Left behind by a crash between the row insert and new_invoice (the minute lock is held now).
    const target = await targetOf(ctx, inv);
    let view: Awaited<ReturnType<Ctx["fiber"]["getInvoice"]>> | undefined;
    try {
      view = await ctx.fiber.getInvoice(target, inv.paymentHash);
    } catch {
      view = undefined;
    }
    if (!view) {
      // Never created, or created but its address never left this server: nobody can pay it.
      await setInvoiceStatus(ctx, inv, "abandoned", "creation did not complete");
      return { kind: "retired" };
    }
    if (view.status === "Paid") {
      await settle(ctx, inv.paymentHash, "node");
      return { kind: "paid" };
    }
    const [updated] = await ctx.db
      .update(s.invoices)
      .set({ status: "invoiced", invoiceAddress: view.invoiceAddress, updatedAt: new Date(now) })
      .where(and(eq(s.invoices.paymentHash, inv.paymentHash), eq(s.invoices.status, "creating")))
      .returning();
    if (updated && view.status === "Open" && now < updated.expiresAt.getTime() - RENEW_MARGIN_MS) return { kind: "keep", invoice: updated };
    return retire(ctx, updated ?? inv);
  }
  if ((inv.status === "invoiced" || inv.status === "inflight") && now < inv.expiresAt.getTime() - RENEW_MARGIN_MS) return { kind: "keep", invoice: inv };
  return retire(ctx, inv);
}

async function lastPaidHash(ctx: Ctx, playerId: string, gameId: string): Promise<string | null> {
  const [row] = await ctx.db
    .select({ hash: s.minutes.paymentHash })
    .from(s.minutes)
    .where(and(eq(s.minutes.playerId, playerId), eq(s.minutes.gameId, gameId), eq(s.minutes.kind, "paid"), eq(s.minutes.status, "paid")))
    .orderBy(desc(s.minutes.minuteIndex))
    .limit(1);
  return row?.hash ?? null;
}

async function verifyEvidence(
  ctx: Ctx,
  a: { player: PlayerRow; session: SessionRow; game: GameRow; minute: number; evidence: Evidence; signature: CccSignature },
): Promise<void> {
  const e = a.evidence;
  if (e.session !== a.session.id) throw invalid("evidence.session does not match the session");
  if (e.game !== a.game.slug) throw invalid("evidence.game must be the game's slug");
  if (e.minute !== a.minute) throw invalid("evidence.minute does not match the requested minute");
  if (!plausibleActive(e.active_s, a.minute, ctx.config.minuteMs)) throw invalid("evidence.active_s is not plausible for this minute");
  if (e.last_input_at > ctx.clock.now() + 5 * 60_000) throw invalid("evidence.last_input_at is in the future");
  const prev = await lastPaidHash(ctx, a.player.id, a.game.id);
  if (e.prev_payment_hash !== prev) throw invalid("evidence.prev_payment_hash must be the last paid minute's payment hash");
  if (a.signature.signType !== "CkbSecp256k1") throw invalid("evidence must be signed with the player's CKB key (CkbSecp256k1)");
  if (!(await ctx.chain.verifyMessage(canonicalEvidence(e), a.signature))) throw invalid("evidence signature does not verify");
  let signer: { lockHash: string };
  try {
    signer = await ctx.chain.signerLock(a.signature);
  } catch {
    throw invalid("evidence signature identity is not a secp256k1 public key");
  }
  if (signer.lockHash !== a.player.ckbLockHash) throw invalid("evidence was not signed by this player's key");
}

type Route = { route: "dev"; target: NodeTarget & { kind: "dev" }; hint: HubHint } | { route: "hub"; reason: string };

async function markNodeOnline(ctx: Ctx, developerId: string, online: boolean): Promise<void> {
  await ctx.db.update(s.developers).set({ nodeOnline: online, nodeCheckedAt: new Date(ctx.clock.now()) }).where(eq(s.developers.id, developerId));
}

async function chooseRoute(ctx: Ctx, dev: DeveloperRow): Promise<Route> {
  if (!dev.nodeRpcUrl) return { route: "hub", reason: "no developer node" };
  const target = { kind: "dev" as const, url: dev.nodeRpcUrl, token: dev.nodeToken };
  if (!dev.nodeOnline && dev.nodeCheckedAt && ctx.clock.now() - dev.nodeCheckedAt.getTime() < OFFLINE_RECHECK_MS)
    return { route: "hub", reason: "developer node offline" };
  let pubkey = dev.nodePubkey;
  if (!pubkey) {
    const h = await ctx.fiber.health(target);
    if (!h.ok) {
      await markNodeOnline(ctx, dev.id, false);
      return { route: "hub", reason: "developer node offline" };
    }
    if (!h.pubkey) return { route: "hub", reason: "developer node pubkey unknown" };
    pubkey = h.pubkey;
    await ctx.db.update(s.developers).set({ nodePubkey: pubkey }).where(eq(s.developers.id, dev.id));
  }
  try {
    const hint = await ctx.fiber.hopHintFor(pubkey);
    if (!hint) return { route: "hub", reason: "no ready hub channel to the developer" };
    return { route: "dev", target, hint };
  } catch (err) {
    ctx.log.warn({ err: (err as Error).message }, "hub channel lookup failed");
    return { route: "hub", reason: "hub channel lookup failed" };
  }
}

interface IssueArgs {
  player: PlayerRow;
  session: SessionRow;
  game: GameRow;
  developer: DeveloperRow;
  progress: ProgressRow;
  minute: number;
  charge: bigint;
  evidence: Evidence;
  route: Route;
}

async function issueInvoice(ctx: Ctx, a: IssueArgs): Promise<MinuteResponse> {
  const now = ctx.clock.now();
  const at = new Date(now);
  const canonical = canonicalEvidence(a.evidence);
  const evHash = evidenceHash(canonical);
  let invoiceAmount: bigint;
  let fee: bigint;
  let developerShare: bigint;
  let owndFee: bigint;
  let hopHints: HopHint[];
  let hubFeePpm: bigint;
  let target: NodeTarget;
  if (a.route.route === "dev") {
    const split = splitCharge(a.charge, a.route.hint.feePpm);
    invoiceAmount = split.invoiceAmount;
    fee = split.fee;
    developerShare = split.invoiceAmount;
    owndFee = split.fee;
    hopHints = [a.route.hint.hint];
    hubFeePpm = a.route.hint.feePpm;
    target = a.route.target;
  } else {
    // Fallback: the hub is the payee for the full charge and owes the developer share (payouts).
    const split = splitCharge(a.charge, ctx.config.feePpm);
    invoiceAmount = a.charge;
    fee = 0n;
    developerShare = split.invoiceAmount;
    owndFee = a.charge - split.invoiceAmount;
    hopHints = [];
    hubFeePpm = ctx.config.feePpm;
    target = { kind: "hub" };
  }
  if (invoiceAmount <= 0n || developerShare <= 0n) {
    // The remainder below the cap is too small to invoice: the player owns the game now.
    const owned = await ctx.db.transaction((tx) => markOwned(ctx, tx, a.player.id, a.game.id, "paid"));
    if (owned) await announceOwned(ctx, a.player.id, a.game.id);
    throw new ApiError("owned", "You own this game.");
  }

  const preimage = hex32();
  const paymentHash = paymentHashOf(preimage);
  const row: typeof s.invoices.$inferInsert = {
    paymentHash,
    playerId: a.player.id,
    gameId: a.game.id,
    developerId: a.developer.id,
    minuteIndex: a.minute,
    sessionId: a.session.id,
    route: a.route.route,
    nodeRpcUrl: target.kind === "dev" ? target.url : null,
    invoiceAddress: null,
    paidIndex: a.progress.paidMinutes + 1,
    charge: a.charge,
    invoiceAmount,
    fee,
    total: invoiceAmount + fee,
    developerShare,
    owndFee,
    hubFeePpm: Number(hubFeePpm),
    hopHints,
    maxFeeRate: toHex(maxFeeRatePerThousand(hubFeePpm)),
    evidence: a.evidence,
    evidenceHash: evHash,
    status: "creating",
    expiresAt: new Date(now + ctx.config.invoiceExpiryS * 1000),
    createdAt: at,
    updatedAt: at,
  };
  await ctx.db.transaction(async (tx) => {
    await tx.insert(s.invoices).values(row);
    await tx
      .insert(s.minutes)
      .values({
        playerId: a.player.id,
        gameId: a.game.id,
        minuteIndex: a.minute,
        sessionId: a.session.id,
        kind: "paid",
        paymentHash,
        charge: a.charge,
        amount: developerShare,
        fee: owndFee,
        status: "invoiced",
        level: a.evidence.level,
        createdAt: at,
        updatedAt: at,
      })
      .onConflictDoUpdate({
        target: [s.minutes.playerId, s.minutes.gameId, s.minutes.minuteIndex],
        set: { sessionId: a.session.id, kind: "paid", paymentHash, charge: a.charge, amount: developerShare, fee: owndFee, status: "invoiced", level: a.evidence.level, updatedAt: at },
      });
    // Price and rate lock at the first paid minute.
    await tx
      .update(s.progress)
      .set({ lockedAt: sql`coalesce(${s.progress.lockedAt}, ${at.toISOString()}::timestamptz)` })
      .where(and(eq(s.progress.playerId, a.player.id), eq(s.progress.gameId, a.game.id)));
    if (a.route.route === "hub")
      await tx.insert(s.payouts).values({ developerId: a.developer.id, gameId: a.game.id, paymentHash, amount: developerShare, status: "pending", createdAt: at, updatedAt: at });
  });

  try {
    const created = await ctx.fiber.newInvoice(target, {
      amount: invoiceAmount,
      description: invoiceDescription(a.game.slug, a.session.id, a.minute, evHash),
      expirySeconds: ctx.config.invoiceExpiryS,
      preimage,
    });
    const [inv] = await ctx.db
      .update(s.invoices)
      .set({ status: "invoiced", invoiceAddress: created.invoiceAddress, updatedAt: new Date(ctx.clock.now()) })
      .where(and(eq(s.invoices.paymentHash, paymentHash), eq(s.invoices.status, "creating")))
      .returning();
    if (!inv) throw new ApiError("internal", "invoice row changed during creation");
    ctx.log.info({ paymentHash, minute: a.minute, route: a.route.route, total: formatUsd(inv.total) }, "minute invoiced");
    return invoiceResponse(inv);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const [stale] = await ctx.db.select().from(s.invoices).where(eq(s.invoices.paymentHash, paymentHash));
    // The address never left this server, so nobody can pay it; the confirmer cancels it on the node later.
    if (stale) await setInvoiceStatus(ctx, stale, "abandoned", (err as Error).message.slice(0, 300));
    if (a.route.route === "dev") {
      if (err instanceof NodeUnavailableError) await markNodeOnline(ctx, a.developer.id, false);
      ctx.log.warn({ err: (err as Error).message, developerId: a.developer.id }, "developer node refused the invoice; using the hub fallback");
      return issueInvoice(ctx, { ...a, route: { route: "hub", reason: "developer new_invoice failed" } });
    }
    ctx.log.error({ err: (err as Error).message }, "hub refused the fallback invoice");
    if (err instanceof NodeUnavailableError) throw new ApiError("developer_node_offline", "No node can take this minute's payment right now. You're not being charged.");
    throw new ApiError("invoice_failed", "The invoice for this minute could not be created. You're not being charged.");
  }
}

async function useCredit(ctx: Ctx, p: ProgressRow, session: SessionRow, minute: number): Promise<boolean> {
  const now = ctx.clock.now();
  const at = new Date(now);
  return ctx.db.transaction(async (tx) => {
    if (!(await consumeCredit(tx, p.playerId, p.gameId, minute, now))) return false;
    await tx
      .update(s.progress)
      .set({ creditsUsed: sql`${s.progress.creditsUsed} + 1`, updatedAt: at })
      .where(and(eq(s.progress.playerId, p.playerId), eq(s.progress.gameId, p.gameId)));
    await tx
      .insert(s.minutes)
      .values({ playerId: p.playerId, gameId: p.gameId, minuteIndex: minute, sessionId: session.id, kind: "credit", status: "paid", paidAt: at, createdAt: at, updatedAt: at })
      .onConflictDoUpdate({
        target: [s.minutes.playerId, s.minutes.gameId, s.minutes.minuteIndex],
        set: { kind: "credit", status: "paid", paymentHash: null, charge: 0n, amount: 0n, fee: 0n, sessionId: session.id, paidAt: at, updatedAt: at },
      });
    return true;
  });
}

async function moveToSession(ctx: Ctx, inv: InvoiceRow, sessionId: string): Promise<InvoiceRow> {
  const at = new Date(ctx.clock.now());
  return ctx.db.transaction(async (tx) => {
    const [moved] = await tx.update(s.invoices).set({ sessionId, updatedAt: at }).where(eq(s.invoices.paymentHash, inv.paymentHash)).returning();
    await tx.update(s.minutes).set({ sessionId, updatedAt: at }).where(eq(s.minutes.paymentHash, inv.paymentHash));
    return moved ?? inv;
  });
}

export async function loadProgress(ctx: Ctx, playerId: string, gameId: string): Promise<ProgressRow | null> {
  const [p] = await ctx.db
    .select()
    .from(s.progress)
    .where(and(eq(s.progress.playerId, playerId), eq(s.progress.gameId, gameId)));
  return p ?? null;
}

export async function requestMinute(
  ctx: Ctx,
  player: PlayerRow,
  req: { sessionId: string; minute: number; evidence: Evidence; signature: CccSignature },
): Promise<MinuteResponse> {
  const [session] = await ctx.db
    .select()
    .from(s.sessions)
    .where(and(eq(s.sessions.id, req.sessionId), eq(s.sessions.playerId, player.id)));
  if (!session) throw notFound("session");
  if (session.endedAt) throw sessionEndedError(session);
  const [game] = await ctx.db.select().from(s.games).where(eq(s.games.id, session.gameId));
  if (!game) throw notFound("game");

  return ctx.locks.run(`minute:${player.id}:${game.id}`, async () => {
    // A takeover may have ended the session while this request waited for the lock.
    const [current] = await ctx.db.select().from(s.sessions).where(eq(s.sessions.id, session.id));
    if (!current || current.endedAt) throw sessionEndedError(current ?? session);
    const p = await loadProgress(ctx, player.id, game.id);
    if (!p) throw notFound("progress");
    if (p.ownedAt) throw new ApiError("owned", "You own this game.");
    const covered = coveredMinutes(p);
    const i = req.minute;
    if (i < covered) {
      const [m] = await ctx.db
        .select()
        .from(s.minutes)
        .where(and(eq(s.minutes.playerId, player.id), eq(s.minutes.gameId, game.id), eq(s.minutes.minuteIndex, i)));
      return { kind: "covered", minute: i, paymentHash: m?.status === "paid" ? m.paymentHash : null };
    }
    if (i > covered) throw new ApiError("not_due", `Minute ${i} is not due yet; minute ${covered} is next.`);
    // Under review the game stays playable for players who already have progress (everyone here does).
    if (game.status !== "live" && game.status !== "review") throw new ApiError("game_unavailable", "This game is not available right now.");

    const [live] = await ctx.db
      .select()
      .from(s.invoices)
      .where(and(eq(s.invoices.playerId, player.id), eq(s.invoices.gameId, game.id), eq(s.invoices.minuteIndex, i), inArray(s.invoices.status, [...s.LIVE_INVOICE_STATUSES])));
    if (live) {
      const outcome = await resolveLive(ctx, live, p.capShannons - p.paidShannons);
      if (outcome.kind === "keep") {
        // Handed to a new session (reload or takeover): it now belongs to that session.
        if (outcome.invoice.sessionId !== session.id) return invoiceResponse(await moveToSession(ctx, outcome.invoice, session.id));
        return invoiceResponse(outcome.invoice);
      }
      if (outcome.kind === "paid") return { kind: "covered", minute: i, paymentHash: live.paymentHash };
    }

    if (await useCredit(ctx, p, session, i)) return { kind: "credit", minute: i };

    const charge = nextCharge(p);
    if (charge <= 0n) {
      const owned = await ctx.db.transaction((tx) => markOwned(ctx, tx, player.id, game.id, "paid"));
      if (owned) await announceOwned(ctx, player.id, game.id);
      throw new ApiError("owned", "You own this game.");
    }
    const committed = await committedToday(ctx, player.id, { gameId: game.id, minuteIndex: i });
    if (committed + charge > player.dailyBudget)
      throw new ApiError("budget_exhausted", `Today's ${formatUsd(player.dailyBudget)} budget is used. Raise it to keep playing, or come back tomorrow.`);

    await verifyEvidence(ctx, { player, session, game, minute: i, evidence: req.evidence, signature: req.signature });
    await requireWatchtowerLink(ctx, player);
    const [developer] = await ctx.db.select().from(s.developers).where(eq(s.developers.id, game.developerId));
    if (!developer) throw notFound("developer");
    const route = await chooseRoute(ctx, developer);
    return issueInvoice(ctx, { player, session, game, developer, progress: p, minute: i, charge, evidence: req.evidence, route });
  });
}

/**
 * A wallet that uses Ownd's watchtower pays a new minute only while its watchtower link is up. The in-page node opens
 * that WebSocket once at start, never reconnects, and drops (only logs) an update it cannot send, so a paid minute over
 * a dead link would leave the watchtower without the channel's latest balances: a force close (or a recovery after a
 * cleared browser) could then not be claimed for the player. The page answers `watchtower_offline` by restarting its
 * node, which reconnects the link; the next payment brings the watchtower up to date.
 */
async function requireWatchtowerLink(ctx: Ctx, player: PlayerRow): Promise<void> {
  if (!ctx.config.watchtowerRpcUrl || relayLive(player.id)) return;
  const [watched] = await ctx.db
    .select({ id: s.watchBindings.channelId })
    .from(s.watchBindings)
    .where(and(eq(s.watchBindings.playerId, player.id), isNull(s.watchBindings.removedAt)))
    .limit(1);
  if (watched) throw new ApiError("watchtower_offline", "Reconnecting your wallet's watchtower before the next minute.");
}

/** The page reports its own payment outcome. Only a matching preimage can mark a minute paid. */
export async function reportResult(
  ctx: Ctx,
  player: PlayerRow,
  paymentHash: string,
  req: { status: "Created" | "Inflight" | "Success" | "Failed"; preimage: string | null; error: string | null },
): Promise<{ paymentHash: string; minute: number; status: ContractStatus }> {
  const [inv] = await ctx.db
    .select()
    .from(s.invoices)
    .where(and(eq(s.invoices.paymentHash, paymentHash), eq(s.invoices.playerId, player.id)));
  if (!inv) throw notFound("invoice");
  if (req.status === "Success") {
    if (!req.preimage) throw invalid("a Success report needs the payment preimage");
    if (paymentHashOf(req.preimage) !== paymentHash) throw invalid("the preimage does not match the payment hash");
    await settle(ctx, paymentHash, "page");
  } else if (req.status === "Failed") {
    if (["creating", "invoiced", "inflight"].includes(inv.status)) await setInvoiceStatus(ctx, inv, "failed", req.error?.slice(0, 300) ?? "payment failed");
  } else if (inv.status === "invoiced") {
    await setInvoiceStatus(ctx, inv, "inflight");
  }
  const [after] = await ctx.db.select().from(s.invoices).where(eq(s.invoices.paymentHash, paymentHash));
  return { paymentHash, minute: inv.minuteIndex, status: contractStatus(after!.status) };
}

export async function receipts(ctx: Ctx, player: PlayerRow, game: GameRow): Promise<{ rows: ReceiptRow[]; priceShannons: string }> {
  const rows = await ctx.db
    .select({ minute: s.minutes, invoice: s.invoices })
    .from(s.minutes)
    .leftJoin(s.invoices, eq(s.invoices.paymentHash, s.minutes.paymentHash))
    .where(and(eq(s.minutes.playerId, player.id), eq(s.minutes.gameId, game.id)))
    .orderBy(s.minutes.minuteIndex);
  const p = await loadProgress(ctx, player.id, game.id);
  return {
    priceShannons: toDecimal(p?.capShannons ?? game.priceShannons),
    rows: rows.map(({ minute: m, invoice: inv }) => ({
      minute: m.minuteIndex,
      kind: m.kind === "credit" ? ("credit" as const) : ("paid" as const),
      paymentHash: m.kind === "credit" ? null : m.paymentHash,
      total: toDecimal(m.kind === "credit" ? 0n : (inv?.total ?? 0n)),
      invoiceAmount: toDecimal(m.kind === "credit" ? 0n : m.amount),
      fee: toDecimal(m.kind === "credit" ? 0n : m.fee),
      status: contractStatus(m.status),
      arrivedAt: m.arrivedAt ? m.arrivedAt.getTime() : null,
      createdAt: m.createdAt.getTime(),
      route: m.kind === "credit" ? "Free minute (credit)" : inv?.route === "hub" ? "Hub (fallback; developer paid by the hub)" : "Hub -> developer node",
    })),
  };
}
