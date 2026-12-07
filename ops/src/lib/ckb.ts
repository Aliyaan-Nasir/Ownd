import { ccc } from "@ckb-ccc/core";
import { readKey, roleNetwork, type Role } from "./keys";

export const CKB_RPC_URL = process.env.CKB_RPC_URL ?? "https://testnet.ckb.dev/";
export const CKB_MAINNET_RPC_URL = process.env.CKB_MAINNET_RPC_URL ?? "https://mainnet.ckb.dev/";

export function testnetClient(): ccc.Client {
  return new ccc.ClientPublicTestnet({ url: CKB_RPC_URL });
}

export function mainnetClient(): ccc.Client {
  return new ccc.ClientPublicMainnet({ url: CKB_MAINNET_RPC_URL });
}

/** A client on the key's own network (mainnet keys end in "-main"). */
export function clientFor(role: Role): ccc.Client {
  return roleNetwork(role) === "mainnet" ? mainnetClient() : testnetClient();
}

export function signer(role: Role, client = clientFor(role)): ccc.SignerCkbPrivateKey {
  return new ccc.SignerCkbPrivateKey(client, readKey(role));
}

/** A client on an address's own network ("ckb1..." is mainnet, "ckt1..." testnet). */
export function clientForAddress(address: string): ccc.Client {
  return address.startsWith("ckb1") ? mainnetClient() : testnetClient();
}

/** The treasury that funds a role: "treasury" on testnet, "treasury-main" on mainnet. */
export function treasuryFor(role: Role): Role {
  return roleNetwork(role) === "mainnet" ? "treasury-main" : "treasury";
}

export function formatCkb(shannons: bigint): string {
  return ccc.fixedPointToString(shannons) + " CKB";
}

/** Sends `amount` CKB from `from` to `toAddress` and waits for the transaction to be committed. */
export async function transfer(from: ccc.Signer, toAddress: string, amountCkb: string): Promise<string> {
  const client = from.client;
  const { script: lock } = await ccc.Address.fromString(toAddress, client);
  const tx = ccc.Transaction.from({ outputs: [{ lock, capacity: ccc.fixedPointFrom(amountCkb) }] });
  await tx.completeInputsByCapacity(from);
  await tx.completeFeeBy(from, 1000);
  const hash = await from.sendTransaction(tx);
  await client.waitTransaction(hash, 1, 120_000);
  return hash;
}
