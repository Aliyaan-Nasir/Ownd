/**
 * Splits an operator key's balance into many equal cells so a node can fund several channels at once.
 * fnn builds each funding transaction from free cells; with one big cell, a second channel cannot be
 * funded until the first funding transaction confirms (seen in spike 1: "capacity not enough").
 * Run only while the node has no channel opening in progress.
 * Usage: tsx src/split-cells.ts <role> <count> <sizeCkb>
 */
import { ccc } from "@ckb-ccc/core";
import { ROLES, type Role } from "./lib/keys";
import { clientFor, signer } from "./lib/ckb";

const [role, countArg, sizeArg] = process.argv.slice(2) as [Role, string, string];
if (!ROLES.includes(role)) throw new Error("usage: split-cells.ts <role> <count> <sizeCkb>");
const count = Number(countArg);
const size = ccc.fixedPointFrom(sizeArg);
const client = clientFor(role);
const s = signer(role, client);
const lock = (await s.getRecommendedAddressObj()).script;
const tx = ccc.Transaction.from({ outputs: Array.from({ length: count }, () => ({ lock, capacity: size })) });
await tx.completeInputsByCapacity(s);
await tx.completeFeeBy(s, 1000);
const hash = await s.sendTransaction(tx);
await client.waitTransaction(hash, 1, 180_000);
let cells = 0;
for await (const _ of client.findCellsByLock(lock, null, true)) cells++;
console.log(`split ${role}: ${count} x ${sizeArg} CKB in ${hash}; ${cells} cells now`);
