import { ccc } from "@ckb-ccc/core";
import { describe, expect, it } from "vitest";
import { networkClient } from "../src/gateways/chain";
import { SharedKeyCellCache } from "../src/gateways/settlements";

const lock = ccc.Script.from({ codeHash: "0x" + "9b".repeat(32), hashType: "type", args: "0x" + "d3".repeat(20) });
const h = (b: string) => "0x" + b.repeat(32);
const cell = (txHash: string, index: number, capacity: bigint) =>
  ccc.Cell.from({ outPoint: { txHash, index }, cellOutput: { lock, capacity }, outputData: "0x" });

/** The live set the chain reports for the watchtower key, in place of an RPC. */
function clientWith(cache: ccc.ClientCache, live: ccc.Cell[]): ccc.Client {
  const client = networkClient("testnet", "http://127.0.0.1:1", cache);
  client.findCellsOnChain = async function* () {
    yield* live;
  };
  return client;
}

async function spendable(client: ccc.Client): Promise<string[]> {
  const out: string[] = [];
  for await (const c of client.findCells({ script: lock, scriptType: "lock", scriptSearchMode: "exact" })) out.push(`${c.outPoint.txHash.slice(2, 4)}:${c.outPoint.index}`);
  return out;
}

describe("the watchtower key's cell cache", () => {
  // Our forward F spent cell A and left change F:1; then Fiber's watchtower, holding the same key, spent F:1 for its
  // own claim W, which left W:0. The chain's live set is now just W:0.
  const a = cell(h("aa"), 0, 1000n * 100_000_000n);
  const forward = ccc.Transaction.from({ inputs: [{ previousOutput: a.outPoint }], outputs: [{ lock, capacity: 491n * 100_000_000n }, { lock, capacity: 500n * 100_000_000n }] });
  const claim = cell(h("ee"), 0, 991n * 100_000_000n);

  it("CCC's default cache keeps offering a forward's change after the watchtower spent it (the bug)", async () => {
    const cache = new ccc.ClientCacheMemory();
    await cache.markTransactions(forward);
    const found = await spendable(clientWith(cache, [claim]));
    expect(found).toContain(`${forward.hash().slice(2, 4)}:1`);
  });

  it("offers only the chain's live cells, and never a cell its own forward spent", async () => {
    const cache = new SharedKeyCellCache();
    await cache.markTransactions(forward);
    expect(await spendable(clientWith(cache, [claim]))).toEqual(["ee:0"]);
    // Before the forward commits, the chain still lists A: it is not offered twice.
    expect(await spendable(clientWith(cache, [a, claim]))).toEqual(["ee:0"]);
  });
});
