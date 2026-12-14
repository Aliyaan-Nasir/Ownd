/**
 * Builds the Fastify app around injected gateways, so tests run it with fakes via `app.inject`.
 * CORS is off: the web app proxies /api on its own origin.
 */
import { configureDisplayRate } from "@ownd/core";
import Fastify, { type FastifyBaseLogger, type FastifyError, type FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import { pino } from "pino";
import type { PlayTokenKey } from "@ownd/play-token";
import type { Config } from "./config";
import type { Ctx } from "./context";
import type { Db } from "./db/client";
import type { BuildProcessor } from "./gateways/builds";
import type { ChainGateway } from "./gateways/chain";
import type { FiberGateway } from "./gateways/fiber";
import type { LicenceSigner } from "./gateways/licence-signer";
import type { SettlementGateway } from "./gateways/settlements";
import { Jobs } from "./jobs";
import { ApiError } from "./lib/errors";
import { KeyedMutex, RateCounter, systemClock, type Clock } from "./lib/util";
import { registerDevRoutes } from "./routes/dev";
import { registerPlayRoutes } from "./routes/play";
import { registerPlayTokenRoutes } from "./routes/play-token";
import { registerPlayerRoutes } from "./routes/player";
import { registerStoreRoutes } from "./routes/store";
import { registerWatchtowerRoutes } from "./routes/watchtower";
import { PlayTokens, tokenNetwork } from "./services/play-tokens";
import { SseHub } from "./services/sse";

export interface AppDeps {
  config: Config;
  db: Db;
  fiber: FiberGateway;
  chain: ChainGateway;
  licence: LicenceSigner;
  builds: BuildProcessor | null;
  clock?: Clock;
  /** Signs play tokens for game servers; null or absent turns the play token routes off ("unavailable"). */
  playTokenKey?: PlayTokenKey | null;
  /** The watchtower's settlements and their forwarding to players; null or absent turns forwarding off. */
  settlements?: SettlementGateway | null;
}

export interface App {
  app: FastifyInstance;
  ctx: Ctx;
  jobs: Jobs;
}

export function createLogger(level: string) {
  return pino({
    level,
    // Never log credentials: tokens, tickets, signatures, keys or preimages.
    redact: {
      paths: ["req.headers.authorization", "headers.authorization", "token", "*.token", "ticket", "preimage", "*.preimage", "signature", "*.signature", "rpcToken", "*.rpcToken"],
      censor: "[redacted]",
    },
    serializers: {
      // Query strings can carry the SSE ticket, so request logs keep the path only.
      req: (req: { method: string; url: string; ip?: string }) => ({ method: req.method, url: req.url.split("?")[0] }),
    },
  });
}

export async function buildApp(deps: AppDeps): Promise<App> {
  const { config } = deps;
  // One process serves one network: its dollar display rate applies to every amount this app shows or converts.
  configureDisplayRate(config.rate.shannonsPerCent);
  const app = Fastify({
    loggerInstance: createLogger(config.logLevel) as FastifyBaseLogger,
    trustProxy: config.trustProxy,
    bodyLimit: 1024 * 1024,
    // WebAuthn credential ids in /api/passkeys/:credentialId may be up to 512 base64url characters.
    routerOptions: { maxParamLength: 600 },
  });

  const ctx: Ctx = {
    config,
    db: deps.db,
    fiber: deps.fiber,
    chain: deps.chain,
    licence: deps.licence,
    builds: deps.builds,
    clock: deps.clock ?? systemClock,
    log: app.log,
    sse: new SseHub(),
    locks: new KeyedMutex(),
    limiter: new RateCounter(deps.clock ?? systemClock),
    uploading: new Set(),
    playTokens: new PlayTokens(deps.playTokenKey ?? null, tokenNetwork(config)),
    settlements: deps.settlements ?? null,
  };

  // navigator.sendBeacon sends its string body as text/plain.
  app.addContentTypeParser("text/plain", { parseAs: "string" }, (_req, body, done) => {
    try {
      done(null, body ? JSON.parse(body as string) : {});
    } catch {
      done(new ApiError("invalid_request", "body is not JSON"), undefined);
    }
  });

  app.setErrorHandler((err: FastifyError | ApiError, req, reply) => {
    if (err instanceof ApiError) return reply.status(err.status).send({ code: err.code, message: err.message });
    const status = err.statusCode ?? 500;
    if (status === 429) return reply.status(429).send({ code: "rate_limited", message: "Too many requests. Slow down and try again shortly." });
    if (status === 413) return reply.status(413).send({ code: "invalid_request", message: "The upload is too large." });
    if (status >= 400 && status < 500) return reply.status(status).send({ code: "invalid_request", message: err.message });
    req.log.error({ err: { message: err.message, stack: err.stack } }, "unhandled error");
    return reply.status(500).send({ code: "internal", message: "Something went wrong on our side." });
  });
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ code: "not_found", message: "No such route." }));

  if (config.rateLimit) {
    await app.register(rateLimit, {
      global: true,
      max: config.rateLimitMax,
      timeWindow: "1 minute",
      // Keyed by client IP before authentication (behind the web proxy, the forwarded IP), so made-up
      // tokens cannot open new buckets; requirePlayer/requireDeveloper add a per-account limit after it.
      keyGenerator: (req) => `ip:${req.ip}`,
      errorResponseBuilder: (_req, c) => ({ statusCode: 429, code: "rate_limited", message: `Too many requests; retry in ${Math.ceil(c.ttl / 1000)} s.` }),
    });
  }
  await app.register(multipart, { limits: { fileSize: config.maxUploadBytes, files: 1, fields: 10 } });

  await registerPlayerRoutes(app, ctx);
  await registerStoreRoutes(app, ctx);
  await registerPlayRoutes(app, ctx);
  await registerPlayTokenRoutes(app, ctx);
  await registerDevRoutes(app, ctx);
  await registerWatchtowerRoutes(app, ctx);

  const jobs = new Jobs(ctx);
  // preClose runs before Fastify waits for in-flight requests; a hijacked SSE stream never finishes on its own.
  app.addHook("preClose", async () => {
    jobs.stop();
    ctx.sse.shutdown();
  });
  return { app, ctx, jobs };
}
