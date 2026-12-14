/**
 * One command for the whole local stack on CKB testnet:
 * fnn hub and two developer nodes, hub-to-developer channels, bundled games, database seed, and the
 * API, game host and web app as single processes in the PID ledger.
 * Usage: pnpm dev            (start everything that is not running)
 *        pnpm dev stop       (stop the app services; fnn nodes keep running)
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { NODES, FNN_BIN, fnnPassword, nodeDir, prepareNode } from "./lib/fnn";
import { PORTS } from "./lib/ports";
import { ROOT, VAR_DIR } from "./lib/paths";
import { runningPid, startDetached } from "./lib/procs";
import { node, sleep } from "./lib/topology";
import { importBundledGames } from "./games";
import { SERVICES, apiEnv, startService, stopService } from "./svc";
import { ensureFnn, ensureFunds } from "./setup";

const cmd = process.argv[2] ?? "up";
const appServices = ["api", "gamehost", ...("web" in SERVICES ? ["web"] : [])];

if (cmd === "stop") {
  for (const s of appServices) console.log(`${s}: ${(await stopService(s)) ? "stopped" : "not running"}`);
  process.exit(0);
}

await ensureFnn();
await ensureFunds();
if (!existsSync(FNN_BIN)) throw new Error("fnn binary missing");
for (const name of ["hub", "dev1", "dev2"] as const) {
  const spec = NODES[name];
  const dir = nodeDir(name);
  if (!runningPid(`fnn-${name}`, dir)) {
    prepareNode(spec);
    startDetached({ name: `fnn-${name}`, command: FNN_BIN, args: ["-c", join(dir, "config.yml"), "-d", dir], cwd: dir, env: { FIBER_SECRET_KEY_PASSWORD: fnnPassword() }, logFile: join(dir, "fnn.log"), marker: dir });
    console.log(`started fnn ${name}`);
  }
}
for (const name of ["hub", "dev1", "dev2"] as const) {
  for (let i = 0; ; i++) {
    try {
      await node(name).nodeInfo();
      break;
    } catch (e) {
      if (i > 30) throw new Error(`fnn ${name} did not come up: ${(e as Error).message}`, { cause: e });
      await sleep(1000);
    }
  }
}
console.log("fnn nodes up; checking hub channels to developer nodes");
execFileSync(process.execPath, ["--no-deprecation", "--import", "tsx", join(ROOT, "ops/src/provision.ts")], { stdio: "inherit", cwd: join(ROOT, "ops") });

await importBundledGames(join(VAR_DIR, "games"));
execFileSync(process.execPath, ["--no-deprecation", "--import", "tsx", "src/seed.ts"], { stdio: "inherit", cwd: join(ROOT, "apps/api"), env: { ...process.env, ...apiEnv() } });

for (const s of appServices) console.log(`${s}: pid ${startService(s)}`);
console.log(`
Ownd is starting on CKB testnet:
  Site and library http://localhost:${PORTS.web}
  Developer portal http://localhost:${PORTS.web}/dev
  API health       http://localhost:${PORTS.api}/api/health
  Games            http://<slug>.games.localhost:${PORTS.gamehost}
Logs in var/*.log; stop with: pnpm dev stop`);
