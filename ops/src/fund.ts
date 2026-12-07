/**
 * Moves CKB from the treasury of a key's network to that operator key ("treasury" funds testnet keys,
 * "treasury-main" funds mainnet keys). Usage: tsx src/fund.ts <role> <amountCkb>
 */
import { ROLES, type Role } from "./lib/keys";
import { signer, transfer, treasuryFor } from "./lib/ckb";

const [role, amount] = process.argv.slice(2) as [Role, string];
if (!ROLES.includes(role) || role.startsWith("treasury") || !amount) throw new Error("usage: fund.ts <role> <amountCkb>");
const from = treasuryFor(role);
const to = await signer(role).getRecommendedAddress();
const hash = await transfer(signer(from), to, amount);
console.log(`sent ${amount} CKB ${from} -> ${role}: ${hash}`);
