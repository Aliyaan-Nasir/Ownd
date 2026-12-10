/**
 * Channel admin for local nodes.
 * Usage: tsx src/channels.ts list <node>
 *        tsx src/channels.ts close <node> <channelIdPrefix>   (cooperative close to the node's own lock)
 */
import { big, channelStateName } from "@ownd/fiber";
import { node, peerAddresses, waitFor } from "./lib/topology";

const [cmd, name, idPrefix] = process.argv.slice(2) as [string, "hub" | "dev1" | "dev2" | "playersim", string | undefined];
const n = node(name);
const fmt = (v: string) => (Number(big(v)) / 1e8).toString();
if (cmd === "list") {
  for (const c of await n.listChannels({ includeClosed: true }))
    console.log(`${c.channel_id.slice(0, 18)} ${channelStateName(c).padEnd(22)} peer ${c.pubkey.slice(0, 12)} local ${fmt(c.local_balance)} remote ${fmt(c.remote_balance)} offered ${fmt(c.offered_tlc_balance)} pending ${c.pending_tlcs?.length ?? 0}`);
} else if (cmd === "close" && idPrefix) {
  const c = (await n.listChannels()).find((x) => x.channel_id.startsWith(idPrefix));
  if (!c) throw new Error("no such open channel");
  const hubInfo = await node("hub").nodeInfo();
  if (c.pubkey === hubInfo.pubkey) await n.connectPeer(peerAddresses("hub").tcp).catch(() => undefined);
  await n.shutdownChannel(c.channel_id, undefined, 1000n);
  const closed = await waitFor("closed", async () => {
    const x = (await n.listChannels({ includeClosed: true })).find((y) => y.channel_id === c.channel_id);
    return x && /closed/i.test(channelStateName(x)) ? x : null;
  }, 600_000, 5_000);
  console.log(`closed ${c.channel_id}: ${channelStateName(closed)}`);
} else {
  throw new Error("usage: channels.ts list <node> | close <node> <channelIdPrefix>");
}
