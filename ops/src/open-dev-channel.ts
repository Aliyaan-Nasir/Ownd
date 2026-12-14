/**
 * Opens a hub's private channel to a developer node (default: the rehearsal pair, 1,500 CKB), with the hub's
 * 10% forwarding fee set at open. Idempotent; run where both nodes run.
 * Usage: tsx src/open-dev-channel.ts [hubNode] [devNode] [ckb] [--connect-only]   (--connect-only: dial, open nothing)
 */
import { ensureChannel, ensurePeer, node, peerAddressesOf } from "./lib/topology";
import type { NodeName } from "./lib/fnn";

const args = process.argv.slice(2).filter((a) => a !== "--connect-only");
const connectOnly = process.argv.includes("--connect-only");
const [hubName = "rhub", devName = "rdev", amount = "1500"] = args as [NodeName?, NodeName?, string?];
const hub = node(hubName);
const dev = node(devName);
const devInfo = await dev.nodeInfo();
await ensurePeer(hub, (await peerAddressesOf(devName)).tcp, devInfo.pubkey);
if (connectOnly) {
  console.log(`connected: ${hubName} -> ${devName} (${devInfo.pubkey})`);
  process.exit(0);
}
const ch = await ensureChannel(hub, devInfo.pubkey, () =>
  hub.openChannel({ pubkey: devInfo.pubkey, fundingAmount: BigInt(amount) * 100_000_000n, public: false, tlcFeePpm: 111_111n }),
);
console.log(`ready: ${ch.channel_id} local ${BigInt(ch.local_balance) / 100_000_000n} CKB`);
