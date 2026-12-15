/**
 * Independent check of an Ownd licence from public CKB data alone (testnet or mainnet, from the client given). Ownd deploys no contracts of its own: it
 * uses the standard secp256k1 lock, the Spore protocol (licences) and Fiber's channel scripts. For a licence
 * transaction this proves:
 *   1. the Spore type script is an official Spore deployment (as CCC lists it), and the code it points at
 *      really hashes to that code hash (data hash types) or is the deployment's type-id cell (type);
 *   2. the licence cell belongs to the player's own lock, and its content is Ownd's compact licence;
 *   3. the licence signature recovers to Ownd's published licence key and names that same player.
 * Used by `ops/src/verify-chain.ts` (CLI) and the MCP server's `verify_licence` tool.
 */
import { ccc } from "@ckb-ccc/core";
import { getSporeScriptInfos } from "@ckb-ccc/spore";
import { unpackToRawSporeData } from "@ckb-ccc/spore/advanced";
import { bare, CHAINS, decodeLicence, formatCkb, formatUsd, licenceMessage, SPORE_OVERHEAD_BYTES, type ChainProfile, type LicenceContent } from "@ownd/core";

/** Published in README.md: the issuer of every Ownd licence on testnet (mainnet's is CHAINS.mainnet.licencePubkey). */
export const OWND_LICENCE_PUBKEY = CHAINS.testnet.licencePubkey;

/** The chain a CCC client is on. */
export function chainOf(client: ccc.Client): ChainProfile {
  return client.addressPrefix === "ckb" ? CHAINS.mainnet : CHAINS.testnet;
}
/** The licence minted in the live testnet journey (Cube Composer, 13 Dec 2026). */
export const SAMPLE_LICENCE_TX = "0xb6d8b2c580d6f30c266f1f8bdc35c48f5bf608295b674effd663cd98547e885d";
export const DEFAULT_VERIFY_DEADLINE_MS = 30_000;

const TYPE_ID_CODE_HASH = "0x00000000000000000000000000000000000000000000000000545950455f4944";
export const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;

export interface LicenceCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface VerifiedLicence {
  game: string;
  /** Total the player paid, decimal shannons. */
  paidShannons: string;
  paidCkb: string;
  /** At the process's display rate (testnet: 1 CKB shown as 1 US cent). */
  paidUsd: string;
  issuedAt: string;
  playerLockHash: string;
  ownerAddress: string | null;
  sporeId: string;
  depositCkb: string;
}

export interface LicenceVerification {
  txHash: string;
  explorerUrl: string;
  /** True only when every check passed. */
  ok: boolean;
  checks: LicenceCheck[];
  /** The decoded licence, when the transaction carries one. */
  licence: VerifiedLicence | null;
}

export interface VerifyLicenceOptions {
  /** Overrides the issuer key (tests). */
  licencePubkey?: string;
  /** Whole verification deadline in milliseconds; on expiry the promise rejects. */
  deadlineMs?: number;
}

export class VerifyTimeoutError extends Error {
  constructor(ms: number) {
    super(`licence verification did not finish within ${ms / 1000} s (CKB RPC too slow or unreachable)`);
    this.name = "VerifyTimeoutError";
  }
}

export function explorerTxUrl(txHash: string, chain: ChainProfile = CHAINS.testnet): string {
  return `${chain.explorerTxUrl}${txHash}`;
}

/**
 * Runs every check. A licence that fails a check is a normal result (`ok: false`); an unreachable or slow RPC
 * is an error (the promise rejects), so callers can tell "not a valid licence" from "could not look".
 */
