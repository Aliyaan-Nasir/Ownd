/** Prints Ownd's licence public keys (the issuer of every licence on each network), for the README and core/network.ts. */
import { signer } from "./lib/ckb";

console.log(`testnet ${await signer("licence").getIdentity()}`);
console.log(`mainnet ${await signer("licence-main").getIdentity()}`);
