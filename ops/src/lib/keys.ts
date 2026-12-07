import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import { KEYS_DIR } from "./paths";

/** Operator keys. Each is a raw secp256k1 secret, 0x-prefixed hex, stored in keys/<role>.key (git-ignored, mode 600). */
export const TESTNET_ROLES = ["treasury", "hub", "dev1", "dev2", "licence", "playersim", "wt", "rhub", "rdev", "wt-test"] as const;
/** Mainnet keys are separate from every testnet key: a mainnet licence is never signed by a testnet key. */
export const MAINNET_ROLES = ["treasury-main", "hub-main", "dev-main", "wt-main", "licence-main"] as const;
export const ROLES = [...TESTNET_ROLES, ...MAINNET_ROLES] as const;
export type Role = (typeof ROLES)[number];

export function roleNetwork(role: Role): "testnet" | "mainnet" {
  return (MAINNET_ROLES as readonly string[]).includes(role) ? "mainnet" : "testnet";
}

const SECP256K1_N = BigInt("0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141");

function newSecret(): string {
  for (;;) {
    const bytes = randomBytes(32);
    const n = BigInt("0x" + bytes.toString("hex"));
    if (n > 0n && n < SECP256K1_N) return "0x" + bytes.toString("hex");
  }
}

export function keyPath(role: Role): string {
  return join(KEYS_DIR, `${role}.key`);
}

export function ensureKey(role: Role): boolean {
  mkdirSync(KEYS_DIR, { recursive: true, mode: 0o700 });
  const path = keyPath(role);
  if (existsSync(path)) return false;
  writeFileSync(path, newSecret() + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
  return true;
}

export function readKey(role: Role): string {
  const value = readFileSync(keyPath(role), "utf8").trim();
  if (!/^0x[0-9a-f]{64}$/.test(value)) throw new Error(`keys/${role}.key is not a 32-byte hex secret`);
  return value;
}

export function signerFor(role: Role, client: ccc.Client): ccc.SignerCkbPrivateKey {
  return new ccc.SignerCkbPrivateKey(client, readKey(role));
}

/**
 * The play token key is an Ed25519 seed (0x-prefixed 32-byte hex) in keys/play-token.key, kept apart from
 * ROLES: those are secp256k1 keys with CKB addresses, and this one never holds funds.
 */
export const PLAY_TOKEN_KEY_PATH = join(KEYS_DIR, "play-token.key");

export function ensurePlayTokenKey(): boolean {
  mkdirSync(KEYS_DIR, { recursive: true, mode: 0o700 });
  if (existsSync(PLAY_TOKEN_KEY_PATH)) return false;
  writeFileSync(PLAY_TOKEN_KEY_PATH, "0x" + randomBytes(32).toString("hex") + "\n", { mode: 0o600 });
  chmodSync(PLAY_TOKEN_KEY_PATH, 0o600);
  return true;
}
