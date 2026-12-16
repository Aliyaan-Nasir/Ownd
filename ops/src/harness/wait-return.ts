/**
 * Waits for a recovered channel's share to land on a player's address and checks it to the shannon: the first
 * transaction from someone else's cells (the forward) that pays the address must pay exactly `expected`. The player's
 * own spends (a new channel opened after the restore) are ignored, so it works while the restored wallet plays on.
 * Usage: tsx src/harness/wait-return.ts <address> <expected> [fromBlock] [hours]   (the address picks the network)
 */
import { ccc } from "@ckb-ccc/core";
import { clientForAddress } from "../lib/ckb";

const [address, expectedArg, fromArg, hoursArg] = process.argv.slice(2);
if (!address || !expectedArg) throw new Error("usage: wait-return.ts <address> <expected> [fromBlock] [hours]");
const expected = BigInt(expectedArg);
const fromBlock = BigInt(fromArg ?? 0);
const client = clientForAddress(address);
const lock = (await ccc.Address.fromString(address, client)).script;
const t0 = Date.now();
const deadline = t0 + Number(hoursArg ?? 7) * 3600_000;
const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);
log(`waiting for ${expected} shannons to ${address.slice(0, 20)}...${address.slice(-8)} from block ${fromBlock}`);

/** The amount a transaction from someone else pays this address, or null for the player's own spends. */
async function incoming(txHash: string): Promise<bigint | null> {
  const tx = (await client.getTransaction(txHash))?.transaction;
  if (!tx) return null;
  for (const input of tx.inputs) {
    const prev = (await client.getTransaction(input.previousOutput.txHash))?.transaction;
    if (prev?.outputs[Number(input.previousOutput.index)]?.lock.eq(lock)) return null;
  }
  return tx.outputs.reduce((a, o) => (o.lock.eq(lock) ? a + o.capacity : a), 0n);
}

const seen = new Set<string>();
for (;;) {
  let verdict: string | null = null;
  for await (const t of client.findTransactions({ script: lock, scriptType: "lock", scriptSearchMode: "exact" }, "asc", 100)) {
    if (t.blockNumber < fromBlock || seen.has(t.txHash)) continue;
    seen.add(t.txHash);
    const paid = await incoming(t.txHash);
    if (paid === null) continue;
    verdict =
      paid === expected
        ? `PASS: exactly ${expected} shannons came back in ${t.txHash} (block ${t.blockNumber})`
        : `FAIL: ${t.txHash} paid ${paid}, expected ${expected}`;
    break;
  }
  if (verdict) {
    log(verdict);
    if (verdict.startsWith("FAIL")) process.exitCode = 1;
    break;
  }
  if (Date.now() > deadline) {
    log("FAIL: nothing came back in time");
    process.exitCode = 1;
    break;
  }
  await new Promise((r) => setTimeout(r, 60_000));
}
