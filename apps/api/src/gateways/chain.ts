/**
 * ChainGateway: CKB layer 1 through CCC. Treasury transfers (sponsor), transaction status,
 * Spore lookup for licences, and signature checks for sign-in and play evidence.
 * Signature and address checks are pure CCC crypto (no network) and shared by the fake.
 */
import { readFileSync } from "node:fs";
import { ccc } from "@ckb-ccc/core";
import { findSpore } from "@ckb-ccc/spore";
import { addressNetwork, type CccSignature, type NetworkId } from "@ownd/core";

export type TxStatus = "sent" | "pending" | "proposed" | "committed" | "unknown" | "rejected";

export interface SporeView {
  lockHash: string;
  contentUtf8: string;
}

export interface ChainGateway {
  /** Sends CKB from the treasury. Serialised; resolves once the transaction is in the pool. */
  /**
   * `onPrepared` receives the transaction hash after signing inputs are chosen and before broadcast, so
   * the caller can record it: an error after that point means "outcome unknown", never "not sent".
   * Errors while waiting for the pool after a successful broadcast are swallowed (the hash is returned).
   */
  sendCkb(toAddress: string, amountShannons: bigint, onPrepared?: (txHash: string) => Promise<void>): Promise<string>;
  txStatus(hash: string): Promise<TxStatus>;
  findSpore(id: string): Promise<SporeView | null>;
  verifyMessage(message: string, signature: CccSignature): Promise<boolean>;
  /** Lock hash and address (on this network) of the lock a signature's key controls. */
  signerLock(signature: CccSignature): Promise<{ lockHash: string; address: string }>;
  /** Throws WrongNetworkError for an address of the other network and Error for anything unparsable. */
  parseAddress(address: string): Promise<{ lockHash: string; address: string }>;
  /** Free CKB (cells with no type script) held by a lock, in shannons. */
  lockBalance(script: { codeHash: string; hashType: string; args: string }): Promise<bigint>;
}

export class WrongNetworkError extends Error {
  constructor(network: NetworkId = "testnet") {
    super(network === "mainnet" ? "This is Ownd on CKB mainnet: use a ckb1 address" : "Ownd runs on CKB testnet: use a ckt1 address");
    this.name = "WrongNetworkError";
  }
}

/** A JoyID sub key (a second device) signs for its account's lock but does not derive it. */
export class JoyIdSubKeyError extends Error {
  constructor() {
    super("JoyID sub key");
  }
}

function joyIdIdentity(identity: string): { keyType: string; publicKey: string } {
  const parsed = JSON.parse(identity) as { keyType?: unknown; publicKey?: unknown };
  if (typeof parsed.keyType !== "string" || typeof parsed.publicKey !== "string" || !/^[0-9a-f]{128}$/.test(parsed.publicKey)) {
    throw new Error("identity is not a JoyID P-256 passkey");
  }
  return { keyType: parsed.keyType, publicKey: parsed.publicKey };
}

const ADDRESS_RE = /^(ckt|ckb)1[02-9ac-hj-np-z]{20,200}$/;

/** Pure CCC checks against a client of this deployment's network; never touches the network. */
export class CccIdentity {
  readonly network: NetworkId;
  constructor(readonly client: ccc.Client) {
    this.network = client.addressPrefix === "ckb" ? "mainnet" : "testnet";
  }

  async verifyMessage(message: string, signature: CccSignature): Promise<boolean> {
    try {
      if (signature.signType === ccc.SignerSignType.CkbSecp256k1) return ccc.verifyMessageCkbSecp256k1(message, signature.signature, signature.identity);
      if (signature.signType === ccc.SignerSignType.JoyId) return await ccc.verifyMessageJoyId(message, signature.signature, signature.identity);
      return false;
    } catch {
      return false;
    }
  }

  /** The lock the signing key controls: a secp256k1 default lock, or the JoyID lock of a JoyID main key. */
  async signerLock(signature: CccSignature): Promise<{ lockHash: string; address: string }> {
    if (signature.signType === ccc.SignerSignType.JoyId) {
      const { keyType, publicKey } = joyIdIdentity(signature.identity);
      if (keyType !== "main_key") throw new JoyIdSubKeyError();
      // JoyID lock args: mode 0x0001 (P-256 passkey) and the first 20 bytes of the key's CKB hash.
      // Checked against main-key spends on testnet (witness public key -> lock args).
      const args = `0x0001${ccc.hashCkb(`0x${publicKey}`).slice(2, 42)}`;
      const address = await ccc.Address.fromKnownScript(this.client, ccc.KnownScript.JoyId, args);
      return { lockHash: address.script.hash(), address: address.toString() };
    }
    if (signature.signType !== ccc.SignerSignType.CkbSecp256k1) throw new Error(`unsupported signType ${signature.signType}`);
    if (!/^0x0[23][0-9a-f]{64}$/.test(signature.identity)) throw new Error("identity is not a compressed secp256k1 public key");
    const address = await ccc.Address.fromKnownScript(this.client, ccc.KnownScript.Secp256k1Blake160, ccc.hashCkbShort(signature.identity));
    return { lockHash: address.script.hash(), address: address.toString() };
  }

  async parseAddress(address: string): Promise<{ lockHash: string; address: string }> {
    if (!ADDRESS_RE.test(address)) throw new Error("not a CKB address");
    if (addressNetwork(address) !== this.network) throw new WrongNetworkError(this.network);
    const a = await ccc.Address.fromString(address, this.client);
    return { lockHash: a.script.hash(), address: a.toString() };
  }
}

export function testnetClient(url: string): ccc.Client {
  return new ccc.ClientPublicTestnet({ url });
}

