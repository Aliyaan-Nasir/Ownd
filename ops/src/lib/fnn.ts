import { randomBytes } from "node:crypto";
import { CHAINS, type NetworkId } from "@ownd/core";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KEYS_DIR, ROOT, VAR_DIR } from "./paths";
import { readKey, type Role } from "./keys";
import { PORTS } from "./ports";

export const FNN_BIN = join(VAR_DIR, "bin", "fnn");
/** The CKB RPC a native node uses: FNN_CKB_RPC_URL, else the network's public endpoint. */
export function ckbNodeRpc(network: NetworkId): string {
  return process.env.FNN_CKB_RPC_URL ?? CHAINS[network].ckbRpcUrls[0]!;
}

export type NodeName = "hub" | "dev1" | "dev2" | "playersim" | "wt" | "wt-test" | "rhub" | "rdev" | "hub-main" | "dev-main" | "wt-main";

export interface NodeSpec {
  name: NodeName;
  role: Role;
  /** Default testnet. */
  network?: NetworkId;
  /** fsync every store write (fnn's advice for nodes that hold others' funds). */
  storeSyncWrites?: boolean;
  /** Accept no channels at all (the watchtower node). */
  noChannels?: boolean;
  p2p: number;
  rpc: number;
  /** Smallest channel a peer may open to us that we accept automatically (shannons). */
  autoAcceptMinFunding?: bigint;
  /** What we add to a channel we auto-accept (shannons). */
  autoAcceptFunding?: bigint;
  /** Forwarding fee charged on channels this node offers TLCs over, in millionths. */
  tlcFeePpm?: number;
  /** fnn default is 16; the hub needs one inbound peer per connected player. */
  maxInboundPeers?: number;
}

const CKB = 100_000_000n;

/** Hub settings shared by every hub: a 10% forwarding fee and many inbound peers. */
const HUB = { tlcFeePpm: 111_111, maxInboundPeers: 1000 } as const;

export const NODES: Record<NodeName, NodeSpec> = {
  hub: {
    name: "hub",
    role: "hub",
    p2p: PORTS.hubP2p,
    rpc: PORTS.hubRpc,
    autoAcceptMinFunding: 400n * CKB,
    tlcFeePpm: 111_111,
    maxInboundPeers: 1000,
  },
  dev1: { name: "dev1", role: "dev1", p2p: PORTS.dev1P2p, rpc: PORTS.dev1Rpc, autoAcceptMinFunding: 1000n * CKB },
  dev2: { name: "dev2", role: "dev2", p2p: PORTS.dev2P2p, rpc: PORTS.dev2Rpc, autoAcceptMinFunding: 1000n * CKB },
  playersim: { name: "playersim", role: "playersim", p2p: PORTS.playerP2p, rpc: PORTS.playerRpc },
  // The watchtower for in-page wallets: no channels of its own; its RPC (watchtower module) is localhost-only and
  // reached through the API's authenticated relay. It pays settlement fees from its own CKB.
  wt: { name: "wt", role: "wt", p2p: PORTS.wtP2p, rpc: PORTS.wtRpc, noChannels: true, storeSyncWrites: true },
  // The hosted testnet's watchtower (the GCP host): same ports as the rehearsal one on this Mac, its own key.
  "wt-test": { name: "wt-test", role: "wt-test", p2p: PORTS.wtP2p, rpc: PORTS.wtRpc, noChannels: true, storeSyncWrites: true },
  // Mainnet rules rehearsed on testnet: hub and developer node configured exactly as on mainnet.
  rhub: { name: "rhub", role: "rhub", p2p: PORTS.rhubP2p, rpc: PORTS.rhubRpc, autoAcceptFunding: 0n, storeSyncWrites: true, ...HUB },
  rdev: { name: "rdev", role: "rdev", p2p: PORTS.rdevP2p, rpc: PORTS.rdevRpc, autoAcceptMinFunding: 500n * CKB, storeSyncWrites: true },
  // Mainnet. The hub auto-accepts nothing: each acceptance locks 100 CKB of the hub's own, so the API accepts only
  // registered players' channels of the pilot's size while it is admitting (HUB_MANUAL_ACCEPT).
  "hub-main": { name: "hub-main", role: "hub-main", network: "mainnet", p2p: PORTS.hubMainP2p, rpc: PORTS.hubMainRpc, autoAcceptFunding: 0n, storeSyncWrites: true, ...HUB },
  "dev-main": { name: "dev-main", role: "dev-main", network: "mainnet", p2p: PORTS.devMainP2p, rpc: PORTS.devMainRpc, autoAcceptMinFunding: 500n * CKB, storeSyncWrites: true },
  "wt-main": { name: "wt-main", role: "wt-main", network: "mainnet", p2p: PORTS.wtMainP2p, rpc: PORTS.wtMainRpc, noChannels: true, storeSyncWrites: true },
};

export function nodeDir(name: string): string {
  return join(VAR_DIR, "nodes", name);
}

/** Password fnn uses to encrypt its key file at rest. Generated once into keys/fnn-password. */
export function fnnPassword(): string {
  const path = join(KEYS_DIR, "fnn-password");
  if (!existsSync(path)) writeFileSync(path, randomBytes(24).toString("hex") + "\n", { mode: 0o600 });
  return readFileSync(path, "utf8").trim();
}

