/**
 * Entry point: config, database (migrations applied on open), real gateways, HTTP server, jobs.
 */
import { existsSync } from "node:fs";
import { buildApp, createLogger } from "./app";
import { loadConfig } from "./config";
import { openDatabase } from "./db/client";
import { loadBuildProcessor } from "./gateways/builds";
import { CccChainGateway, networkClient } from "./gateways/chain";
import { RpcFiberGateway } from "./gateways/fiber";
import { CccSettlementGateway, SharedKeyCellCache } from "./gateways/settlements";
import { CccLicenceSigner, MissingLicenceSigner, type LicenceSigner } from "./gateways/licence-signer";
import { loadPlayTokenKey } from "./gateways/play-token-key";

const config = loadConfig();
const log = createLogger(config.logLevel);
const client = networkClient(config.network.id, config.ckbRpcUrl);
const fiber = new RpcFiberGateway({ hubUrl: config.hubRpcUrl, hubToken: config.hubRpcToken, invoiceCurrency: config.network.invoiceCurrency });

// Fail closed: the CKB endpoint and the hub must both be on this deployment's network before anything runs.
const genesis = await client.getHeaderByNumber(0).catch((err: unknown) => {
  throw new Error(`cannot read the CKB chain at ${config.ckbRpcUrl}: ${(err as Error).message}`);
});
if (genesis?.hash !== config.network.chainHash) throw new Error(`CKB_RPC_URL is not on ${config.network.id} (genesis ${genesis?.hash})`);
const hubNode = await fiber.hubNode().catch((err: unknown) => {
  log.warn({ err: (err as Error).message }, "hub not reachable at start; its network is checked again by /api/network");
  return null;
});
if (hubNode && hubNode.chainHash !== config.network.chainHash) throw new Error(`the hub at ${config.hubRpcUrl} is not on ${config.network.id}`);
// With manual accepts the hub must not auto-accept: otherwise anyone could open channels that lock the hub's CKB.
if (config.hubManualAccept && hubNode && hubNode.autoAcceptFunding > 0n) throw new Error("HUB_MANUAL_ACCEPT is on but the hub still auto-accepts channels (set auto_accept_channel_ckb_funding_amount: 0)");
if (config.network.id === "mainnet" && !hubNode) throw new Error("the mainnet hub must be reachable at start, to check it does not auto-accept channels");
log.info({ network: config.network.id, rules: config.rules.rules, rate: config.rate.kind, watchtower: config.watchtowerRpcUrl !== null, channelRecovery: config.channelRecovery }, "network");

const database = await openDatabase(config.databaseUrl);
const licence: LicenceSigner = existsSync(config.licenceKeyFile)
  ? CccLicenceSigner.fromFile(client, config.licenceKeyFile)
  : new MissingLicenceSigner(`no licence key at ${config.licenceKeyFile}`);
const playToken = loadPlayTokenKey(config.playTokenKeyFile);
if (playToken.problem) log.warn(`${playToken.problem}: play tokens for game servers are off (create it with pnpm ops src/keys.ts)`);
if (!config.hubPeerAddress) log.warn("HUB_PEER_ADDRESS is empty: browsers will not know how to dial the hub");

const { app, jobs } = await buildApp({
  config,
  db: database.db,
  fiber,
  settlements: config.watchtowerKeyFile
    ? new CccSettlementGateway(networkClient(config.network.id, config.ckbRpcUrl, new SharedKeyCellCache()), config.watchtowerKeyFile)
    : null,
  chain: new CccChainGateway(client, config.treasuryKeyFile),
  licence,
  builds: await loadBuildProcessor(config.buildsPackage, log),
  playTokenKey: playToken.key,
});

await app.listen({ port: config.port, host: config.host });
if (config.jobs) jobs.start();

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  app.log.info({ signal }, "shutting down");
  await app.close();
  await database.close();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