export async function verifyLicence(client: ccc.Client, txHash: string, opts: VerifyLicenceOptions = {}): Promise<LicenceVerification> {
  if (!TX_HASH_RE.test(txHash)) throw new RangeError(`not a transaction hash: ${txHash}`);
  const hash = txHash.toLowerCase() as ccc.Hex;
  const ms = opts.deadlineMs ?? DEFAULT_VERIFY_DEADLINE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new VerifyTimeoutError(ms)), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([run(client, hash, opts.licencePubkey ?? chainOf(client).licencePubkey), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function run(client: ccc.Client, txHash: ccc.Hex, licencePubkey: string): Promise<LicenceVerification> {
  const chain = chainOf(client);
  const checks: LicenceCheck[] = [];
  const check = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  const result = (licence: VerifiedLicence | null = null): LicenceVerification => ({
    txHash,
    explorerUrl: explorerTxUrl(txHash, chain),
    ok: checks.length > 0 && checks.every((c) => c.ok),
    checks,
    licence,
  });

  const res = await client.getTransaction(txHash);
  if (!res) {
    check(`transaction found on ${chain.label}`, false, `no transaction ${txHash} on ${chain.id}`);
    return result();
  }
  check(`transaction committed on ${chain.label}`, res.status === "committed", `status ${res.status}, block ${res.blockNumber ?? "?"}`);
  const tx = res.transaction;

  const infos = Object.entries(getSporeScriptInfos(client)).filter((e): e is [string, NonNullable<(typeof e)[1]>] => e[1] != null);
  const isSpore = (s: ccc.Script | undefined) => !!s && infos.some(([, i]) => i.codeHash === s.codeHash && i.hashType === s.hashType);
  const idx = tx.outputs.findIndex((o) => isSpore(o.type));
  check("an output carries an official Spore type script", idx >= 0, idx >= 0 ? `output ${idx}` : "no Spore output");
  if (idx < 0) return result();
  const out = tx.outputs[idx]!;
  const type = out.type!;
  const [version, info] = infos.find(([, i]) => i.codeHash === type.codeHash && i.hashType === type.hashType)!;
  check("Spore script matches CCC's published deployment", true, `Spore ${version}, code hash ${type.codeHash} (${type.hashType})`);

  // The code the type script runs: find the cell dep that provides it and check it from the chain.
  let codeOk = false;
  let codeDetail = "no matching cell dep found";
  for (const dep of tx.cellDeps) {
    const cell = await client.getCell(dep.outPoint);
    if (!cell) continue;
    if (type.hashType === "type" && cell.cellOutput.type && cell.cellOutput.type.hash() === type.codeHash) {
      codeOk = cell.cellOutput.type.codeHash === ccc.hexFrom(TYPE_ID_CODE_HASH);
      codeDetail = `code cell ${dep.outPoint.txHash}:${dep.outPoint.index} is a type-id deployment (${cell.outputData.length / 2 - 1} bytes of code)`;
      break;
    }
    if (type.hashType !== "type" && ccc.hashCkb(cell.outputData) === type.codeHash) {
      codeOk = true;
      codeDetail = `blake2b(code in ${dep.outPoint.txHash}:${dep.outPoint.index}) equals the code hash (${cell.outputData.length / 2 - 1} bytes)`;
      break;
    }
  }
  check("the deployed Spore code is the code the hash names", codeOk, codeDetail);
  check(
    "deployment cell deps match CCC's list",
    info.cellDeps.every((d) => tx.cellDeps.some((t) => t.outPoint.eq(d.cellDep.outPoint))),
    `${info.cellDeps.length} listed dep(s)`,
  );

  // The licence itself.
  let contentType: string;
  let content: string;
  try {
    const data = unpackToRawSporeData(tx.outputsData[idx] ?? "0x");
    contentType = data.contentType;
    content = ccc.bytesTo(data.content, "utf8");
  } catch (e) {
    check("Spore content type", false, `the Spore data does not decode: ${(e as Error).message}`);
    return result();
  }
  check("Spore content type", contentType === "application/json", contentType);
  let lic: LicenceContent;
  try {
    lic = decodeLicence(content);
  } catch {
    check("content is an Ownd licence (v1)", false, `not an Ownd licence: ${content.slice(0, 120)}`);
    return result();
  }
  const paid = BigInt(lic.n);
  const issuedAt = new Date(lic.t * 1000).toISOString();
  check("content is an Ownd licence (v1)", true, `game ${lic.g}, paid ${ccc.fixedPointToString(paid)} CKB, issued ${issuedAt}`);
  const ownerLockHash = bare(out.lock.hash());
  check("licence names the cell's owner", lic.p === ownerLockHash, `player lock hash ${ownerLockHash}`);
  const secp = await client.getKnownScript(ccc.KnownScript.Secp256k1Blake160);
  const ownerAddress = ccc.Address.fromScript(out.lock, client).toString();
  check("licence cell is held by the player's own key", out.lock.codeHash === secp.codeHash, `owner ${ownerAddress}`);
  let sigOk: boolean;
  try {
    sigOk = ccc.verifyMessageCkbSecp256k1(licenceMessage(lic), `0x${lic.s}`, licencePubkey);
  } catch {
    sigOk = false; // a malformed signature or key is a failed check, not a crash
  }
  check("signature recovers to Ownd's published licence key", sigOk, licencePubkey);
  const minDeposit = ccc.fixedPointFrom(SPORE_OVERHEAD_BYTES + new TextEncoder().encode(content).length);
  check("deposit covers the cell", out.capacity >= minDeposit, `${ccc.fixedPointToString(out.capacity)} CKB locked`);

  return result({
    game: lic.g,
    paidShannons: paid.toString(10),
    paidCkb: formatCkb(paid),
    paidUsd: formatUsd(paid),
    issuedAt,
    playerLockHash: ownerLockHash,
    ownerAddress,
    sporeId: type.args,
    depositCkb: formatCkb(out.capacity),
  });
}

/** The CLI's plain-text report. */
export function formatVerification(v: LicenceVerification): string {
  const lines = [`Licence transaction ${v.txHash}`, v.explorerUrl, ""];
  for (const c of v.checks) lines.push(`${c.ok ? "PASS" : "FAIL"}  ${c.name}`, `      ${c.detail}`);
  const failed = v.checks.filter((c) => !c.ok).length;
  lines.push("", failed ? `${failed} check(s) FAILED` : "All checks passed.");
  return lines.join("\n");
}
