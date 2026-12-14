/**
 * 7-stage funnel by store-copy arm. Each (visitor, game, stage) is recorded once.
 * The arm is a deterministic function of the visitor id, so a visitor sees one copy everywhere.
 */
import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Arm, FunnelStage } from "@ownd/core";
import type { Db } from "../db/client";
import * as s from "../db/schema";
import { newSecret } from "../lib/util";

export const VISITOR_HEADER = "x-visitor-id";
export const VISITOR_COOKIE = "ownd_vid";
const VISITOR_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** Second paid minute: the player kept paying after the first one. */
export const PAID_MINUTES_STAGE_AT = 2;

export function armFor(visitorId: string): Arm {
  return (createHash("sha256").update(visitorId).digest()[0]! & 1) === 0 ? "A" : "B";
}

function cookie(req: FastifyRequest, name: string): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

/** Visitor id from the header or cookie; null when absent or malformed. */
export function visitorOf(req: FastifyRequest): string | null {
  const h = req.headers[VISITOR_HEADER];
  const v = (Array.isArray(h) ? h[0] : h) ?? cookie(req, VISITOR_COOKIE);
  return v && VISITOR_RE.test(v) ? v : null;
}

/**
 * Returns the visitor id, minting one (as a cookie) when the request has none. The id is always
 * echoed in the `x-visitor-id` response header, because the cookie is HttpOnly and the page needs
 * the same id for `POST /api/funnel`.
 */
export function ensureVisitor(req: FastifyRequest, reply: FastifyReply): string {
  let id = visitorOf(req);
  if (!id) {
    id = newSecret().slice(0, 32);
    reply.header("set-cookie", `${VISITOR_COOKIE}=${id}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`);
  }
  reply.header(VISITOR_HEADER, id);
  return id;
}

export async function recordFunnel(db: Db, e: { visitorId: string; gameId: string; arm: string; stage: FunnelStage; at: number }): Promise<boolean> {
  const rows = await db
    .insert(s.funnelEvents)
    .values({ visitorId: e.visitorId, gameId: e.gameId, arm: e.arm, stage: e.stage, at: new Date(e.at) })
    .onConflictDoNothing()
    .returning({ id: s.funnelEvents.id });
  return rows.length > 0;
}
