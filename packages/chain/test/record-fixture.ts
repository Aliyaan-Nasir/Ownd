/**
 * Re-records test/fixtures/licence-rpc.json.gz from CKB testnet: every JSON-RPC answer that verifying the
 * sample licence needs. Run with `pnpm --filter @ownd/chain record-fixture` (network access needed).
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { ccc } from "@ckb-ccc/core";
import { SAMPLE_LICENCE_TX, TESTNET_RPC_URLS, testnetClient, verifyLicence } from "../src/index";
import { RecordingTransport } from "../src/testing";

const transport = new RecordingTransport(new ccc.JsonRpcTransportHttp(TESTNET_RPC_URLS[0], 15_000));
const result = await verifyLicence(testnetClient({ transport }), SAMPLE_LICENCE_TX);
if (!result.ok) throw new Error(`the sample licence did not verify live: ${JSON.stringify(result.checks)}`);
const file = fileURLToPath(new URL("./fixtures/licence-rpc.json.gz", import.meta.url));
writeFileSync(file, gzipSync(JSON.stringify(transport.recording, null, 1)));
console.log(`recorded ${Object.keys(transport.recording).length} RPC answers to ${file}`);
