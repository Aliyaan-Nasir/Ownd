"use client";

import { BUDGET_PRESETS_CENTS, PAUSE_COPY, shannonsToCents, type PauseReason, type WalletPhase } from "@ownd/core";
import { useId, useState, type ReactNode } from "react";
import { money, priceShort } from "../../lib/format";
import type { PlayController, PlayView } from "../../lib/play/controller";
import { Button, Icon, Spinner } from "../ui";
import { DepositPanel } from "../wallet/DepositPanel";
import s from "./play.module.css";

const SETUP: { phase: WalletPhase; label: string }[] = [
  { phase: "starting", label: "Starting your wallet in this tab" },
  { phase: "funding", label: "Getting testnet CKB from the sponsor" },
  { phase: "connecting", label: "Connecting to the Ownd hub" },
  { phase: "opening", label: "Opening a payment channel" },
];

/** Where the wallet is in its setup, as a short checklist. With `deposit`, the CKB is the player's own. */
function WalletSteps({ phase, deposit }: { phase: WalletPhase; deposit?: boolean }) {
  const order: WalletPhase[] = ["idle", "starting", "funding", "connecting", "opening", "ready"];
  const at = order.indexOf(phase);
  return (
    <ol className={s.steps} aria-label="Wallet setup">
      {SETUP.map((raw) => {
        const step = deposit && raw.phase === "funding" ? { ...raw, label: "Adding your CKB" } : raw;
        const i = order.indexOf(step.phase);
        const state = at > i || phase === "ready" ? "done" : at === i ? "active" : "todo";
        return (
          <li key={step.phase} className={s.stepItem} data-state={state}>
            <span className={s.stepMark} aria-hidden="true">
              {state === "done" ? <Icon name="check" size={12} /> : state === "active" ? <Spinner /> : null}
            </span>
            {step.label}
            <span className="visually-hidden">{state === "done" ? " (done)" : state === "active" ? " (in progress)" : ""}</span>
          </li>
        );
      })}
    </ol>
  );
}

function Card({ icon, tone, title, children, testId }: { icon?: ReactNode; tone?: "warn" | "accent"; title: string; children?: ReactNode; testId?: string }) {
  const id = useId();
  return (
    <div className={s.card} role="dialog" aria-modal="false" aria-labelledby={id} data-testid={testId}>
      {icon && <span className={`${s.cardIcon} ${tone === "warn" ? s.cardIconWarn : tone === "accent" ? s.cardIconAccent : ""}`}>{icon}</span>}
      <h2 id={id} className={s.cardTitle}>
        {title}
      </h2>
      {children}
    </div>
  );
}

function BudgetRaise({ c, view }: { c: PlayController; view: PlayView }) {
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = view.budget ? shannonsToCents(BigInt(view.budget.dailyLimit)) : 0;
  const options = BUDGET_PRESETS_CENTS.filter((p) => p > current);
  return (
    <>
      <div className={s.cardActions}>
        {options.length ? (
          options.map((p) => (
            <Button
              key={p}
              variant={p === options[0] ? "primary" : "secondary"}
              busy={busy === p}
              disabled={busy !== null}
              onClick={async () => {
                setBusy(p);
                setError(null);
                try {
                  await c.setBudget(p);
                } catch {
                  setError("The budget didn't change. Try again.");
                } finally {
                  setBusy(null);
                }
              }}
              data-testid={`raise-${p}`}
            >
              Raise to ${p / 100}
            </Button>
          ))
        ) : (
          <p className={s.hint}>You are at the highest preset. Come back tomorrow, when the budget resets.</p>
        )}
      </div>
      {error && <p className={s.error}>{error}</p>}
      <Button variant="ghost" size="sm" onClick={() => void c.quit()}>
        Quit for today
      </Button>
    </>
  );
}

