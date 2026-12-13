import type { FastifyBaseLogger } from "fastify";
import type { Config } from "./config";
import type { Db } from "./db/client";
import type { BuildProcessor } from "./gateways/builds";
import type { ChainGateway } from "./gateways/chain";
import type { FiberGateway } from "./gateways/fiber";
import type { LicenceSigner } from "./gateways/licence-signer";
import type { SettlementGateway } from "./gateways/settlements";
import type { PlayTokens } from "./services/play-tokens";
import type { SseHub } from "./services/sse";
import type { Clock, KeyedMutex, RateCounter } from "./lib/util";

/** Everything a route, service or job needs; built once in buildApp and passed down. */
export interface Ctx {
  config: Config;
  db: Db;
  fiber: FiberGateway;
  chain: ChainGateway;
  licence: LicenceSigner;
  builds: BuildProcessor | null;
  clock: Clock;
  log: FastifyBaseLogger;
  sse: SseHub;
  locks: KeyedMutex;
  /** Per-account request limits, applied after authentication. */
  limiter: RateCounter;
  /** Forwards what Ownd's watchtower settles for players (null: no watchtower key on this host). */
  settlements: SettlementGateway | null;
  /** Developers with an upload in progress (at most one each). */
  uploading: Set<string>;
  /** Play token key and the in-memory ledger of issued tokens. */
  playTokens: PlayTokens;
}
