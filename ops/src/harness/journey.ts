/**
 * The core player journey through the real API and the real fiber-js wallet, without the UI:
 * register with a signed nonce, start a session, sponsor and open the channel, pay every paid minute
 * one ahead with signed evidence, reach the price, mint and confirm the Spore licence, then pay a
 * second developer's game over the same channel. Runs in the harness page (browser).
 */
import { authMessage, canonicalEvidence, encodeEvidenceRecord, type Evidence, type MinuteInvoice } from "@ownd/core";
import type { FiberWallet } from "@ownd/wallet";

export interface JourneyOptions {
  slug: string;
  /** How many paid minutes to pay; "all" pays until the game is owned. */
  paidMinutes: number | "all";
  /** Raise the daily budget first (whole cents), as a player does with the presets. */
  budgetCents?: number;
  token?: string;
  log: (m: string) => void;
}

export interface JourneyResult {
  token: string;
  slug: string;
  sessionId: string;
  paid: Array<{ minute: number; hash: string; ms: number; fee: string }>;
  ownedAt: number | null;
  licence: { txHash: string; sporeId: string; depositCkb: number } | null;
  receipt: unknown;
}

const deviceId = `harness-${Math.random().toString(36).slice(2, 10)}`;
const visitorId = `v-${Math.random().toString(36).slice(2, 12)}`;

