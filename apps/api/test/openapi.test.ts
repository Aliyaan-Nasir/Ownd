import type { HTTPMethods } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { z } from "zod";
import { gameResponse, gamesResponse, dashboardSchema, healthResponse, hubInfoResponse, networkResponse, openApiDocument, playTokenKeyResponse, PUBLIC_OPERATIONS, verifyPlayTokenResponse } from "@ownd/core";
import { call, seedGame, setup, type T } from "./helpers";

let t: T;
beforeEach(async () => {
  t = await setup();
});
afterEach(async () => t.close());

/** The schema each public operation's 200 body is described with in the OpenAPI document. */
const BODY: Record<string, z.ZodType> = {
  GamesResponse: gamesResponse,
  GameResponse: gameResponse,
  Dashboard: dashboardSchema,
  HubInfo: hubInfoResponse,
  Network: networkResponse,
  Health: healthResponse,
  PlayTokenKey: playTokenKeyResponse,
  VerifyPlayTokenResponse: verifyPlayTokenResponse,
};

describe("OpenAPI document of the public routes", () => {
  it("names only routes the API serves, with the same method", () => {
    const doc = openApiDocument({ servers: [], network: "testnet" }) as { paths: Record<string, Record<string, unknown>> };
    const described = Object.entries(doc.paths).flatMap(([path, methods]) => Object.keys(methods).map((m) => ({ path, method: m.toUpperCase() as HTTPMethods })));
    expect(described.length).toBe(PUBLIC_OPERATIONS.length);
    for (const { path, method } of described) {
      const url = path.replace(/\{(\w+)\}/g, ":$1");
      expect(t.app.hasRoute({ method, url }), `${method} ${url}`).toBe(true);
    }
  });

  it("matches what each route answers without sign-in", async () => {
    await seedGame(t, { slug: "pilot-game" });
    for (const op of PUBLIC_OPERATIONS) {
      const url = op.path.replace("{slug}", "pilot-game");
      const res =
        op.method === "post"
          ? await call(t, { method: "POST", url, payload: { token: "not-a-token", game: "pilot-game" } })
          : await call(t, { method: "GET", url });
      expect(res.statusCode, `${op.method} ${url}`).toBe(200);
      const schema = BODY[op.response];
      expect(schema, op.response).toBeDefined();
      const parsed = schema!.safeParse(res.json());
      expect(parsed.success, `${op.method} ${url}: ${parsed.error?.message ?? ""}`).toBe(true);
    }
  });

  it("describes the health body exactly", async () => {
    const body = (await call(t, { method: "GET", url: "/api/health" })).json() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(Object.keys(healthResponse.shape).sort());
    expect(Object.keys(body.hub as object).sort()).toEqual(Object.keys(healthResponse.shape.hub.shape).sort());
  });
});
