/**
 * Ensures the hub is peered with each pilot developer node and holds a ready private channel to it
 * (10,000 CKB from the hub, fee 111111 ppm from the hub config). Idempotent.
 * Usage: tsx src/provision.ts [dev1 dev2]
 */
import { ckb } from "@ownd/core";
import { big } from "@ownd/fiber";
import { ensureChannel, ensurePeer, node, peerAddresses } from "./lib/topology";

const devs = (process.argv.slice(2).length ? process.argv.slice(2) : ["dev1", "dev2"]) as Array<"dev1" | "dev2">;
const hub = node("hub");
const hubInfo = await hub.nodeInfo();
for (const name of devs) {
  const dev = node(name);
  const info = await dev.nodeInfo();
  await ensurePeer(hub, peerAddresses(name).tcp, info.pubkey);
  const ch = await ensureChannel(hub, info.pubkey, () => hub.openChannel({ pubkey: info.pubkey, fundingAmount: ckb(10_000), public: false }), (m) => console.log(`hub->${name} ${m}`));
  console.log(`hub->${name} ready: ${ch.channel_outpoint} hub local ${Number(big(ch.local_balance)) / 1e8} CKB fee ${BigInt(ch.tlc_fee_proportional_millionths ?? "0x0")} ppm`);
}
console.log(`hub ${hubInfo.pubkey}`);
