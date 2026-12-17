/**
 * OpenAPI 3.1 description of the API's public, read-only routes: the ones that need no sign-in and change nothing a
 * reader could rely on. Response schemas are generated from the same zod schemas the web app parses responses with,
 * so the document cannot drift from the contract; apps/api tests check every path against the real route table.
 */
import { z } from "zod";
import { dashboardSchema, errorSchema, gamePublicSchema, gameResponse, gamesResponse, healthResponse, hubInfoResponse, networkResponse } from "./api";
import { playTokenKeyResponse, verifyPlayTokenRequest, verifyPlayTokenResponse } from "./play-token";
import { SLUG_RE } from "./protocol";

export interface PublicOperation {
  method: "get" | "post";
  /** OpenAPI path template, e.g. `/api/games/{slug}`. */
  path: string;
  operationId: string;
  summary: string;
  description: string;
  /** Component name of the 200 response body. */
  response: string;
  /** Component name of the JSON request body, for POST. */
  request?: string;
  /** Error statuses this route can answer besides rate limiting, with what they mean. */
  errors: Record<string, string>;
}

/** Every component schema, by name, from the API contract. */
const COMPONENTS: Record<string, z.ZodType> = {
  Game: gamePublicSchema,
  GamesResponse: gamesResponse,
  GameResponse: gameResponse,
  Dashboard: dashboardSchema,
  HubInfo: hubInfoResponse,
  Network: networkResponse,
  Health: healthResponse,
  PlayTokenKey: playTokenKeyResponse,
  VerifyPlayTokenRequest: verifyPlayTokenRequest,
  VerifyPlayTokenResponse: verifyPlayTokenResponse,
  Error: errorSchema,
};

export const PUBLIC_OPERATIONS: readonly PublicOperation[] = [
  {
    method: "get",
    path: "/api/games",
    operationId: "listGames",
    summary: "Live games",
    description: "Every game open to players, with its price, per-minute rate, free minutes and minutes to own. Amounts are decimal strings of shannons (1 CKB = 100,000,000 shannons).",
    response: "GamesResponse",
    errors: {},
  },
  {
    method: "get",
    path: "/api/games/{slug}",
    operationId: "getGame",
    summary: "One game",
    description: "One game by slug, with the store-copy arm (A or B) for this visitor. Sets an anonymous visitor cookie and returns its id in the x-visitor-id header.",
    response: "GameResponse",
    errors: { "404": "No such game, or a draft." },
  },
  {
    method: "get",
    path: "/api/games/{slug}/dashboard",
    operationId: "getGameDashboard",
    summary: "A pilot game's public dashboard",
    description:
      "Minutes, paying players, drop-off by minute and level, the store funnel, revenue, Ownd's fee and recent payments with their payment hashes. Public only for games Ownd runs for the pilot (payout mode pilot_account); a developer's own games answer 404.",
    response: "Dashboard",
    errors: { "404": "No such live game, or not a pilot game." },
  },
  {
    method: "get",
    path: "/api/hub",
    operationId: "getHub",
    summary: "The Fiber hub",
    description: "The hub's node public key and the multiaddr a Fiber node dials to reach it.",
    response: "HubInfo",
    errors: { "503": "The hub is not reachable right now." },
  },
  {
    method: "get",
    path: "/api/network",
    operationId: "getNetwork",
    summary: "Network and rules",
    description: "The CKB network this deployment serves, the rules it applies (sponsor or deposit, channel size, price cap), its dollar display rate, whether it admits new wallets, and whether in-page wallets are watched by a watchtower.",
    response: "Network",
    errors: {},
  },
  {
    method: "get",
    path: "/api/health",
    operationId: "getHealth",
    summary: "Service health",
    description: "Database and hub health. `ok` is true only when both answer.",
    response: "Health",
    errors: { "503": "The database is down (the body is still a Health object)." },
  },
  {
    method: "get",
    path: "/api/play-token/key",
    operationId: "getPlayTokenKey",
    summary: "Play token public key",
    description: "The Ed25519 key that signs play tokens, as raw hex and as a JWK, for game servers that verify tokens offline (docs/multiplayer.md).",
    response: "PlayTokenKey",
    errors: { "503": "Play tokens are not configured on this server." },
  },
  {
    method: "post",
    path: "/api/play-token/verify",
    operationId: "verifyPlayToken",
    summary: "Verify a play token online",
    description: "Checks a play token's signature, game, network and lifetime, and that its session has not ended. Changes nothing; limited to 120 requests a minute per client. Game servers should prefer offline verification with the public key.",
    request: "VerifyPlayTokenRequest",
    response: "VerifyPlayTokenResponse",
    errors: { "400": "The body is not a token and a game slug.", "503": "Play tokens are not configured on this server." },
  },
];

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

