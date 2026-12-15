/**
 * Funds the mainnet operator keys from the mainnet treasury (the CKB the operator sent to treasury-main) and splits
 * the hub's balance into cells so it can accept several channels at once. Idempotent: a key already holding at least
 * its target is skipped. Amounts are the pilot's minimum (see docs/mainnet.md); run `pnpm ops src/balances.ts` first.
 * Usage: tsx src/mainnet-fund.ts [--dry-run]
 */
import { ccc } from "@ckb-ccc/core";
import type { Role } from "./lib/keys";
import { formatCkb, signer, transfer } from "./lib/ckb";

const CKB = 100_000_000n;
/** hub-main: a 1,100 CKB channel to dev-main, plus 100 CKB per accepted player channel above a 300 CKB floor. */
const TARGETS: Array<[Role, bigint]> = [
  ["hub-main", 1_800n * CKB],
  ["dev-main", 300n * CKB],
  ["wt-main", 150n * CKB],
];
const dry = process.argv.includes("--dry-run");
const treasury = signer("treasury-main");
const have = await treasury.getBalance();
console.log(`treasury-main ${formatCkb(have)} at ${await treasury.getRecommendedAddress()}`);
let need = 0n;
const plan: Array<[Role, bigint, string]> = [];
for (const [role, target] of TARGETS) {
  const s = signer(role);
  const bal = await s.getBalance();
  if (bal >= target) {
    console.log(`${role}: has ${formatCkb(bal)}, skipped`);
    continue;
  }
  const amount = target - bal;
  need += amount;
  plan.push([role, amount, await s.getRecommendedAddress()]);
}
if (need + CKB > have) throw new Error(`treasury-main has ${formatCkb(have)}; the plan needs ${formatCkb(need)} plus fees`);
for (const [role, amount, address] of plan) {
  console.log(`${dry ? "would send" : "sending"} ${formatCkb(amount)} -> ${role}`);
  if (!dry) console.log(`  ${await transfer(treasury, address, ccc.fixedPointToString(amount))}`);
}
if (!dry && plan.some(([r]) => r === "hub-main")) {
  // Several cells, so a player channel can be accepted while another funding transaction is still confirming.
  const hub = signer("hub-main");
  const lock = (await hub.getRecommendedAddressObj()).script;
  const tx = ccc.Transaction.from({ outputs: Array.from({ length: 4 }, () => ({ lock, capacity: 150n * CKB })) });
  await tx.completeInputsByCapacity(hub);
  await tx.completeFeeBy(hub, 1000);
  const hash = await hub.sendTransaction(tx);
  await hub.client.waitTransaction(hash, 1, 180_000);
  console.log(`hub-main split into cells: ${hash}`);
}
