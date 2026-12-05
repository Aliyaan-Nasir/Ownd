import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { VAR_DIR } from "./paths";

/**
 * PID ledger. Every process Ownd tooling starts is recorded in var/pids/<name>.pid and var/pids/ledger.log.
 * Processes are only ever stopped by a recorded PID whose command line still contains `marker`,
 * so a process belonging to another project on this machine is never touched.
 */
const PID_DIR = join(VAR_DIR, "pids");

function pidFile(name: string): string {
  return join(PID_DIR, `${name}.pid`);
}

export function commandOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

export function runningPid(name: string, marker: string): number | null {
  if (!existsSync(pidFile(name))) return null;
  const pid = Number(readFileSync(pidFile(name), "utf8").trim());
  const cmd = Number.isInteger(pid) ? commandOf(pid) : null;
  return cmd && cmd.includes(marker) ? pid : null;
}

export function startDetached(opts: {
  name: string;
  command: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  logFile: string;
  marker: string;
}): number {
  const existing = runningPid(opts.name, opts.marker);
  if (existing) return existing;
  mkdirSync(PID_DIR, { recursive: true });
  const out = openSync(opts.logFile, "a");
  const child = spawn(opts.command, opts.args, {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    detached: true,
    stdio: ["ignore", out, out],
  });
  child.unref();
  if (!child.pid) throw new Error(`failed to start ${opts.name}`);
  writeFileSync(pidFile(opts.name), String(child.pid));
  appendFileSync(
    join(PID_DIR, "ledger.log"),
    `${new Date().toISOString()} start ${opts.name} pid=${child.pid} ${opts.command} ${opts.args.join(" ")}\n`,
  );
  return child.pid;
}

export async function stopRecorded(name: string, marker: string, timeoutMs = 20_000): Promise<boolean> {
  const pid = runningPid(name, marker);
  if (!pid) {
    rmSync(pidFile(name), { force: true });
    return false;
  }
  process.kill(pid, "SIGTERM");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && commandOf(pid)) await new Promise((r) => setTimeout(r, 250));
  if (commandOf(pid)) process.kill(pid, "SIGKILL");
  rmSync(pidFile(name), { force: true });
  appendFileSync(join(PID_DIR, "ledger.log"), `${new Date().toISOString()} stop ${name} pid=${pid}\n`);
  return true;
}
