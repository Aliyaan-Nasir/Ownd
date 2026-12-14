/**
 * Idempotent first-run setup for a fresh checkout (called by `pnpm dev`):
 * downloads fnn v0.10.1 for this platform, creates operator keys, claims testnet CKB from the public
 * faucet when the treasury is low, funds the hub and developer nodes, and splits the hub's balance into
 * many cells so it can accept several player channels at once.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import { ROLES, ensureKey, ensurePlayTokenKey } from "./lib/keys";
import { FNN_BIN } from "./lib/fnn";
import { VAR_DIR } from "./lib/paths";
import { signer, testnetClient, transfer } from "./lib/ckb";

const FNN_VERSION = "v0.10.1";
const CKB = 100_000_000n;

function platformAsset(): string {
  const arch = process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : null;
  const os = process.platform === "darwin" ? "darwin" : process.platform === "linux" ? "linux" : null;
  if (!arch || !os) throw new Error(`no fnn ${FNN_VERSION} build for ${process.platform}/${process.arch}`);
  return `fnn_${FNN_VERSION}-${arch}-${os}-portable.tar.gz`;
}

export async function ensureFnn(): Promise<void> {
  if (existsSync(FNN_BIN)) return;
  const asset = platformAsset();
  const dir = join(VAR_DIR, "downloads", `fnn-${FNN_VERSION}`);
  mkdirSync(dir, { recursive: true });
  const tar = join(dir, asset);
  console.log(`downloading ${asset} from the nervosnetwork/fiber GitHub release`);
  const res = await fetch(`https://github.com/nervosnetwork/fiber/releases/download/${FNN_VERSION}/${asset}`);
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  const { writeFileSync } = await import("node:fs");
  writeFileSync(tar, Buffer.from(await res.arrayBuffer()));
  execFileSync("tar", ["xzf", tar, "-C", dir]);
  const found = readdirSync(dir, { recursive: true, withFileTypes: true }).find((e) => e.isFile() && e.name === "fnn");
  if (!found) throw new Error("fnn binary not found in the release archive");
  mkdirSync(join(VAR_DIR, "bin"), { recursive: true });
  copyFileSync(join(found.parentPath, "fnn"), FNN_BIN);
  chmodSync(FNN_BIN, 0o755);
  if (process.platform === "darwin") {
    try {
      execFileSync("xattr", ["-d", "com.apple.quarantine", FNN_BIN], { stdio: "ignore" });
    } catch {
      // not quarantined
    }
  }
  console.log(execFileSync(FNN_BIN, ["--version"], { encoding: "utf8" }).trim());
}

async function claimFaucet(address: string): Promise<void> {
  const res = await fetch("https://faucet-api.nervos.org/claim_events", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ claim_event: { address_hash: address, amount: "300000" } }),
  });
  if (!res.ok) throw new Error(`faucet refused the claim: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
}

export async function ensureFunds(): Promise<void> {
  for (const role of ROLES) ensureKey(role);
  ensurePlayTokenKey();
  const client = testnetClient();
  const treasury = signer("treasury", client);
  const treasuryAddress = await treasury.getRecommendedAddress();
  if ((await treasury.getBalance()) < 60_000n * CKB) {
    console.log(`treasury low: claiming 300,000 testnet CKB from the faucet for ${treasuryAddress}`);
    await claimFaucet(treasuryAddress);
    for (let i = 0; (await treasury.getBalance()) < 60_000n * CKB; i++) {
      if (i > 60) throw new Error("faucet funds did not arrive within 5 minutes");
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  const targets: Array<[(typeof ROLES)[number], bigint, string]> = [
    ["hub", 20_000n * CKB, "45000"],
    ["dev1", 500n * CKB, "2000"],
    ["dev2", 500n * CKB, "2000"],
  ];
  for (const [role, min, amount] of targets) {
    const s = signer(role, client);
    if ((await s.getBalance()) < min) {
      console.log(`funding ${role} with ${amount} CKB`);
      await transfer(treasury, await s.getRecommendedAddress(), amount);
    }
  }
  const hub = signer("hub", client);
  const lock = (await hub.getRecommendedAddressObj()).script;
  let cells = 0;
  for await (const _ of client.findCellsByLock(lock, null, true)) if (++cells >= 40) break;
  if (cells < 40) {
    console.log("splitting the hub balance into 120 cells of 200 CKB");
    const tx = ccc.Transaction.from({ outputs: Array.from({ length: 120 }, () => ({ lock, capacity: 200n * CKB })) });
    await tx.completeInputsByCapacity(hub);
    await tx.completeFeeBy(hub, 1000);
    await client.waitTransaction(await hub.sendTransaction(tx), 1, 180_000);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await ensureFnn();
  await ensureFunds();
  console.log("setup complete");
}
