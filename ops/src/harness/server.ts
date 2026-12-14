/**
 * Wallet harness server: a cross-origin-isolated page running the real fiber-js wallet against the
 * local testnet hub, plus test-only endpoints for sponsor funding and developer invoices.
 * Usage: tsx src/harness/server.ts   (listens on PORTS.harness)
 */
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { ckb, maxFeeRatePerThousand, splitCharge } from "@ownd/core";
import { isReady } from "@ownd/fiber";
import { PORTS } from "../lib/ports";
import { signer, testnetClient, transfer } from "../lib/ckb";
import { node, peerAddresses } from "../lib/topology";

const port = Number(process.env.HARNESS_PORT ?? PORTS.harness);
/** The page's /api calls are proxied here (default: the e2e API instance). */
const apiBase = process.env.HARNESS_API ?? `http://127.0.0.1:${PORTS.e2eApi}`;
const hub = node("hub");
const dev = node("dev1");
const [hubInfo, devInfo] = await Promise.all([hub.nodeInfo(), dev.nodeInfo()]);
const hubWs = peerAddresses("hub").ws;

const bundle = await build({
  entryPoints: [fileURLToPath(new URL("./client.ts", import.meta.url))],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  write: false,
  logLevel: "warning",
});
const js = bundle.outputFiles[0]!.text;
console.log(`harness bundle ${(js.length / 1e6).toFixed(1)} MB`);

const html = `<!doctype html><meta charset="utf-8"><title>Ownd wallet harness</title><body><pre id="out">harness</pre><script type="module" src="/wallet.js"></script>`;
const isolation = { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" };
const client = testnetClient();
let fundQueue: Promise<unknown> = Promise.resolve();

createServer(async (req, res) => {
  const send = (status: number, body: unknown, type = "application/json") => {
    res.writeHead(status, { "content-type": type, ...isolation });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };
  try {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname.startsWith("/api/")) {
      const body = req.method === "GET" || req.method === "HEAD" ? undefined : await new Promise<string>((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(b)); });
      const headers: Record<string, string> = {};
      for (const h of ["authorization", "content-type", "x-visitor-id"]) if (req.headers[h]) headers[h] = String(req.headers[h]);
      const up = await fetch(apiBase + url.pathname + url.search, { method: req.method, headers, body: body || undefined });
      res.writeHead(up.status, { "content-type": up.headers.get("content-type") ?? "application/json", ...isolation });
      res.end(Buffer.from(await up.arrayBuffer()));
      return;
    }
    if (req.method === "GET" && url.pathname === "/") return send(200, html, "text/html; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/wallet.js") return send(200, js, "text/javascript");
    if (req.method === "GET" && url.pathname === "/config") {
      // ?proxy=<port> makes the browser dial the hub through a chaos proxy (network-cut drills).
      const proxyPort = url.searchParams.get("proxy");
      const address = proxyPort && /^\d+$/.test(proxyPort) ? hubWs.replace(/\/tcp\/\d+\//, `/tcp/${proxyPort}/`) : hubWs;
      return send(200, { hub: { pubkey: hubInfo.pubkey, address } });
    }
    if (req.method === "POST" && url.pathname === "/fund") {
      const body = JSON.parse(await new Promise<string>((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(b)); })) as { address: string };
      const job = fundQueue.then(() => transfer(signer("treasury", client), body.address, "1100"));
      fundQueue = job.catch(() => undefined);
      return send(200, { txHash: await job });
    }
    if (req.method === "POST" && url.pathname === "/invoice") {
      const split = splitCharge(ckb(3));
      const inv = await dev.newInvoice({ amount: split.invoiceAmount, currency: "Fibt", description: "ownd:harness", expirySeconds: 300, paymentPreimage: "0x" + randomBytes(32).toString("hex"), allowTrampolineRouting: true });
      const ch = (await hub.listChannels({ pubkey: devInfo.pubkey })).find(isReady)!;
      return send(200, {
        invoice: inv.invoice_address,
        paymentHash: inv.invoice.data.payment_hash,
        hopHints: [{ pubkey: hubInfo.pubkey, channel_outpoint: ch.channel_outpoint, fee_rate: ch.tlc_fee_proportional_millionths, tlc_expiry_delta: ch.tlc_expiry_delta }],
        maxFeeRate: "0x" + maxFeeRatePerThousand().toString(16),
      });
    }
    const m = /^\/invoice\/(0x[0-9a-f]{64})$/.exec(url.pathname);
    if (req.method === "GET" && m) return send(200, { status: (await dev.getInvoice(m[1]!)).status });
    send(404, { error: "not found" });
  } catch (e) {
    send(500, { error: (e as Error).message });
  }
}).listen(port, "127.0.0.1", () => console.log(`harness on http://localhost:${port}`));
