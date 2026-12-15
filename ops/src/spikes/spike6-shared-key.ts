/**
 * SPIKE 6: a key with two spenders (testnet, the playersim key).
 *
 * Ownd's watchtower key is spent by the API's forwarder and by Fiber's watchtower, which pays its claim fees from the
 * same cells. This drill plays both on chain: "our" client sends, a second client (the watchtower) spends our change
 * once it commits, then our client sends again.
 *   - CCC's default cache: the second send must be refused (it picks the change the other client spent).
 *   - SharedKeyCellCache (apps/api): the second send must succeed.
 * Every transaction pays the key back to itself, so only fees are spent.
 * Usage: pnpm ops src/spikes/spike6-shared-key.ts
 */
import { ccc } from "@ckb-ccc/core";
import { SharedKeyCellCache } from "../../../apps/api/src/gateways/settlements";
import { CKB_RPC_URL } from "../lib/ckb";
import { readKey } from "../lib/keys";

const key = readKey("playersim");
const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);
const CKB = 100_000_000n;

async function committed(client: ccc.Client, hash: string): Promise<void> {
  for (let i = 0; i < 120; i++) {
    const r = await client.getTransaction(hash);
    if (r?.status === "committed") return;
    if (r?.status === "rejected") throw new Error(`${hash} rejected`);
    await new Promise((res) => setTimeout(res, 5_000));
  }
  throw new Error(`${hash} not committed in 10 minutes`);
}

/** Pays `amount` from the key back to itself; returns the hash. */
async function selfSend(client: ccc.Client, amount: bigint): Promise<string> {
  const signer = new ccc.SignerCkbPrivateKey(client, key);
  const lock = (await signer.getRecommendedAddressObj()).script;
  const tx = ccc.Transaction.from({ outputs: [{ lock, capacity: amount }] });
  await tx.completeInputsByCapacity(signer);
  await tx.completeFeeBy(signer, 1000);
  return signer.sendTransaction(tx);
}

/** The other spender: spends output `index` of `hash` (our change) back to the key, as the watchtower did. */
async function spendOutput(hash: string, index: number): Promise<string> {
  const client = new ccc.ClientPublicTestnet({ url: CKB_RPC_URL });
  const signer = new ccc.SignerCkbPrivateKey(client, key);
  const lock = (await signer.getRecommendedAddressObj()).script;
  const prev = (await client.getTransaction(hash))!.transaction.outputs[index]!;
  const tx = ccc.Transaction.from({ inputs: [{ previousOutput: { txHash: hash, index } }], outputs: [{ lock, capacity: prev.capacity - CKB / 1000n }] });
  return signer.sendTransaction(tx);
}

async function round(name: string, cache: ccc.ClientCache, expectRefused: boolean): Promise<boolean> {
  const ours = new ccc.ClientPublicTestnet({ url: CKB_RPC_URL, cache });
  const first = await selfSend(ours, 100n * CKB);
  log(`${name}: our first send ${first}`);
  await committed(ours, first);
  const tx = (await ours.getTransaction(first))!.transaction;
  const lock = tx.outputs[0]!.lock;
  const change = tx.outputs.findIndex((o, i) => i > 0 && o.lock.eq(lock));
  if (change < 0) throw new Error("the first send left no change");
  const theirs = await spendOutput(first, change);
  log(`${name}: the other spender used our change ${first.slice(0, 10)}:${change} in ${theirs}`);
  await committed(ours, theirs);
  try {
    const second = await selfSend(ours, 100n * CKB);
    await committed(ours, second);
    log(`${name}: our second send went through: ${second}`);
    return !expectRefused;
  } catch (err) {
    log(`${name}: our second send was refused: ${(err as Error).message.slice(0, 160)}`);
    return expectRefused;
  }
}

const bug = await round("default cache", new ccc.ClientCacheMemory(), true);
const fix = await round("SharedKeyCellCache", new SharedKeyCellCache(), false);
log(`default cache refused as expected: ${bug ? "PASS" : "FAIL"}`);
log(`SharedKeyCellCache sent: ${fix ? "PASS" : "FAIL"}`);
if (!bug || !fix) process.exitCode = 1;