export function networkClient(network: NetworkId, url: string, cache?: ccc.ClientCache): ccc.Client {
  return network === "mainnet" ? new ccc.ClientPublicMainnet({ url, cache }) : new ccc.ClientPublicTestnet({ url, cache });
}

export class CccChainGateway implements ChainGateway {
  private readonly identity: CccIdentity;
  private treasury: ccc.SignerCkbPrivateKey | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly client: ccc.Client,
    private readonly treasuryKeyFile: string,
    private readonly opts: { poolWaitMs?: number; sleep?: (ms: number) => Promise<void> } = {},
  ) {
    this.identity = new CccIdentity(client);
  }

  private signer(): ccc.SignerCkbPrivateKey {
    if (!this.treasury) {
      const key = readFileSync(this.treasuryKeyFile, "utf8").trim();
      if (!/^0x[0-9a-f]{64}$/.test(key)) throw new Error("treasury key file is not a 32-byte hex secret");
      this.treasury = new ccc.SignerCkbPrivateKey(this.client, key);
    }
    return this.treasury;
  }

  sendCkb(toAddress: string, amountShannons: bigint, onPrepared?: (txHash: string) => Promise<void>): Promise<string> {
    const run = async (): Promise<string> => {
      const signer = this.signer();
      const { script } = await ccc.Address.fromString(toAddress, this.client);
      const tx = ccc.Transaction.from({ outputs: [{ lock: script, capacity: amountShannons }] });
      await tx.completeInputsByCapacity(signer);
      await tx.completeFeeBy(signer, 1000);
      // The hash covers the raw transaction (witnesses excluded), so it is final before signing.
      const prepared = tx.hash();
      await onPrepared?.(prepared);
      // CCC's client cache marks these inputs spent, so the next transfer picks other cells.
      const hash = await signer.sendTransaction(tx);
      const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
      const deadline = Date.now() + (this.opts.poolWaitMs ?? 30_000);
      while (Date.now() < deadline) {
        // Broadcast already happened: a failing status read must not look like "not sent".
        const s = await this.txStatus(hash).catch(() => "unknown" as const);
        if (s === "pending" || s === "proposed" || s === "committed" || s === "rejected") break;
        await sleep(1_000);
      }
      return hash;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  async txStatus(hash: string): Promise<TxStatus> {
    const r = await this.client.getTransaction(hash);
    return (r?.status as TxStatus | undefined) ?? "unknown";
  }

  async findSpore(id: string): Promise<SporeView | null> {
    const found = await findSpore(this.client, id);
    if (!found) return null;
    return { lockHash: found.cell.cellOutput.lock.hash(), contentUtf8: ccc.bytesTo(found.sporeData.content, "utf8") };
  }

  verifyMessage(message: string, signature: CccSignature): Promise<boolean> {
    return this.identity.verifyMessage(message, signature);
  }

  signerLock(signature: CccSignature): Promise<{ lockHash: string; address: string }> {
    return this.identity.signerLock(signature);
  }

  parseAddress(address: string): Promise<{ lockHash: string; address: string }> {
    return this.identity.parseAddress(address);
  }

  async lockBalance(script: { codeHash: string; hashType: string; args: string }): Promise<bigint> {
    return this.client.getCellsCapacity({
      script: ccc.Script.from({ codeHash: script.codeHash, hashType: script.hashType as ccc.HashType, args: script.args }),
      scriptType: "lock",
      scriptSearchMode: "exact",
      filter: { scriptLenRange: [0, 1], outputDataLenRange: [0, 1] },
    });
  }
}

/** Test double: real signature checks, scripted treasury and chain state. */
export class FakeChainGateway implements ChainGateway {
  readonly sent: Array<{ to: string; amount: bigint; hash: string }> = [];
  readonly statuses = new Map<string, TxStatus>();
  readonly spores = new Map<string, SporeView>();
  failSends = false;
  private readonly identity: CccIdentity;
  private queue: Promise<unknown> = Promise.resolve();
  private inFlight = 0;
  maxConcurrentSends = 0;

  constructor(client: ccc.Client) {
    this.identity = new CccIdentity(client);
  }

  sendCkb(toAddress: string, amountShannons: bigint, onPrepared?: (txHash: string) => Promise<void>): Promise<string> {
    const run = async (): Promise<string> => {
      this.inFlight++;
      this.maxConcurrentSends = Math.max(this.maxConcurrentSends, this.inFlight);
      try {
        await new Promise((r) => setTimeout(r, 2));
        if (this.failSends) throw new Error("treasury has no spendable cells");
        const hash = "0x" + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
        await onPrepared?.(hash);
        this.sent.push({ to: toAddress, amount: amountShannons, hash });
        this.statuses.set(hash, "pending");
        return hash;
      } finally {
        this.inFlight--;
      }
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  async txStatus(hash: string): Promise<TxStatus> {
    return this.statuses.get(hash) ?? "unknown";
  }

  async findSpore(id: string): Promise<SporeView | null> {
    return this.spores.get(id) ?? null;
  }

  verifyMessage(message: string, signature: CccSignature): Promise<boolean> {
    return this.identity.verifyMessage(message, signature);
  }

  signerLock(signature: CccSignature): Promise<{ lockHash: string; address: string }> {
    return this.identity.signerLock(signature);
  }

  parseAddress(address: string): Promise<{ lockHash: string; address: string }> {
    return this.identity.parseAddress(address);
  }

  /** Free CKB per lock args (tests set it). */
  readonly balances = new Map<string, bigint>();
  async lockBalance(script: { codeHash: string; hashType: string; args: string }): Promise<bigint> {
    return this.balances.get(script.args) ?? 0n;
  }
}