async function api<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("x-visitor-id", visitorId);
  if (init.body) headers.set("content-type", "application/json");
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  const r = await fetch(path, { ...init, headers });
  const text = await r.text();
  if (!r.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${r.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as T;
}

export async function register(wallet: FiberWallet): Promise<string> {
  const { nonce } = await api<{ nonce: string }>("/api/auth/nonce", { method: "POST" });
  const signature = await wallet.signMessage(authMessage(nonce, "player"));
  const st = wallet.status();
  const r = await api<{ token: string }>("/api/players", {
    method: "POST",
    body: JSON.stringify({ nonce, ckbAddress: st.ckbAddress, nodePubkey: st.nodePubkey, signature, adultConfirmed: true }),
  });
  return r.token;
}

export async function sponsor(token: string): Promise<void> {
  await api("/api/sponsor", { method: "POST", token, body: "{}" });
}

export async function runJourney(wallet: FiberWallet, o: JourneyOptions): Promise<JourneyResult> {
  const token = o.token ?? (await register(wallet));
  if (o.budgetCents) {
    const dailyLimit = (BigInt(o.budgetCents) * 100_000_000n).toString();
    await api("/api/me/budget", { method: "PUT", token, body: JSON.stringify({ dailyLimit }) });
    o.log(`daily budget raised to ${o.budgetCents} cents`);
  }
  const session = await api<{ sessionId: string; meter: { minuteMs: number; freeMinutes: number; paidMinutesToOwn: number }; progress: { paidMinutes: number; creditsUsed: number } }>(
    "/api/sessions",
    { method: "POST", token, body: JSON.stringify({ slug: o.slug, deviceId, arm: "A" }) },
  );
  const { minuteMs, freeMinutes, paidMinutesToOwn } = session.meter;
  o.log(`session ${session.sessionId} on ${o.slug}: minute ${minuteMs} ms, free ${freeMinutes}, paid to own ${paidMinutesToOwn}, already paid ${session.progress.paidMinutes}`);
  // Keep the session alive while the wallet opens its channel, as the page does during free play:
  // play until the free-minute boundary, then report the wallet-setup pause.
  const started = Date.now();
  const freeMs = freeMinutes * minuteMs;
  const beat = async () => {
    const played = Math.min(Date.now() - started, freeMs);
    await api(`/api/sessions/${session.sessionId}/heartbeat`, {
      method: "POST",
      token,
      body: JSON.stringify({ activeMs: played, minute: Math.min(Math.floor(played / minuteMs), freeMinutes - 1), lastInputAt: Date.now(), level: null, paused: played >= freeMs ? ["wallet-setup"] : [] }),
    }).catch((e) => o.log(`heartbeat: ${(e as Error).message}`));
  };
  const timer = setInterval(() => void beat(), 5_000);
  try {
    await beat();
    await wallet.ensureChannel();
  } finally {
    clearInterval(timer);
  }
  const paid: JourneyResult["paid"] = [];
  let prevHash: string | null = null;
  const already = session.progress.paidMinutes;
  const target = o.paidMinutes === "all" ? paidMinutesToOwn - already : Math.min(o.paidMinutes, paidMinutesToOwn - already);
  for (let k = 0; k < target; k++) {
    const minute = freeMinutes + already + session.progress.creditsUsed + k;
    // Pay ahead at 75% of the previous minute, as the page does at second 45.
    const activeMs = (minute - 1) * minuteMs + Math.floor(minuteMs * 0.75);
    await api(`/api/sessions/${session.sessionId}/heartbeat`, {
      method: "POST",
      token,
      body: JSON.stringify({ activeMs, minute: minute - 1, lastInputAt: Date.now(), level: null, paused: [] }),
    });
    const evidence: Evidence = { v: 1, session: session.sessionId, game: o.slug, minute, active_s: Math.floor(activeMs / 1000), last_input_at: Date.now(), level: null, prev_payment_hash: prevHash };
    const canonical = canonicalEvidence(evidence);
    const signature = await wallet.signMessage(canonical);
    const res: MinuteInvoice | { kind: "credit" | "covered" } = await api<MinuteInvoice | { kind: "credit" | "covered" }>("/api/minutes", {
      method: "POST",
      token,
      body: JSON.stringify({ sessionId: session.sessionId, minute, evidence, signature }),
    });
    if (res.kind !== "invoice") throw new Error(`minute ${minute}: expected an invoice, got ${res.kind}`);
    const t0 = performance.now();
    let out = await wallet.pay({ invoice: res.invoice, paymentHash: res.paymentHash, hopHints: res.hopHints, maxFeeRate: res.maxFeeRate, customRecords: { "0x1": encodeEvidenceRecord(canonical, signature.signature) } });
    while (out.status !== "Success" && out.status !== "Failed") {
      await new Promise((r) => setTimeout(r, 150));
      out = (await wallet.getPayment(res.paymentHash)) ?? out;
    }
    await api(`/api/minutes/${res.paymentHash}/result`, {
      method: "POST",
      token,
      body: JSON.stringify({ status: out.status, fee: out.fee === null ? null : out.fee.toString(), preimage: out.preimage, error: out.error }),
    });
    if (out.status !== "Success") throw new Error(`minute ${minute} failed: ${out.error}`);
    paid.push({ minute, hash: res.paymentHash, ms: Math.round(performance.now() - t0), fee: String(out.fee) });
    prevHash = res.paymentHash;
    if (k === 0 || (k + 1) % 10 === 0) o.log(`paid minute ${minute} (${k + 1}/${target}) in ${paid.at(-1)!.ms} ms`);
  }
  const me = await api<{ progress: Array<{ slug: string; ownedAt: number | null; paidMinutes: number; paidShannons: string }> }>("/api/me", { token });
  const prog = me.progress.find((p) => p.slug === o.slug);
  o.log(`progress: ${JSON.stringify(prog)}`);
  let licence: JourneyResult["licence"] = null;
  if (prog?.ownedAt) {
    const prep = await api<{ content: string; depositCkb: number }>(`/api/licences/${o.slug}/prepare`, { method: "POST", token, body: "{}" });
    o.log(`licence prepared: ${prep.content.length} bytes, deposit ${prep.depositCkb} CKB`);
    const mint = await wallet.mintLicence(prep.content);
    o.log(`licence minted: tx ${mint.txHash} spore ${mint.sporeId}`);
    await api(`/api/licences/${o.slug}/confirm`, { method: "POST", token, body: JSON.stringify(mint) });
    licence = { ...mint, depositCkb: prep.depositCkb };
  }
  const end = await api<{ receipt: unknown }>(`/api/sessions/${session.sessionId}/end`, {
    method: "POST",
    token,
    body: JSON.stringify({ reason: prog?.ownedAt ? "owned" : "quit", activeMs: (freeMinutes + (prog?.paidMinutes ?? 0)) * minuteMs }),
  });
  return { token, slug: o.slug, sessionId: session.sessionId, paid, ownedAt: prog?.ownedAt ?? null, licence, receipt: end.receipt };
}

export async function me(token: string): Promise<unknown> {
  return api("/api/me", { token });
}
