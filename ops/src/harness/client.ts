/**
 * Browser side of the wallet harness: the real FiberWallet with fiber-js, driven from Playwright.
 * Bundled by server.ts with esbuild. Exposes window.harness.
 */
import { canonicalEvidence, encodeEvidenceRecord } from "@ownd/core";
import { createBrowserWallet } from "@ownd/wallet/browser";
import { runDiagnostics } from "@ownd/wallet/diagnostics";
import type { FiberWallet } from "@ownd/wallet";
import { me, register, runJourney, sponsor, type JourneyOptions } from "./journey";

const logs: string[] = [];
const log = (m: string) => {
  logs.push(`${new Date().toISOString()} ${m}`);
  console.log(m);
};

let wallet: FiberWallet | null = null;
let token: string | null = null;
const fundingMode = new URLSearchParams(location.search).get("funding") ?? "direct";

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`${url}: ${r.status} ${await r.text()}`);
  return (await r.json()) as T;
}

async function init(): Promise<void> {
  const proxy = new URLSearchParams(location.search).get("proxy");
  const cfg = await json<{ hub: { pubkey: string; address: string } }>(`/config${proxy ? `?proxy=${proxy}` : ""}`);
  wallet = createBrowserWallet({
    hub: cfg.hub,
    profileId: new URLSearchParams(location.search).get("profile") ?? "harness",
    requestFunding: async (address) => {
      log(`requesting sponsor funding for ${address} (${fundingMode})`);
      if (fundingMode === "api") {
        token ??= await register(wallet!);
        await sponsor(token);
      } else {
        await json("/fund", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) });
      }
    },
    log,
  });
  wallet.subscribe((s) => log(`status ${s.phase} link=${s.linkUp} passkey=${s.passkey} channel=${s.channel?.state ?? "-"} spendable=${s.channel?.spendable ?? "-"}`));
}

const serial = (s: unknown) => JSON.parse(JSON.stringify(s, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

(window as unknown as { harness: unknown }).harness = {
  logs,
  crossOriginIsolated: () => crossOriginIsolated,
  init,
  status: () => serial(wallet!.status()),
  start: () => wallet!.start(),
  ensureChannel: () => wallet!.ensureChannel(),
  registerPasskey: () => wallet!.registerPasskey(),
  unlock: () => wallet!.unlock(),
  stop: () => wallet!.stop(),
  async journey(slug: string, paidMinutes: number | "all", budgetCents?: number) {
    token ??= await register(wallet!);
    const r = await runJourney(wallet!, { slug, paidMinutes, token, log, ...(budgetCents ? { budgetCents } : {}) } satisfies JourneyOptions);
    return serial(r);
  },
  me: async () => serial(await me(token!)),
  async diagnostics() {
    const cfg = await json<{ hub: { pubkey: string; address: string } }>("/config");
    return runDiagnostics({ hub: cfg.hub, bootNode: true });
  },
  async payOne(minute: number) {
    const inv = await json<{ invoice: string; paymentHash: string; hopHints: never[]; maxFeeRate: string }>("/invoice", { method: "POST" });
    const evidence = canonicalEvidence({ v: 1, session: "harness", game: "harness", minute, active_s: minute * 60, last_input_at: Date.now(), level: null, prev_payment_hash: null });
    const sig = await wallet!.signMessage(evidence);
    const t0 = performance.now();
    const sent = await wallet!.pay({ invoice: inv.invoice, paymentHash: inv.paymentHash, hopHints: inv.hopHints, maxFeeRate: inv.maxFeeRate, customRecords: { "0x1": encodeEvidenceRecord(evidence, sig.signature) } });
    let out = sent;
    const giveUpAt = performance.now() + 120_000;
    while (out.status !== "Success" && out.status !== "Failed") {
      if (performance.now() > giveUpAt) return serial({ ...out, status: "Timeout", ms: performance.now() - t0, devStatus: "unknown" });
      await new Promise((r) => setTimeout(r, 200));
      out = (await wallet!.getPayment(inv.paymentHash)) ?? out;
    }
    const ms = performance.now() - t0;
    const dev = await json<{ status: string }>(`/invoice/${inv.paymentHash}`);
    return serial({ ...out, ms, devStatus: dev.status, signType: sig.signType });
  },
};
