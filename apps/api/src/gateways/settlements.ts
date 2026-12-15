/**
 * The watchtower's settlements and their forwarding to players.
 *
 * Fiber v0.10.1's watchtower pays what it settles from a force-closed channel to its own secp256k1 lock (its fee
 * provider): it was built to watch its operator's own node. Ownd runs it for in-page wallets, so each share it settles
 * for a player lands on Ownd's watchtower key, and Ownd forwards exactly that amount to the player's own address.
 *
 * A settlement is a transaction that spends a commitment cell of the channel (the commitment lock, matched by the first
 * 36 bytes of its args, which name the channel) and pays the watchtower's lock. The player's share is what it unlocked:
 * the commitment-lock capacity it spent minus the commitment-lock capacity it left (the other party's part, which that
 * party settles itself).
 */
import { readFileSync } from "node:fs";
import { ccc } from "@ckb-ccc/core";
import type { TxStatus } from "./chain";

export interface WatchtowerSettlement {
  txHash: string;
  /** The share the watchtower unlocked for the channel's wallet, in shannons. */
  amount: bigint;
  status: TxStatus;
}

export interface SettlementGateway {
  /** Settlements by Ownd's watchtower of the commitment cells created by `commitmentTxHash`. */
  settlementsOf(commitmentTxHash: string): Promise<WatchtowerSettlement[]>;
  /**
   * Sends `amount` from the watchtower key to `toAddress` (the watchtower pays the fee from its own CKB). Same contract
   * as ChainGateway.sendCkb: `onPrepared` gets the hash before broadcast, so an error after it means "outcome unknown".
   */
  forward(toAddress: string, amount: bigint, onPrepared: (txHash: string) => Promise<void>): Promise<string>;
}

/**
 * The cell cache for the watchtower key's client. CCC's default cache offers the outputs of transactions this client
 * sent (a forward's change) as spendable before anything on chain, and keeps offering them. But the watchtower key has a
 * second spender: Fiber's watchtower pays its claim fees from the same cells. Live on testnet it spent a forward's
 * change for its next claim, and every later forward picked that dead cell again and was refused
 * ("TransactionFailedToResolve ... Unknown(OutPoint(...))") until the API restarted.
 * So this cache never offers a cell from memory: spendable cells come only from the chain's live set. It still marks
 * the inputs of this client's own forwards as spent, so back-to-back forwards never pick the same cell.
 */
export class SharedKeyCellCache extends ccc.ClientCacheMemory {
  override async markUsableNoCache(): Promise<void> {}
}

/** Commitment-lock args start with 36 bytes that stay the same across every settlement of one commitment. */
const COMMITMENT_ARGS_PREFIX_BYTES = 36;

export class CccSettlementGateway implements SettlementGateway {
  private readonly signer: ccc.SignerCkbPrivateKey;
  private queue: Promise<unknown> = Promise.resolve();

  /** `client` must be the watchtower key's own, built with a SharedKeyCellCache (see there). */
  constructor(
    private readonly client: ccc.Client,
    keyFile: string,
  ) {
    const key = readFileSync(keyFile, "utf8").trim();
    if (!/^0x[0-9a-f]{64}$/.test(key)) throw new Error("watchtower key file is not a 32-byte hex secret");
    this.signer = new ccc.SignerCkbPrivateKey(client, key);
  }

  private async watchtowerLock(): Promise<ccc.Script> {
    return (await this.signer.getRecommendedAddressObj()).script;
  }

  private async outputOf(outPoint: ccc.OutPoint): Promise<ccc.CellOutput | null> {
    const prev = await this.client.getTransaction(outPoint.txHash);
    return prev?.transaction.outputs[Number(outPoint.index)] ?? null;
  }

  async settlementsOf(commitmentTxHash: string): Promise<WatchtowerSettlement[]> {
    const commitment = await this.client.getTransaction(commitmentTxHash);
    if (!commitment) return [];
    const wt = await this.watchtowerLock();
    // The commitment output: the one output that is not a plain secp256k1 lock (the commitment lock).
    const commitmentLock = commitment.transaction.outputs.find((o) => !o.lock.eq(wt) && o.lock.args.length > 2 + COMMITMENT_ARGS_PREFIX_BYTES * 2)?.lock;
    if (!commitmentLock) return [];
    const prefix = ccc.Script.from({ codeHash: commitmentLock.codeHash, hashType: commitmentLock.hashType, args: commitmentLock.args.slice(0, 2 + COMMITMENT_ARGS_PREFIX_BYTES * 2) });
    const isCommitment = (l: ccc.Script) => l.codeHash === prefix.codeHash && l.hashType === prefix.hashType && l.args.startsWith(prefix.args);

    const seen = new Set<string>([commitmentTxHash]);
    const out: WatchtowerSettlement[] = [];
    for await (const t of this.client.findTransactions({ script: prefix, scriptType: "lock", scriptSearchMode: "prefix" }, "asc", 50)) {
      if (seen.has(t.txHash)) continue;
      seen.add(t.txHash);
      const res = await this.client.getTransaction(t.txHash);
      if (!res) continue;
      const tx = res.transaction;
      if (!tx.outputs.some((o) => o.lock.eq(wt))) continue; // settled by another party (the hub for its own share)
      let spent = 0n;
      for (const input of tx.inputs) {
        const prev = await this.outputOf(input.previousOutput);
        if (prev && isCommitment(prev.lock)) spent += prev.capacity;
      }
      const left = tx.outputs.filter((o) => isCommitment(o.lock)).reduce((a, o) => a + o.capacity, 0n);
      if (spent > left) out.push({ txHash: t.txHash, amount: spent - left, status: (res.status as TxStatus | undefined) ?? "unknown" });
    }
    return out;
  }

  forward(toAddress: string, amount: bigint, onPrepared: (txHash: string) => Promise<void>): Promise<string> {
    const run = async () => {
      const { script } = await ccc.Address.fromString(toAddress, this.client);
      const tx = ccc.Transaction.from({ outputs: [{ lock: script, capacity: amount }] });
      await tx.completeInputsByCapacity(this.signer);
      await tx.completeFeeBy(this.signer, 1000);
      await onPrepared(tx.hash());
      return this.signer.sendTransaction(tx);
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }
}

/** Test double: scripted settlements, recorded forwards. */
export class FakeSettlementGateway implements SettlementGateway {
  readonly settlements = new Map<string, WatchtowerSettlement[]>();
  readonly forwards: Array<{ to: string; amount: bigint; txHash: string }> = [];
  failForwards = false;

  async settlementsOf(commitmentTxHash: string): Promise<WatchtowerSettlement[]> {
    return this.settlements.get(commitmentTxHash) ?? [];
  }

  async forward(toAddress: string, amount: bigint, onPrepared: (txHash: string) => Promise<void>): Promise<string> {
    if (this.failForwards) throw new Error("watchtower key has no spendable cells");
    const txHash = "0x" + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
    await onPrepared(txHash);
    this.forwards.push({ to: toAddress, amount, txHash });
    return txHash;
  }
}
