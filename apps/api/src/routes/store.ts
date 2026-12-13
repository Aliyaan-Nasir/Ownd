/**
 * Store: game list, game page with the A/B arm, funnel events, exit answers and problem reports.
 */
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { exitRequest, funnelRequest, reportRequest, type FunnelStage } from "@ownd/core";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { invalid, notFound, parse } from "../lib/errors";
import { requirePlayer } from "../services/auth";
import { recordExit, recordReport } from "../services/feedback";
import { armFor, ensureVisitor, recordFunnel } from "../services/funnel";
import { dashboard } from "../services/dashboard";
import { publicGames } from "../services/games";

/** Funnel stages the page may post; channel_ready, first_paid_minute, paid_minutes, second_session and reached_cap are recorded server-side. */
export const CLIENT_STAGES: readonly FunnelStage[] = ["opened", "pressed_play"];

export async function registerStoreRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get("/api/games", async () => ({ games: await publicGames(ctx, { liveOnly: true }) }));

  app.get<{ Params: { slug: string } }>("/api/games/:slug", async (req, reply) => {
    const [game] = await publicGames(ctx, { slug: req.params.slug });
    if (!game || game.status === "draft") throw notFound("game");
    const visitor = ensureVisitor(req, reply);
    return { game, arm: armFor(visitor) };
  });

  /**
   * Read-only dashboard of a pilot game (one Ownd runs for the pilot: payout mode `pilot_account`), so
   * visitors and judges can watch real minutes arrive without a developer account. A developer's own
   * games stay private to them.
   */
  app.get<{ Params: { slug: string } }>("/api/games/:slug/dashboard", async (req) => {
    const [game] = await ctx.db.select().from(s.games).where(eq(s.games.slug, req.params.slug));
    if (!game || game.status !== "live") throw notFound("game");
    const [dev] = await ctx.db.select().from(s.developers).where(eq(s.developers.id, game.developerId));
    if (!dev || dev.payoutMode !== "pilot_account") throw notFound("game");
    return dashboard(ctx, dev, game.id);
  });

  app.post("/api/funnel", async (req) => {
    const body = parse(funnelRequest, req.body);
    // The page reports what only it sees; the server records the later stages itself.
    if (!CLIENT_STAGES.includes(body.stage)) throw invalid(`the ${body.stage} stage is recorded by the server`);
    const [game] = await ctx.db.select({ id: s.games.id }).from(s.games).where(eq(s.games.slug, body.slug));
    if (!game) throw notFound("game");
    const recorded = await recordFunnel(ctx.db, { visitorId: body.visitorId, gameId: game.id, arm: body.arm, stage: body.stage, at: ctx.clock.now() });
    return { ok: true as const, recorded };
  });

  app.post("/api/exit", async (req) => recordExit(ctx, parse(exitRequest, req.body)));

  app.post("/api/reports", async (req) => {
    const player = await requirePlayer(ctx, req);
    return recordReport(ctx, player, parse(reportRequest, req.body));
  });
}
