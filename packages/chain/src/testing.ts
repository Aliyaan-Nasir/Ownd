/**
 * Offline CKB RPC for tests: record real JSON-RPC exchanges once, then replay them through CCC's own client
 * code. Keyed by method and params, so request ids and order do not matter.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import type { ccc } from "@ckb-ccc/core";
import { testnetClient } from "./client";

export type RpcRecording = Record<string, unknown>;

export function rpcKey(method: string, params: unknown): string {
  return `${method} ${JSON.stringify(params ?? [])}`;
}

/** Wraps a live transport and stores every successful result. */
export class RecordingTransport implements ccc.JsonRpcTransport {
  readonly recording: RpcRecording = {};
  constructor(private readonly inner: ccc.JsonRpcTransport) {}
  async request(payload: ccc.JsonRpcPayload, options?: ccc.JsonRpcTransportRequestOptions): Promise<ccc.JsonRpcResponse> {
    const res = await this.inner.request(payload, options);
    if (res.error === undefined) this.recording[rpcKey(payload.method, payload.params)] = res.result;
    return res;
  }
}

/** What a CKB node answers `get_transaction` for a hash it has never seen. */
const UNKNOWN_TRANSACTION = {
  cycles: null,
  fee: null,
  min_replace_fee: null,
  time_added_to_pool: null,
  transaction: null,
  tx_status: { block_hash: null, block_number: null, reason: null, status: "unknown", tx_index: null },
};

/**
 * Answers from a recording; anything not recorded is answered as a CKB node answers for an unknown
 * transaction (`get_transaction`) or with `null`. `hang` makes every request wait forever (deadline tests).
 */
export class ReplayTransport implements ccc.JsonRpcTransport {
  readonly calls: string[] = [];
  constructor(
    private readonly recording: RpcRecording,
    private readonly opts: { hang?: boolean } = {},
  ) {}
  async request(payload: ccc.JsonRpcPayload): Promise<ccc.JsonRpcResponse> {
    const key = rpcKey(payload.method, payload.params);
    this.calls.push(key);
    if (this.opts.hang) await new Promise(() => {});
    const result = Object.hasOwn(this.recording, key) ? this.recording[key] : payload.method === "get_transaction" ? UNKNOWN_TRANSACTION : null;
    return { id: payload.id, jsonrpc: "2.0", result: structuredClone(result) };
  }
}

/** The recorded testnet responses that verify SAMPLE_LICENCE_TX. */
export function sampleLicenceRecording(): RpcRecording {
  const file = fileURLToPath(new URL("../test/fixtures/licence-rpc.json.gz", import.meta.url));
  return JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")) as RpcRecording;
}

/** A testnet client that answers from a recording and never touches the network. */
export function replayClient(recording: RpcRecording = sampleLicenceRecording(), opts: { hang?: boolean } = {}): { client: ccc.ClientPublicTestnet; transport: ReplayTransport } {
  const transport = new ReplayTransport(recording, opts);
  return { client: testnetClient({ transport }), transport };
}
