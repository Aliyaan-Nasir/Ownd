/**
 * Manages Ownd's local fnn v0.10.1 testnet nodes.
 * Usage: tsx src/nodes.ts <start|stop|status|config|prepare> [hub dev1 dev2 playersim wt rhub rdev hub-main dev-main wt-main]
 * Never restart a node during live play: stop issuing invoices and wait for no pending TLCs first.
 */
import { join } from "node:path";
import { FNN_BIN, NODES, fnnPassword, nodeDir, prepareNode, renderConfig, type NodeSpec } from "./lib/fnn";
import { runningPid, startDetached, stopRecorded } from "./lib/procs";

const [cmd = "status", ...names] = process.argv.slice(2);
const specs: NodeSpec[] = (names.length ? names : ["hub", "dev1", "dev2"]).map((n) => {
  const spec = NODES[n as NodeSpec["name"]];
  if (!spec) throw new Error(`unknown node ${n}`);
  return spec;
});

async function rpc(port: number, method: string, params: unknown[] = []): Promise<unknown> {
  const res = await fetch(`http://127.0.0.1:${port}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(5000),
  });
  const body = (await res.json()) as { result?: unknown; error?: unknown };
  if (body.error) throw new Error(JSON.stringify(body.error));
  return body.result;
}

for (const spec of specs) {
  const dir = nodeDir(spec.name);
  const marker = dir;
  if (cmd === "config") {
    console.log(renderConfig(spec));
  } else if (cmd === "prepare") {
    // Writes config.yml and the first-run key only (a host that runs fnn under systemd starts it itself).
    console.log(`${spec.name}: prepared ${prepareNode(spec)}`);
  } else if (cmd === "start") {
    prepareNode(spec);
    const pid = startDetached({
      name: `fnn-${spec.name}`,
      command: FNN_BIN,
      args: ["-c", join(dir, "config.yml"), "-d", dir],
      cwd: dir,
      env: { FIBER_SECRET_KEY_PASSWORD: fnnPassword(), RUST_LOG: process.env.RUST_LOG ?? "info" },
      logFile: join(dir, "fnn.log"),
      marker,
    });
    console.log(`${spec.name}: pid ${pid}, p2p ${spec.p2p}, rpc ${spec.rpc}`);
  } else if (cmd === "stop") {
    console.log(`${spec.name}: ${(await stopRecorded(`fnn-${spec.name}`, marker)) ? "stopped" : "not running"}`);
  } else if (cmd === "status") {
    const pid = runningPid(`fnn-${spec.name}`, marker);
    let info: string;
    try {
      const r = (await rpc(spec.rpc, "node_info")) as { pubkey: string; channel_count: string; peers_count: string; addresses: string[] };
      info = `pubkey ${r.pubkey} channels ${BigInt(r.channel_count)} peers ${BigInt(r.peers_count)} addrs ${r.addresses?.join(",")}`;
    } catch (e) {
      info = `rpc error: ${(e as Error).message.slice(0, 120)}`;
    }
    console.log(`${spec.name}: ${pid ? `pid ${pid}` : "stopped"} | ${info}`);
  } else {
    throw new Error(`unknown command ${cmd}`);
  }
}
