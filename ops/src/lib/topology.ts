import { createECDH, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FiberNode, isReady, channelStateName, type Channel } from "@ownd/fiber";
import { NODES, nodeDir, type NodeSpec } from "./fnn";

export function node(name: NodeSpec["name"]): FiberNode {
  return new FiberNode({ url: `http://127.0.0.1:${NODES[name].rpc}`, timeoutMs: 60_000 });
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** A Fiber peer id: base58 of the SHA-256 multihash of the compressed public key (checked against fnn). */
export function peerIdOf(pubkeyHex: string): string {
  const bytes = Buffer.concat([Buffer.from([0x12, 0x20]), createHash("sha256").update(Buffer.from(pubkeyHex.replace(/^0x/, ""), "hex")).digest()]);
  let n = BigInt("0x" + bytes.toString("hex"));
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  return out;
}

/** The node's local dial addresses from its node_info (works under systemd, where fnn writes no log file). */
export async function peerAddressesOf(name: NodeSpec["name"]): Promise<{ tcp: string; ws: string }> {
  const { pubkey } = await node(name).nodeInfo();
  const id = peerIdOf(pubkey);
  const port = NODES[name].p2p;
  return { tcp: `/ip4/127.0.0.1/tcp/${port}/p2p/${id}`, ws: `/ip4/127.0.0.1/tcp/${port}/ws/p2p/${id}` };
}

/**
 * The node's local dial addresses, from its own secret key (fiber/sk, 32 raw bytes): the peer id is derived from the public key,
 * so this needs neither a running node nor a log line (fnn's log is not guaranteed to name its listen address).
 */
export function peerAddresses(name: NodeSpec["name"]): { tcp: string; ws: string } {
  const ecdh = createECDH("secp256k1");
  ecdh.setPrivateKey(readFileSync(join(nodeDir(name), "fiber", "sk")));
  const id = peerIdOf(ecdh.getPublicKey("hex", "compressed"));
  const port = NODES[name].p2p;
  return { tcp: `/ip4/127.0.0.1/tcp/${port}/p2p/${id}`, ws: `/ip4/127.0.0.1/tcp/${port}/ws/p2p/${id}` };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 300_000, everyMs = 3_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

export async function ensurePeer(from: FiberNode, address: string, pubkey: string): Promise<void> {
  const peers = await from.listPeers();
  if (peers.peers.some((p) => p.pubkey === pubkey)) return;
  await from.connectPeer(address);
  await waitFor(`peer ${pubkey.slice(0, 10)}`, async () => (await from.listPeers()).peers.some((p) => p.pubkey === pubkey), 30_000, 1_000);
}

/** Returns a ready channel from `from` to `pubkey`, opening one if none exists or is pending. */
export async function ensureChannel(
  from: FiberNode,
  pubkey: string,
  open: () => Promise<unknown>,
  log: (m: string) => void = console.log,
): Promise<Channel> {
  const existing = (await from.listChannels({ pubkey })).filter((c) => !/closed|shutting/i.test(channelStateName(c)));
  if (!existing.length) {
    log(`opening channel to ${pubkey.slice(0, 12)}...`);
    await open();
  } else {
    log(`channel to ${pubkey.slice(0, 12)} exists in state ${channelStateName(existing[0]!)}`);
  }
  return waitFor(
    "channel ready",
    async () => {
      const chans = await from.listChannels({ pubkey });
      const ready = chans.find(isReady);
      if (!ready) log(`  states: ${chans.map(channelStateName).join(", ") || "none"}`);
      return ready;
    },
    600_000,
    5_000,
  );
}
