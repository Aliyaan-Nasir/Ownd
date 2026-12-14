"use client";

/**
 * Phone check: runs every capability the in-page wallet needs as soon as the page opens, then sends the
 * results to Ownd and shows a short code. The tester only opens the link and waits; nothing is funded.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { DiagnosticStep } from "@ownd/wallet/diagnostics";
import { getApi } from "../../lib/api";
import { Logo } from "../Logo";
import { Button, Icon, NetworkLabel } from "../ui";
import s from "./check.module.css";
import { CKB_RPC_URL, IS_MOCK, NETWORK } from "../../lib/env";

type Verdict = "ready" | "no-passkey" | "blocked";
type Sent = { state: "idle" | "sending" } | { state: "sent"; code: string } | { state: "failed"; message: string };

/** Without these the wallet cannot run at all; the passkey only changes how the keys are protected. */
const REQUIRED = ["Secure context", "Cross-origin isolated", "SharedArrayBuffer", "Web Workers", "IndexedDB", "WebAssembly", "Start a Fiber node", "Reach the Ownd hub", "Reach the Ownd API"];
const TOTAL_STEPS = 12;

export function verdictOf(steps: DiagnosticStep[]): Verdict {
  if (steps.some((x) => !x.ok && REQUIRED.includes(x.name))) return "blocked";
  if (steps.some((x) => !x.ok && x.name === "Passkey with PRF")) return "no-passkey";
  return "ready";
}

/** What a failed check means for the wallet, in plain words; the browser's own error follows as detail. */
const FAILED: Record<string, string> = {
  "Secure context": "This page is not on a secure (https) address, so the wallet cannot start.",
  "Cross-origin isolated": "The browser did not isolate this page, which the wallet needs to run.",
  SharedArrayBuffer: "This browser does not offer the shared memory the wallet needs.",
  "Web Workers": "This browser cannot run the wallet in the background of the page.",
  "Web Locks": "This browser cannot keep two tabs from running one wallet.",
  IndexedDB: "This browser cannot store the wallet's data.",
  "Storage estimate": "The browser did not say how much space the wallet may use.",
  "Passkey with PRF": "This browser cannot protect the keys with a passkey.",
  WebAssembly: "This browser cannot run WebAssembly, which the wallet's node is built with.",
  "Start a Fiber node": "The wallet's Fiber node did not start in this browser.",
  "Reach the Ownd hub": "The wallet's node could not connect to the Ownd hub.",
  "Stays connected in a background tab": "The link to the Ownd hub did not hold while the tab was in the background.",
  "Reach the Ownd API": "This page could not reach Ownd's servers.",
  "Run the checks": "The checks could not run in this browser.",
};

const VERDICT_COPY: Record<Verdict, { title: string; body: string }> = {
  ready: { title: "This phone can run the Ownd wallet", body: "Every required check passed, and passkey protection works. A real game should play and pay here." },
  "no-passkey": { title: "The wallet runs, without passkey protection", body: "Payments would work, but the keys could only be kept on this device without a passkey." },
  blocked: { title: "This browser cannot run the Ownd wallet", body: "At least one required check failed (marked below). The game would still play its free minutes." },
};

