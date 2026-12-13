/**
 * Device diagnostics for the phone tests (fiber-js on phones is unverified).
 * Runs every capability the wallet needs, in order, and reports each step with timing, so a tester can
 * read the result aloud or send a screenshot. The optional node step boots a throwaway fiber-js node and
 * dials the hub; it never funds anything.
 */
import { prfSupport } from "./passkey";
import { CHAINS, type NetworkId } from "@ownd/core";
import { nodeConfig, randomSecretKey } from "./browser";
import { fiberErrorMessage, type FiberLike } from "./fiber-wallet";

export interface DiagnosticStep {
  name: string;
  ok: boolean;
  detail: string;
  ms: number;
}

export interface DiagnosticsOptions {
  hub?: { pubkey: string; address: string };
  ckbRpcUrl?: string;
  network?: NetworkId;
  /**
   * After reaching the hub, keep the node connected this long and sample the link every 2 s (re-dialling like the
   * wallet does), to see how the browser treats a background tab: how long it was hidden, whether the hub link held,
   * and the longest gap between timer ticks (throttling).
   */
  holdMs?: number;
  /** Boot a throwaway node and dial the hub (takes a few seconds and downloads 16 MB). */
  bootNode?: boolean;
  onStep?: (s: DiagnosticStep) => void;
}

export async function runDiagnostics(o: DiagnosticsOptions = {}): Promise<DiagnosticStep[]> {
  const steps: DiagnosticStep[] = [];
  const step = async (name: string, fn: () => Promise<string> | string): Promise<boolean> => {
    const t = performance.now();
    let ok = true;
    let detail: string;
    try {
      detail = await fn();
    } catch (e) {
      ok = false;
      detail = fiberErrorMessage(e);
    }
    const s = { name, ok, detail, ms: Math.round(performance.now() - t) };
    steps.push(s);
    o.onStep?.(s);
    return ok;
  };

  await step("Browser", () => navigator.userAgent);
  await step("Secure context", () => {
    if (!isSecureContext) throw new Error("not a secure context (needs HTTPS)");
    return "yes";
  });
  const isolated = await step("Cross-origin isolated", () => {
    if (!crossOriginIsolated) throw new Error("no: COOP/COEP headers missing or not honoured");
    return "yes";
  });
  await step("SharedArrayBuffer", () => {
    if (typeof SharedArrayBuffer === "undefined") throw new Error("missing");
    new SharedArrayBuffer(1024);
    return "available";
  });
  await step("Web Workers", () => {
    if (typeof Worker === "undefined") throw new Error("missing");
    return "available";
  });
  await step("Web Locks", () => {
    if (!navigator.locks) throw new Error("missing (two tabs could run one wallet)");
    return "available";
  });
  await step("IndexedDB", async () => {
    await new Promise<void>((resolve, reject) => {
      const r = indexedDB.open("ownd-diagnostics", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("x");
      r.onsuccess = () => {
        r.result.close();
        indexedDB.deleteDatabase("ownd-diagnostics");
        resolve();
      };
      r.onerror = () => reject(r.error ?? new Error("open failed"));
    });
    return "read and write OK";
  });
  await step("Storage estimate", async () => {
    const e = await navigator.storage?.estimate?.();
    return e ? `${Math.round((e.quota ?? 0) / 1e6)} MB quota, persisted ${await navigator.storage.persisted?.()}` : "unknown";
  });
  await step("Passkey with PRF", async () => {
    const s = await prfSupport();
    if (s === "unsupported") throw new Error("not supported here (the wallet would fall back to device-only keys)");
    return s === "supported" ? "supported" : "unknown until a passkey is created";
  });
  await step("WebAssembly", () => {
    if (typeof WebAssembly === "undefined") throw new Error("missing");
    return "available";
  });

  if (o.bootNode && isolated) {
    const network = o.network ?? "testnet";
    let fiber: (FiberLike & { getDefaultConfig(n: NetworkId, u: string): string }) | null = null;
    const booted = await step("Start a Fiber node", async () => {
      const { Fiber } = await import("@nervosnetwork/fiber-js");
      fiber = new Fiber() as unknown as FiberLike & { getDefaultConfig(n: NetworkId, u: string): string };
      await fiber.start(nodeConfig(fiber, network, o.ckbRpcUrl ?? CHAINS[network].ckbRpcUrls[0]!), randomSecretKey(), randomSecretKey(), undefined, "error", `ownd:diagnostics:${Date.now()}`);
      const info = (await fiber.invokeCommand("node_info", [])) as { chain_hash: string };
      if (info.chain_hash !== CHAINS[network].chainHash) throw new Error("node is on the wrong network");
      return `running on ${network}`;
    });
    if (booted && o.hub) {
      await step("Reach the Ownd hub", async () => {
        await fiber!.invokeCommand("connect_peer", [{ address: o.hub!.address, pubkey: o.hub!.pubkey.replace(/^0x/, ""), save: false }]);
        for (let i = 0; i < 30; i++) {
          const peers = (await fiber!.invokeCommand("list_peers", [])) as { peers: Array<{ pubkey: string }> };
          if (peers.peers.some((p) => p.pubkey.replace(/^0x/, "") === o.hub!.pubkey.replace(/^0x/, ""))) return `connected after ${i * 500} ms`;
          await new Promise((r) => setTimeout(r, 500));
        }
        throw new Error("no connection within 15 s");
      });
      if (o.holdMs && o.holdMs > 0) {
        await step("Stays connected in a background tab", async () => {
          const hubKey = o.hub!.pubkey.replace(/^0x/, "");
          const end = performance.now() + o.holdMs!;
          let checks = 0;
          let up = 0;
          let redials = 0;
          let hiddenMs = 0;
          let longestGap = 0;
          let downSince: number | null = null;
          let longestDown = 0;
          let last = performance.now();
          while (performance.now() < end) {
            await new Promise((r) => setTimeout(r, 2000));
            const now = performance.now();
            const gap = now - last;
            longestGap = Math.max(longestGap, gap);
            if (typeof document !== "undefined" && document.visibilityState === "hidden") hiddenMs += gap;
            last = now;
            checks++;
            const peers = (await fiber!.invokeCommand("list_peers", [])) as { peers: Array<{ pubkey: string }> };
            if (peers.peers.some((p) => p.pubkey.replace(/^0x/, "") === hubKey)) {
              up++;
              if (downSince !== null) longestDown = Math.max(longestDown, now - downSince);
              downSince = null;
            } else {
              downSince ??= now;
              redials++;
              await fiber!.invokeCommand("connect_peer", [{ address: o.hub!.address, pubkey: hubKey, save: false }]).catch(() => undefined);
            }
          }
          if (downSince !== null) longestDown = Math.max(longestDown, performance.now() - downSince);
          const detail = `hidden ${Math.round(hiddenMs / 1000)} of ${Math.round(o.holdMs! / 1000)} s; hub linked at ${up} of ${checks} checks (${redials} re-dials, longest outage ${(longestDown / 1000).toFixed(1)} s); longest timer gap ${(longestGap / 1000).toFixed(1)} s`;
          // fiber-lib force-closes a channel with a TLC unacknowledged for 30 s: a longer outage would matter mid-payment.
          if (longestDown >= 28_000) throw new Error(detail);
          return detail;
        });
      }
    }
    if (fiber) await (fiber as FiberLike).stop().catch(() => undefined);
  }
  return steps;
}