const TESTNET_SCRIPTS_YAML = `  scripts:
    - name: FundingLock
      script:
        code_hash: 0x6c67887fe201ee0c7853f1682c0b77c0e6214044c156c7558269390a8afa6d7c
        hash_type: type
        args: 0x
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0x3cb7c0304fe53f75bb5727e2484d0beae4bd99d979813c6fc97c3cca569f10f6
        - cell_dep:
            out_point:
              tx_hash: 0x12c569a258dd9c5bd99f632bb8314b1263b90921ba31496467580d6b79dd14a7
              index: 0x0
            dep_type: code
    - name: CommitmentLock
      script:
        code_hash: 0x740dee83f87c6f309824d8fd3fbdd3c8380ee6fc9acc90b1a748438afcdf81d8
        hash_type: type
        args: 0x
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0xf7e458887495cf70dd30d1543cad47dc1dfe9d874177bf19291e4db478d5751b
        - cell_dep:
            out_point:
              tx_hash: 0x12c569a258dd9c5bd99f632bb8314b1263b90921ba31496467580d6b79dd14a7
              index: 0x0
            dep_type: code`;

/** fnn v0.10.1 config/mainnet/config.yml (identical in fiber-js 0.10.1's bundled mainnet config). */
const MAINNET_SCRIPTS_YAML = `  scripts:
    - name: FundingLock
      script:
        code_hash: 0xe45b1f8f21bff23137035a3ab751d75b36a981deec3e7820194b9c042967f4f1
        hash_type: type
        args: 0x
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0x64818d82a372312fb007c480391e1b9759d21b2c7f7959b9c177d72cdc243394
        - cell_dep:
            out_point:
              tx_hash: 0x95006eee7b4c0c8ad66e0514c88ed0ae43fc8db27793427de86a348ec720b9d6
              index: 0x0
            dep_type: code
    - name: CommitmentLock
      script:
        code_hash: 0x2d45c4d3ed3e942f1945386ee82a5d1b7e4bb16d7fe1ab015421174ab747406c
        hash_type: type
        args: 0x
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0xdb16e6dcb17f670e5fb7c556d81e522ec5edb069ad2fa3e898e7ccea6c26a39f
        - cell_dep:
            out_point:
              tx_hash: 0x95006eee7b4c0c8ad66e0514c88ed0ae43fc8db27793427de86a348ec720b9d6
              index: 0x0
            dep_type: code`;

export function renderConfig(spec: NodeSpec): string {
  const network = spec.network ?? "testnet";
  const lines = [
    `# Generated by ops/src/nodes.ts. ${network === "mainnet" ? "Mainnet" : "Testnet"}. Private node: no bootnodes, no announcement.`,
    "fiber:",
    `  listening_addr: "/ip4/127.0.0.1/tcp/${spec.p2p}"`,
    "  reuse_port_for_websocket: true",
    "  bootnode_addrs: []",
    "  announce_listening_addr: false",
    "  announced_addrs: []",
    "  auto_announce_node: false",
    "  sync_network_graph: false",
    `  announced_node_name: "ownd-${spec.name}"`,
    `  chain: ${network}`,
  ];
  if (spec.storeSyncWrites) lines.push("  store_sync_writes: true");
  if (spec.noChannels) lines.push("  auto_accept_channel_ckb_funding_amount: 0");
  if (spec.autoAcceptMinFunding !== undefined)
    lines.push(`  open_channel_auto_accept_min_ckb_funding_amount: ${spec.autoAcceptMinFunding}`);
  if (spec.autoAcceptFunding !== undefined)
    lines.push(`  auto_accept_channel_ckb_funding_amount: ${spec.autoAcceptFunding}`);
  if (spec.tlcFeePpm !== undefined) lines.push(`  tlc_fee_proportional_millionths: ${spec.tlcFeePpm}`);
  if (spec.maxInboundPeers !== undefined) lines.push(`  max_inbound_peers: ${spec.maxInboundPeers}`);
  lines.push(network === "mainnet" ? MAINNET_SCRIPTS_YAML : TESTNET_SCRIPTS_YAML, "rpc:", `  listening_addr: "127.0.0.1:${spec.rpc}"`, "ckb:", `  rpc_url: "${ckbNodeRpc(network)}"`, "  udt_whitelist: []", "services:", "  - fiber", "  - rpc", "  - ckb", "");
  return lines.join("\n");
}

/** Writes config.yml and, on first run only, a plaintext key copy (fnn encrypts it in place on start). */
export function prepareNode(spec: NodeSpec): string {
  const dir = nodeDir(spec.name);
  // A node whose keys now run on another host must never start here too (one identity, two nodes).
  if (existsSync(join(dir, "MIGRATED"))) throw new Error(`${spec.name}: ${readFileSync(join(dir, "MIGRATED"), "utf8").trim()}`);
  mkdirSync(join(dir, "ckb"), { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "config.yml"), renderConfig(spec));
  const keyFile = join(dir, "ckb", "key");
  if (!existsSync(keyFile)) {
    writeFileSync(keyFile, readKey(spec.role).slice(2) + "\n", { mode: 0o600 });
    chmodSync(keyFile, 0o600);
  }
  return dir;
}

export { ROOT };