export function PauseOverlay({ c, view, onReload }: { c: PlayController; view: PlayView; onReload: () => void }) {
  const reason = view.reason as PauseReason;
  const copy = PAUSE_COPY[reason];
  const resume = (label: string) => (
    <div className={s.cardActions}>
      <Button variant="primary" size="lg" onClick={() => c.resume()} autoFocus data-testid="resume-button">
        <Icon name="play" size={18} /> {label}
      </Button>
    </div>
  );

  switch (reason) {
    case "not-ready":
      return (
        <Card icon={<Spinner />} title={copy.title} testId="overlay-not-ready">
          <p className={s.cardBody}>{copy.body}</p>
        </Card>
      );
    case "hidden":
    case "idle":
    case "user":
      return (
        <Card icon={<Icon name="pause" size={22} />} title={copy.title} testId={`overlay-${reason}`}>
          <p className={s.cardBody}>{copy.body}</p>
          {resume(reason === "user" ? "Resume" : "Keep playing")}
        </Card>
      );
    case "consent":
      return (
        <Card icon={<Icon name="lock" size={22} />} tone="accent" title={copy.title} testId="overlay-consent">
          <p className={s.cardBody}>{copy.body} The game is paused and nothing is charged.</p>
          <div className={s.cardActions}>
            <Button variant="primary" size="lg" onClick={() => c.openPrompt()} autoFocus>
              Pay as you go
            </Button>
            <Button variant="secondary" size="lg" onClick={() => void c.quit()}>
              Quit
            </Button>
          </div>
        </Card>
      );
    case "wallet-setup":
      if (view.needsUnlock) return <UnlockCard c={c} view={view} />;
      if (view.deposit?.needed) return <DepositCard c={c} view={view} />;
      return (
        <Card icon={<Icon name="wallet" size={22} />} tone="accent" title={copy.title} testId="overlay-wallet-setup">
          <p className={s.cardBody}>{copy.body}</p>
          <WalletSteps phase={view.wallet.phase} deposit={view.deposit !== null} />
          {view.wallet.error && <p className={s.error}>{view.wallet.error}</p>}
          {view.wallet.phase === "error" && (
            <div className={s.actions}>
              <Button variant="primary" size="lg" onClick={() => void c.retryWallet()} data-testid="wallet-retry">
                Try again
              </Button>
            </div>
          )}
        </Card>
      );
    case "awaiting-payment":
      return (
        <Card icon={<Spinner />} title={copy.title} testId="overlay-awaiting">
          <p className={s.cardBody}>{copy.body}</p>
        </Card>
      );
    case "connection":
      return (
        <Card icon={<Icon name="wifi-off" size={22} />} tone="warn" title={copy.title} testId="overlay-connection">
          <p className={s.cardBody}>{copy.body}</p>
          <p className={s.hint}>
            {view.payment?.phase === "confirming" ? "A payment was in flight: it is checked before anything is paid again." : "Nothing is charged while you are offline."}
          </p>
        </Card>
      );
    case "payment-failed":
      return (
        <Card icon={<Icon name="alert" size={22} />} tone="warn" title={copy.title} testId="overlay-payment-failed">
          <p className={s.cardBody}>{copy.body}</p>
          <div className={s.cardActions}>
            <Button variant="primary" size="lg" onClick={() => c.resume()} autoFocus>
              Try again
            </Button>
            <Button variant="secondary" size="lg" onClick={() => void c.quit()}>
              Quit
            </Button>
          </div>
        </Card>
      );
    case "budget":
      return (
        <Card icon={<Icon name="alert" size={22} />} tone="warn" title={view.budget ? `Today's ${moneyShort(view.budget.dailyLimit)} budget is used` : copy.title} testId="overlay-budget">
          <p className={s.cardBody}>{copy.body}</p>
          <BudgetRaise c={c} view={view} />
        </Card>
      );
    case "wallet-low":
      return (
        <Card icon={<Icon name="wallet" size={22} />} tone="warn" title={copy.title} testId="overlay-wallet-low">
          <p className={s.cardBody}>{copy.body} Your progress is saved.</p>
          <div className={s.cardActions}>
            <Button
              variant="primary"
              size="lg"
              onClick={async () => {
                await c.quit();
                window.location.assign("/wallet");
              }}
            >
              Open my wallet
            </Button>
          </div>
        </Card>
      );
    case "other-tab":
      return (
        <Card icon={<Icon name="tabs" size={22} />} title={copy.title} testId="overlay-other-tab">
          <p className={s.cardBody}>{copy.body}</p>
          <div className={s.cardActions}>
            <Button variant="primary" size="lg" onClick={() => void c.takeOver()} busy={view.takingOver}>
              Play here instead
            </Button>
          </div>
        </Card>
      );
    case "unresponsive":
      return (
        <Card icon={<Icon name="alert" size={22} />} tone="warn" title={copy.title} testId="overlay-unresponsive">
          <p className={s.cardBody}>{copy.body}</p>
          {view.gameError && <p className={s.hint}>{view.gameError}</p>}
          <div className={s.cardActions}>
            <Button variant="primary" size="lg" onClick={onReload} autoFocus>
              <Icon name="refresh" size={18} /> Reload the game
            </Button>
            <Button variant="secondary" size="lg" onClick={() => void c.reportProblem("The game stopped responding")}>
              <Icon name="flag" size={16} /> Report a problem
            </Button>
          </div>
        </Card>
      );
    case "reported":
      return (
        <Card icon={<Icon name="flag" size={22} />} title={copy.title} testId="overlay-reported">
          <p className={s.cardBody}>{copy.body}</p>
          {resume("Resume")}
        </Card>
      );
  }
}

function moneyShort(shannons: string): string {
  const s = BigInt(shannons);
  return shannonsToCents(s) < 100 ? money(s) : priceShort(s);
}

/** Passkey-protected keys are locked in this page: one passkey prompt unlocks them. */
export function UnlockCard({ c, view }: { c: PlayController; view: PlayView }) {
  return (
    <Card icon={<Icon name="key" size={22} />} tone="accent" title="Unlock your wallet" testId="overlay-unlock">
      <p className={s.cardBody}>Your wallet is protected with a passkey. Unlock it to keep paying as you play; nothing is charged while it is locked.</p>
      {view.unlock.error && (
        <p className={s.error} role="alert">
          {view.unlock.error}
        </p>
      )}
      <div className={s.cardActions}>
        <Button variant="primary" size="lg" busy={view.unlock.busy} onClick={() => void c.unlockWallet()} autoFocus data-testid="unlock-button">
          <Icon name="key" size={18} /> Unlock with passkey
        </Button>
      </div>
    </Card>
  );
}

