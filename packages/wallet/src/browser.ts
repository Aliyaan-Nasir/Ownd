/**
 * Browser wiring for FiberWallet: real fiber-js (dynamically imported, 16.6 MB, client only) and CCC.
 * Requires a cross-origin-isolated page (COOP same-origin, COEP require-corp).
 */
import { ccc } from "@ckb-ccc/core";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { createSpore } from "@ckb-ccc/spore";
import { parseDocument } from "yaml";
import { CHAINS, WATCHTOWER_MESSAGE, type CccSignature, type LicenceMint, type NetworkId } from "@ownd/core";
import { FiberWallet, type ChainLike, type FiberLike } from "./fiber-wallet";

const SECP256K1_N = BigInt("0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141");

export function randomSecretKey(): Uint8Array {
  for (;;) {
    const k = crypto.getRandomValues(new Uint8Array(32));
    const n = BigInt("0x" + Array.from(k, (b) => b.toString(16).padStart(2, "0")).join(""));
    if (n > 0n && n < SECP256K1_N) return k;
  }
}

interface DefaultConfigSource {
  getDefaultConfig(network: NetworkId, url: string): string;
}

/**
 * The node config from fiber-js's bundled one for the network (correct Fiber scripts and ckb_auth cell dep), with
 * no bootnodes (we dial the hub) and no UDT auto-accept. With `watchtowerUrl`, the node reports every channel
 * update to Ownd's watchtower, which claims the player's share if the channel is ever force-closed while this page is
 * gone; Ownd's API then forwards it to the player's address (the in-page node has no watchtower of its own).
 */
export function nodeConfig(fiber: DefaultConfigSource, network: NetworkId, ckbRpcUrl: string, watchtowerUrl?: string): string {
  const doc = parseDocument(fiber.getDefaultConfig(network, ckbRpcUrl), { schema: "failsafe" });
  doc.setIn(["fiber", "listening_addr"], "/ip4/127.0.0.1/tcp/8228");
  doc.setIn(["fiber", "bootnode_addrs"], []);
  // The failsafe schema holds only strings; "false" is written plain and fnn reads it as a bool.
  doc.setIn(["fiber", "announce_listening_addr"], "false");
  if (watchtowerUrl) doc.setIn(["fiber", "standalone_watchtower_rpc_url"], watchtowerUrl);
  doc.setIn(["ckb", "udt_whitelist"], []);
  return doc.toString({ lineWidth: 0 });
}

/** A Fiber node's public key is the compressed secp256k1 public key of its Fiber secret key (checked against fiber-js node_info). */
export function fiberNodePubkey(fiberKey: Uint8Array): string {
  return ccc.hexFrom(secp256k1.getPublicKey(fiberKey, true));
}

export function cccClient(network: NetworkId, rpcUrl: string): ccc.Client {
  return network === "mainnet" ? new ccc.ClientPublicMainnet({ url: rpcUrl }) : new ccc.ClientPublicTestnet({ url: rpcUrl });
}

export class CccChain implements ChainLike {
  private readonly signer: ccc.SignerCkbPrivateKey;
  constructor(ckbKey: Uint8Array, rpcUrl: string, network: NetworkId = "testnet") {
    this.signer = new ccc.SignerCkbPrivateKey(cccClient(network, rpcUrl), ccc.hexFrom(ckbKey));
  }
  address(): Promise<string> {
    return this.signer.getRecommendedAddress();
  }
  async lockScript() {
    const s = (await this.signer.getRecommendedAddressObj()).script;
    return { code_hash: s.codeHash, hash_type: s.hashType, args: s.args };
  }
  balance(): Promise<bigint> {
    return this.signer.getBalance();
  }
  async signMessage(message: string): Promise<CccSignature> {
    const sig = await this.signer.signMessage(message);
    return { signature: sig.signature, identity: sig.identity, signType: String(sig.signType) };
  }
  async mintSpore(contentJson: string): Promise<LicenceMint> {
    const { tx, id } = await createSpore({ signer: this.signer, data: { contentType: "application/json", content: ccc.bytesFrom(contentJson, "utf8") } });
    await tx.completeFeeBy(this.signer, 1000);
    const txHash = await this.signer.sendTransaction(tx);
    return { txHash, sporeId: id };
  }
  async withdrawAll(address: string): Promise<string> {
    const { script } = await ccc.Address.fromString(address, this.signer.client);
    const tx = ccc.Transaction.from({ outputs: [{ lock: script }] });
    // Only cells with no type script: a licence (Spore) or any other typed cell is never spent here.
    await tx.completeInputsAll(this.signer);
    if (tx.inputs.length === 0) throw new Error("There is no CKB in this wallet to send");
    await tx.completeFeeChangeToOutput(this.signer, 0, 1000);
    return this.signer.sendTransaction(tx);
  }
}

export interface BrowserWalletOptions {
  hub: { pubkey: string; address: string };
  network?: NetworkId;
  /** "sponsor" (testnet) or "deposit" (the player sends their own CKB). */
  funding?: "sponsor" | "deposit";
  /** Total of the player's channel (default 500 CKB). */
  channelFunding?: bigint;
  requestFunding?: (address: string) => Promise<void>;
  ckbRpcUrl?: string;
  /**
   * Ownd's watchtower relay (see nodeConfig): the wallet appends `/<identity>/<signature>` of WATCHTOWER_MESSAGE
   * signed with its own CKB key, e.g. "https://ownd.example/api/watchtower".
   */
  watchtowerBase?: string;
  profileId?: string;
  log?: (msg: string) => void;
}

export async function watchtowerUrl(base: string, chain: ChainLike): Promise<string> {
  const sig = await chain.signMessage(WATCHTOWER_MESSAGE);
  return `${base.endsWith("/") ? base.slice(0, -1) : base}/${sig.identity}/${sig.signature}`;
}

export function createBrowserWallet(o: BrowserWalletOptions): FiberWallet {
  const network = o.network ?? "testnet";
  const ckbRpcUrl = o.ckbRpcUrl ?? CHAINS[network].ckbRpcUrls[0]!;
  return new FiberWallet({
    profileId: o.profileId ?? "default",
    network,
    funding: o.funding ?? "sponsor",
    ...(o.channelFunding ? { channelFunding: o.channelFunding } : {}),
    hub: o.hub,
    ...(o.requestFunding ? { requestFunding: o.requestFunding } : {}),
    randomKey: randomSecretKey,
    createFiber: async () => {
      if (typeof crossOriginIsolated !== "undefined" && !crossOriginIsolated) throw new Error("This page is not cross-origin isolated, so the wallet cannot start");
      const { Fiber } = await import("@nervosnetwork/fiber-js");
      return new Fiber() as unknown as FiberLike;
    },
    config: (fiber, extras) => nodeConfig(fiber as unknown as DefaultConfigSource, network, ckbRpcUrl, extras.watchtowerUrl),
    createChain: (key) => new CccChain(key, ckbRpcUrl, network),
    nodePubkey: fiberNodePubkey,
    ...(o.watchtowerBase ? { watchtowerUrl: (chain) => watchtowerUrl(o.watchtowerBase!, chain) } : {}),
    ...(o.log ? { log: o.log } : {}),
  });
}