export function DeviceCheck() {
  const [steps, setSteps] = useState<DiagnosticStep[]>([]);
  const [running, setRunning] = useState(false);
  const [sent, setSent] = useState<Sent>({ state: "idle" });
  const started = useRef(false);

  const run = useCallback(async () => {
    setRunning(true);
    setSteps([]);
    setSent({ state: "idle" });
    const api = getApi();
    const all: DiagnosticStep[] = [];
    const push = (x: DiagnosticStep) => {
      all.push(x);
      setSteps([...all]);
    };
    let hub: { pubkey: string; address: string } | undefined;
    const t = performance.now();
    try {
      const info = await api.hubInfo();
      hub = { pubkey: info.pubkey, address: info.peerAddress };
    } catch (e) {
      push({ name: "Reach the Ownd API", ok: false, detail: e instanceof Error ? e.message : String(e), ms: Math.round(performance.now() - t) });
    }
    // The mock hub's address is made up, so dialling it says nothing about this device.
    if (IS_MOCK) hub = undefined;
    try {
      const { runDiagnostics } = await import("@ownd/wallet/diagnostics");
      // ?hold=<seconds> (up to 600): keep the node linked that long, to test this browser with the tab in the background.
      const hold = Math.min(600, Math.max(0, Number(new URLSearchParams(window.location.search).get("hold") ?? 0) || 0));
      await runDiagnostics({ hub, bootNode: true, network: NETWORK, ckbRpcUrl: CKB_RPC_URL, onStep: push, ...(hold ? { holdMs: hold * 1000 } : {}) });
    } catch (e) {
      push({ name: "Run the checks", ok: false, detail: e instanceof Error ? e.message : String(e), ms: 0 });
    }
    setRunning(false);
    setSent({ state: "sending" });
    try {
      const { code } = await api.sendDeviceCheck({
        steps: all.map((x) => ({ ...x, name: x.name.slice(0, 60), detail: x.detail.slice(0, 400), ms: Math.min(Math.max(0, x.ms), 600_000) })),
        screen: { width: window.screen.width, height: window.screen.height, dpr: window.devicePixelRatio },
        verdict: verdictOf(all),
      });
      setSent({ state: "sent", code });
    } catch (e) {
      setSent({ state: "failed", message: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run();
  }, [run]);

  const verdict = running ? null : verdictOf(steps);
  return (
    <main className={s.page}>
      <header className={s.top}>
        {/* Plain links: this page is cross-origin isolated, so leaving it needs a full document load. */}
        <a href="/" className={s.brand} aria-label="Ownd home">
          <Logo />
        </a>
        <NetworkLabel compact />
      </header>

      <section className={s.head}>
        <span className={s.eyebrow}>Phone check</span>
        <h1 className={s.title}>Can this phone run the wallet?</h1>
        <p className={s.lead}>The checks start by themselves and take about 20 seconds (a 16 MB download once). Nothing is paid and no wallet is kept. Results are sent to Ownd when they finish.</p>
      </section>

      {verdict ? (
        <section className={`${s.verdict} ${s[verdict]}`} data-testid="check-verdict" data-verdict={verdict}>
          <Icon name={verdict === "blocked" ? "alert" : "check"} size={22} />
          <div>
            <h2 className={s.verdictTitle}>{VERDICT_COPY[verdict].title}</h2>
            <p className={s.verdictBody}>{VERDICT_COPY[verdict].body}</p>
            {IS_MOCK && <p className={s.verdictBody}>Mock data: the hub check needs a real deployment, so it was not run.</p>}
          </div>
        </section>
      ) : (
        <div className={s.progress} role="status" aria-live="polite">
          <div className={s.bar}>
            <span style={{ width: `${Math.min(100, (steps.length / TOTAL_STEPS) * 100)}%` }} />
          </div>
          <span>
            Checking {Math.min(steps.length + 1, TOTAL_STEPS)} of {TOTAL_STEPS}
          </span>
        </div>
      )}

      {!running && (
        <section className={s.sent} data-testid="check-sent" data-state={sent.state}>
          {sent.state === "sent" ? (
            <>
              <span>Results sent to Ownd. Your code:</span>
              <strong className={s.code} data-testid="check-code">
                {sent.code}
              </strong>
            </>
          ) : sent.state === "failed" ? (
            <>
              <span>Could not send the results ({sent.message}). Please take a screenshot instead.</span>
              <Button size="sm" onClick={() => void run()}>
                Run again
              </Button>
            </>
          ) : (
            <span>Sending the results...</span>
          )}
        </section>
      )}

      <ol className={s.steps} data-testid="check-steps">
        {steps.map((x) => (
          <li key={x.name} className={s.step} data-ok={x.ok}>
            <span className={s.mark} aria-label={x.ok ? "passed" : "failed"}>
              <Icon name={x.ok ? "check" : "close"} size={14} />
            </span>
            <span className={s.name}>{x.name}</span>
            <span className={s.ms}>{x.ms} ms</span>
            {x.ok ? (
              <span className={s.detail}>{x.detail}</span>
            ) : (
              <>
                <span className={s.failed}>{FAILED[x.name] ?? "This check failed."}</span>
                <span className={s.raw}>{x.detail}</span>
              </>
            )}
          </li>
        ))}
        {IS_MOCK && !running && steps.some((x) => x.name === "Start a Fiber node" && x.ok) && (
          <li className={s.step} data-ok="skipped" data-testid="check-hub-skipped">
            <span className={s.mark} aria-label="not run">
              <Icon name="flag" size={14} />
            </span>
            <span className={s.name}>Reach the Ownd hub</span>
            <span className={s.ms}>-</span>
            <span className={s.detail}>Not run with mock data: the hub check needs a real deployment.</span>
          </li>
        )}
      </ol>

      {verdict && verdict !== "blocked" && (
        <section className={s.next}>
          <h2 className={s.nextTitle}>Next, if you have 12 minutes</h2>
          <p className={s.verdictBody}>Play Cube Composer for its 10 free minutes, approve with your passkey at minute 10, and play one more minute. Ownd records the payment, so there is nothing to report.</p>
          <a className={s.nextLink} href="/library">
            Open the games <Icon name="arrow-right" size={16} />
          </a>
        </section>
      )}
      {!running && (
        <p className={s.foot}>
          <button type="button" className={s.again} onClick={() => void run()}>
            <Icon name="refresh" size={14} /> Run the checks again
          </button>
        </p>
      )}
    </main>
  );
}