/** A slim prompt while free minutes run on with a locked wallet. */
export function UnlockBanner({ c, view }: { c: PlayController; view: PlayView }) {
  return (
    <div className={s.notice} role="status" data-testid="unlock-banner">
      <span className={s.noticeIcon} aria-hidden="true">
        <Icon name="key" size={18} />
      </span>
      <div>
        <p className={s.noticeTitle}>Your wallet is locked</p>
        <p className={s.noticeBody}>{view.unlock.error ?? "Unlock it with your passkey before your free minutes run out."}</p>
      </div>
      <Button variant="primary" size="sm" busy={view.unlock.busy} onClick={() => void c.unlockWallet()} data-testid="unlock-button">
        Unlock
      </Button>
    </div>
  );
}

/** Another tab or device holds the wallet. */
export function OtherTabCard({ c, view }: { c: PlayController; view: PlayView }) {
  const device = view.otherTab === "device";
  return (
    <Card icon={<Icon name="tabs" size={22} />} title={device ? "Continue on this device?" : PAUSE_COPY["other-tab"].title} testId="overlay-other-tab">
      <p className={s.cardBody}>
        {device
          ? "Ownd is open on another device. One device plays at a time, so your wallet is never used in two places."
          : "This game is open in another tab. Your wallet runs in one tab at a time, so nothing is ever paid twice."}
      </p>
      <div className={s.cardActions}>
        <Button variant="primary" size="lg" onClick={() => void c.takeOver()} busy={view.takingOver} data-testid="take-over">
          {device ? "Continue here" : "Play here instead"}
        </Button>
        <a href="/library" className={s.cardLink}>
          Back to the library
        </a>
      </div>
    </Card>
  );
}

export function AdultGate({ c }: { c: PlayController }) {
  const [ok, setOk] = useState(false);
  const id = useId();
  return (
    <Card icon={<Icon name="lock" size={22} />} title="Ownd is for adults" testId="adult-gate">
      <p className={s.cardBody}>Games here are not aimed at children. Please confirm your age to start playing.</p>
      <label htmlFor={id} className={s.check}>
        <input id={id} type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />
        I&apos;m 18 or older
      </label>
      <div className={s.cardActions}>
        <Button variant="primary" size="lg" disabled={!ok} onClick={() => void c.confirmAdult()}>
          Start playing
        </Button>
      </div>
    </Card>
  );
}

export function ErrorCard({ c, message }: { c: PlayController; message: string | null }) {
  return (
    <Card icon={<Icon name="alert" size={22} />} tone="warn" title="The game couldn't start" testId="overlay-error">
      <p className={s.cardBody}>{message ?? "Something went wrong."} Nothing was charged.</p>
      <div className={s.cardActions}>
        <Button variant="primary" size="lg" onClick={() => void c.retry()}>
          Try again
        </Button>
        <a href="/library" className={s.cardLink}>
          Back to the library
        </a>
      </div>
    </Card>
  );
}

/** Mainnet rules: the player adds their own CKB. During free minutes it can be closed; after them, play waits for it. */
export function DepositCard({ c, view, closable }: { c: PlayController; view: PlayView; closable?: boolean }) {
  const d = view.deposit;
  if (!d) return null;
  return (
    <Card icon={<Icon name="wallet" size={22} />} tone="accent" title={view.inFreeMinutes ? "Add CKB to keep playing" : "Add CKB to your wallet"} testId="overlay-deposit">
      <p className={s.cardBody}>
        {view.inFreeMinutes
          ? `The game is paused while you do this, and the rest of your free minutes are still yours. After them, each minute is paid from your wallet, and you never pay more than ${view.plan ? priceShort(view.plan.priceShannons) : "the price"}.`
          : "Your free minutes are used up. Play continues as soon as your CKB arrives; nothing is charged while you wait."}
      </p>
      <DepositPanel d={d} onProtect={() => void c.protectWallet()} />
      {closable && (
        <Button variant="ghost" size="sm" onClick={() => c.closeDeposit()} data-testid="deposit-close">
          Keep playing for free
        </Button>
      )}
    </Card>
  );
}

/** A slim prompt while free minutes run on and the wallet still needs the player's CKB. */
export function DepositBanner({ c }: { c: PlayController }) {
  return (
    <div className={`${s.notice} ${s.unlockBanner}`} role="status" data-testid="deposit-banner">
      <span className={s.noticeIcon} aria-hidden="true">
        <Icon name="wallet" size={18} />
      </span>
      <div>
        <p className={s.noticeTitle}>Add CKB to keep playing after the free minutes</p>
      </div>
      <Button variant="primary" size="sm" onClick={() => c.openDeposit()} data-testid="deposit-open">
        Add CKB
      </Button>
    </div>
  );
}
