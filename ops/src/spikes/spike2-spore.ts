/**
 * Spike 2: Spore licence size and deposit with CCC 1.6.17.
 * Pass: licence mints for 500 CKB or less and confirms within 2 minutes.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import { createSpore, meltSpore, findSpore } from "@ckb-ccc/spore";
import { VAR_DIR } from "../lib/paths";
import { signer, testnetClient, transfer } from "../lib/ckb";

const client = testnetClient();
const t0 = Date.now();
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const results: Record<string, unknown> = { startedAt: new Date().toISOString() };

const treasury = signer("treasury", client);
const licenceKey = signer("licence", client);
const player = new ccc.SignerCkbPrivateKey(client, "0x" + randomBytes(32).toString("hex"));
const playerAddress = await player.getRecommendedAddress();
const playerLock = (await player.getRecommendedAddressObj()).script;
log(`throwaway player ${playerAddress}`);

await transfer(treasury, playerAddress, "1000");
log("funded 1,000 CKB");

// A realistic licence: the backend signs the payload with the published Ownd licence key.
const payload = {
  v: 1,
  kind: "ownd-licence",
  game: "cube-composer",
  title: "Cube Composer",
  player_lock_hash: playerLock.hash(),
  total_paid: "30000000000",
  last_payment_hash: "0x" + randomBytes(32).toString("hex"),
  price_version: 1,
  issued_at: Date.now(),
  issuer: (await licenceKey.getIdentity()),
};
const sig = await licenceKey.signMessage(JSON.stringify(payload));
const content = JSON.stringify({ ...payload, sig: sig.signature });
results.contentBytes = new TextEncoder().encode(content).length;
log(`licence content ${results.contentBytes} bytes`);

const before = await player.getBalance();
const mintStart = Date.now();
const { tx, id } = await createSpore({ signer: player, data: { contentType: "application/json", content: ccc.bytesFrom(content, "utf8") } });
await tx.completeFeeBy(player, 1000);
const txHash = await player.sendTransaction(tx);
log(`mint sent ${txHash} spore id ${id}`);
await client.waitTransaction(txHash, 0, 180_000);
results.mintConfirmSeconds = (Date.now() - mintStart) / 1000;
const after = await player.getBalance();
const sporeOut = tx.outputs.find((o) => o.type && o.type.args === id);
results.sporeCapacityCkb = sporeOut ? ccc.fixedPointToString(sporeOut.capacity) : null;
results.totalCostCkb = ccc.fixedPointToString(before - after);
results.mintTx = txHash;
results.sporeId = id;
log(`confirmed in ${results.mintConfirmSeconds}s; spore cell ${results.sporeCapacityCkb} CKB; balance drop ${results.totalCostCkb} CKB`);

const found = await findSpore(client, id);
results.foundOnChain = !!found;
results.contentRoundTrip = found ? ccc.bytesTo(found.sporeData.content, "utf8") === content : false;
log(`findSpore: ${results.foundOnChain}, content round trip ${results.contentRoundTrip}`);

// Melt to recover the deposit, then sweep back to treasury.
const melt = await meltSpore({ signer: player, id });
await melt.tx.completeFeeBy(player, 1000);
const meltHash = await player.sendTransaction(melt.tx);
await client.waitTransaction(meltHash, 0, 180_000);
results.meltTx = meltHash;
log(`melted ${meltHash}`);

const sweep = ccc.Transaction.from({ outputs: [{ lock: (await treasury.getRecommendedAddressObj()).script }] });
await sweep.completeInputsAll(player);
await sweep.completeFeeChangeToOutput(player, 0, 1000);
const sweepHash = await player.sendTransaction(sweep);
await client.waitTransaction(sweepHash, 0, 180_000);
log(`swept back to treasury ${sweepHash}`);

results.pass = Number(results.sporeCapacityCkb) <= 500 && (results.mintConfirmSeconds as number) <= 120;
console.log(JSON.stringify(results, null, 2));
mkdirSync(join(VAR_DIR, "spikes"), { recursive: true });
writeFileSync(join(VAR_DIR, "spikes", `spike2-${Date.now()}.json`), JSON.stringify(results, null, 2));