/** JSON Schema (2020-12, as OpenAPI 3.1 uses) for each component, nested components as references. */
function componentSchemas(): Record<string, unknown> {
  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of Object.entries(COMPONENTS)) registry.add(schema, { id });
  // "input": what a client may receive, so fields with a default are not claimed to be always present.
  const { schemas } = z.toJSONSchema(registry, { io: "input", target: "draft-2020-12", uri: (id) => `#/components/schemas/${id}`, unrepresentable: "any" });
  const out: Record<string, unknown> = {};
  for (const [id, schema] of Object.entries(schemas)) {
    const { $schema: _schema, $id: _id, ...rest } = schema as Record<string, unknown>;
    out[id] = JSON.parse(JSON.stringify(rest), (key, value) => (key === "minimum" && value === Number.MIN_SAFE_INTEGER) || (key === "maximum" && value === Number.MAX_SAFE_INTEGER) ? undefined : value);
  }
  return out;
}

export interface OpenApiOptions {
  servers: Array<{ url: string; description: string }>;
  network: "testnet" | "mainnet";
}

export function openApiDocument(opts: OpenApiOptions): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of PUBLIC_OPERATIONS) {
    const params = [...op.path.matchAll(/\{(\w+)\}/g)].map((m) => ({
      name: m[1],
      in: "path",
      required: true,
      description: "The game's slug, as in its page address /g/<slug>.",
      schema: { type: "string", pattern: SLUG_RE.source },
    }));
    const responses: Record<string, unknown> = {
      "200": { description: "OK", content: { "application/json": { schema: ref(op.response) } } },
    };
    for (const [status, description] of Object.entries(op.errors)) {
      responses[status] = { description, content: { "application/json": { schema: op.path === "/api/health" ? ref("Health") : ref("Error") } } };
    }
    responses["429"] = { description: "Too many requests from this client.", content: { "application/json": { schema: ref("Error") } } };
    paths[op.path] = {
      ...paths[op.path],
      [op.method]: {
        operationId: op.operationId,
        summary: op.summary,
        description: op.description,
        ...(params.length ? { parameters: params } : {}),
        ...(op.request ? { requestBody: { required: true, content: { "application/json": { schema: ref(op.request) } } } } : {}),
        responses,
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Ownd public API",
      version: "1.0.0",
      summary: `The public, read-only routes of Ownd's API on CKB ${opts.network}.`,
      description:
        "Ownd is a play page and small store for short web games paid per minute over the Fiber Network, with ownership licences (Spore) on CKB. " +
        "These routes need no sign-in. Amounts are decimal strings of shannons (1 CKB = 100,000,000 shannons); times are Unix milliseconds. " +
        "Errors are { code, message }. Player and developer routes need a signed-in token and are not described here.",
      license: { name: "Ownd Community License 1.0 (source-available)", url: "https://github.com/Aliyaan-Nasir/Ownd/blob/main/LICENSE" },
    },
    externalDocs: { description: "Source and docs", url: "https://github.com/Aliyaan-Nasir/Ownd" },
    servers: opts.servers,
    paths,
    components: { schemas: componentSchemas() },
  };
}
