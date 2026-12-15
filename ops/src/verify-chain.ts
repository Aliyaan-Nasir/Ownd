/**
 * Independent check of an Ownd licence from the chain alone (see packages/chain: the Spore script is an official
 * deployment whose code really hashes to its code hash, the cell belongs to the player's own lock, and the licence
 * signature recovers to Ownd's published licence key for that network).
 * The checks live in @ownd/chain, shared with the MCP server's `verify_licence` tool.
 * Usage: tsx src/verify-chain.ts [--mainnet] [licenceTxHash]
 */
import { formatVerification, mainnetClient, SAMPLE_LICENCE_TX, testnetClient, verifyLicence } from "@ownd/chain";

const args = process.argv.slice(2);
const mainnet = args.includes("--mainnet");
const tx = args.find((a) => !a.startsWith("--")) ?? (mainnet ? undefined : SAMPLE_LICENCE_TX);
if (!tx) {
  console.error("verify-chain: give a mainnet licence transaction hash");
  process.exit(2);
}
try {
  const result = await verifyLicence(mainnet ? mainnetClient() : testnetClient(), tx);
  console.log(formatVerification(result));
  process.exitCode = result.ok ? 0 : 1;
} catch (e) {
  console.error(`verify-chain: ${(e as Error).message}`);
  process.exitCode = 2;
}
