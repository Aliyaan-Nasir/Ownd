/**
 * Claims testnet CKB from the public Nervos Pudge faucet for an operator key.
 * Usage: tsx src/faucet.ts <role> [10000|100000|300000]
 * Limits (faucet source): 300,000 CKB per address per month, 600,000 CKB per IP per day.
 */
import { ccc } from "@ckb-ccc/core";
import { ROLES, signerFor, type Role } from "./lib/keys";

const FAUCET_API = "https://faucet-api.nervos.org/claim_events";
const role = process.argv[2] as Role;
const amount = process.argv[3] ?? "300000";
if (!ROLES.includes(role)) throw new Error(`role must be one of ${ROLES.join(", ")}`);
if (!["10000", "100000", "300000"].includes(amount)) throw new Error("amount must be 10000, 100000 or 300000");

const address = await signerFor(role, new ccc.ClientPublicTestnet()).getRecommendedAddress();
const res = await fetch(FAUCET_API, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json" },
  body: JSON.stringify({ claim_event: { address_hash: address, amount } }),
});
const body = await res.text();
console.log(res.status, body.slice(0, 600));
if (!res.ok) process.exit(1);
