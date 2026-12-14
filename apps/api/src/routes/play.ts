/**
 * Play: sessions (lease, heartbeat, end, SSE stream), minutes and licences.
 */
import { timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { confirmLicenceRequest, endSessionRequest, heartbeatRequest, minuteRequest, minuteResultRequest, startSessionRequest } from "@ownd/core";
import type { Ctx } from "../context";
import * as s from "../db/schema";
import { notFound, parse, unauthorized } from "../lib/errors";
import { sha256Hex } from "../lib/util";
import { bearer, playerFromToken, requirePlayer } from "../services/auth";
import { visitorOf } from "../services/funnel";
import { confirmLicence, prepareLicence } from "../services/licences";
import { receipts, reportResult, requestMinute, sessionEndedError } from "../services/minutes";
import { endSession, heartbeat, startSession } from "../services/sessions";

const hashParam = z.object({ hash: z.string().regex(/^0x[0-9a-f]{64}$/) });
/** Numbers stored in int4 columns are bounded here, so oversized values are a 400, never a 500. */
const MAX_MINUTE = 1_000_000;
const MAX_LEVEL = 100_000;
const boundedHeartbeat = heartbeatRequest.extend({
  minute: z.number().int().min(0).max(MAX_MINUTE),
  level: z.number().int().min(0).max(MAX_LEVEL).nullable(),
  activeMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  lastInputAt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
const boundedMinute = minuteRequest.extend({ minute: z.number().int().min(0).max(MAX_MINUTE) });
const slugQuery = z.object({ slug: z.string().min(1).max(40) });

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function registerPlayRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.post("/api/sessions", async (req) => {
    const player = await requirePlayer(ctx, req);
    return startSession(ctx, player, parse(startSessionRequest, req.body), visitorOf(req));
  });

  app.post<{ Params: { id: string } }>("/api/sessions/:id/heartbeat", async (req) => {
    const player = await requirePlayer(ctx, req);
    return heartbeat(ctx, player, req.params.id, parse(boundedHeartbeat, req.body));
  });

  // Also the target of navigator.sendBeacon on pagehide, which cannot set headers: the body carries the token.
  app.post<{ Params: { id: string } }>("/api/sessions/:id/end", async (req) => {
    const body = parse(endSessionRequest, req.body);
    const player = await playerFromToken(ctx, bearer(req) ?? body.token);
    return endSession(ctx, player, req.params.id, body);
  });

  /**
   * EventSource cannot send headers, so the stream authenticates with the session-scoped ticket
   * returned by POST /api/sessions (`?ticket=`); a bearer header also works for non-browser clients.
   */
  app.get<{ Params: { id: string }; Querystring: { ticket?: string } }>("/api/sessions/:id/stream", async (req, reply) => {
    const [session] = await ctx.db.select().from(s.sessions).where(eq(s.sessions.id, req.params.id));
    const ticket = typeof req.query.ticket === "string" ? req.query.ticket : null;
    if (!session) throw notFound("session");
    if (ticket) {
      if (!sameHash(sha256Hex(ticket), session.streamTicketHash)) throw unauthorized("stream ticket is not valid for this session");
    } else {
      const player = await playerFromToken(ctx, bearer(req));
      if (player.id !== session.playerId) throw notFound("session");
    }
    if (session.endedAt) throw sessionEndedError(session);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write("retry: 3000\n: connected\n\n");
    ctx.sse.attach(session.id, session.playerId, session.gameId, res);
  });

  app.post("/api/minutes", async (req) => {
    const player = await requirePlayer(ctx, req);
    return requestMinute(ctx, player, parse(boundedMinute, req.body));
  });

  app.post<{ Params: { hash: string } }>("/api/minutes/:hash/result", async (req) => {
    const player = await requirePlayer(ctx, req);
    const { hash } = parse(hashParam, req.params);
    return reportResult(ctx, player, hash, parse(minuteResultRequest, req.body));
  });

  app.get("/api/minutes", async (req) => {
    const player = await requirePlayer(ctx, req);
    const { slug } = parse(slugQuery, req.query);
    const [game] = await ctx.db.select().from(s.games).where(eq(s.games.slug, slug));
    if (!game) throw notFound("game");
    return receipts(ctx, player, game);
  });

  app.post<{ Params: { slug: string } }>("/api/licences/:slug/prepare", async (req) => {
    const player = await requirePlayer(ctx, req);
    return prepareLicence(ctx, player, req.params.slug);
  });

  app.post<{ Params: { slug: string } }>("/api/licences/:slug/confirm", async (req) => {
    const player = await requirePlayer(ctx, req);
    return confirmLicence(ctx, player, req.params.slug, parse(confirmLicenceRequest, req.body));
  });
}
