/**
 * Creates any missing operator keys and prints their public addresses on each key's own network, and the play token
 * key's public key (game servers verify play tokens with it; the API also serves it at /api/play-token/key).
 * Secrets are never printed. Usage: tsx src/keys.ts [role ...] (default: every role).
 */
import { readFileSync } from "node:fs";
import { ccc } from "@ckb-ccc/core";
import { playTokenKeyFromSeed } from "@ownd/play-token";
import { PLAY_TOKEN_KEY_PATH, ROLES, ensureKey, ensurePlayTokenKey, roleNetwork, signerFor, type Role } from "./lib/keys";

const testnet = new ccc.ClientPublicTestnet();
const mainnet = new ccc.ClientPublicMainnet();
const wanted = process.argv.slice(2);
for (const role of ROLES) {
  if (wanted.length && !wanted.includes(role)) continue;
  const created = ensureKey(role as Role);
  const signer = signerFor(role as Role, roleNetwork(role as Role) === "mainnet" ? mainnet : testnet);
  const address = await signer.getRecommendedAddress();
  console.log(`${role.padEnd(13)} ${created ? "created " : "existing"} ${address}`);
}
const playTokenCreated = ensurePlayTokenKey();
const playToken = playTokenKeyFromSeed(readFileSync(PLAY_TOKEN_KEY_PATH, "utf8"));
console.log(`${"playtoken".padEnd(9)} ${playTokenCreated ? "created " : "existing"} ed25519 ${playToken.publicKeyHex}`);
