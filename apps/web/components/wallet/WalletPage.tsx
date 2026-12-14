"use client";

import { CHANNEL_RESERVE, recoverMessage, type HubChannelDto, type WalletStatus } from "@ownd/core";
import { useCallback, useEffect, useId, useState, useSyncExternalStore } from "react";
import { describeError, getApi } from "../../lib/api";
import { addressNetwork } from "@ownd/core";
import { CHAIN, explorerTxUrl, NETWORK, NETWORK_RULES } from "../../lib/env";
import { ckbShort, money } from "../../lib/format";
import { useAsync, useHydrated } from "../../lib/hooks";
import { progressPercent } from "../../lib/player";
import { browserTabs } from "../../lib/play/tabs";
import { signInPlayer } from "../../lib/player-auth";
import { browserStore, KEYS } from "../../lib/storage";
import { getWallet } from "../../lib/wallet/factory";
import { Ring } from "../Ring";
import { BudgetMeter } from "../settings/Budget";
import { lockedBalance } from "./locked";
import { Button, Hash, Icon, PageHeader, Pill, Skeleton, Stat, StatRow, ui } from "../ui";
import s from "./wallet.module.css";

function channelLabel(state: string): { text: string; tone: "ok" | "warn" | "neutral" } {
  const n = state.replace(/[^a-z]/gi, "").toLowerCase();
  if (n === "channelready") return { text: "Open", tone: "ok" };
  if (n.includes("awaiting")) return { text: "Confirming on-chain", tone: "neutral" };
  if (n.includes("shutting") || n.includes("closed")) return { text: "Closed", tone: "warn" };
  return { text: state, tone: "neutral" };
}

function useWalletStatus(enabled: boolean): WalletStatus | null {
  const wallet = enabled ? getWallet() : null;
  const subscribe = useCallback((cb: () => void) => (wallet ? wallet.subscribe(cb) : () => undefined), [wallet]);
  const read = useCallback(() => (wallet ? wallet.status() : null), [wallet]);
  return useSyncExternalStore(subscribe, read, () => null);
}

/**
 * "Send to my own wallet": every plain CKB cell of the in-page wallet (never a licence) to an address the player
 * owns on the same network, minus the fee. A confirm step names the amount and the address.
 */
function WithdrawForm({ balance, disabled, tx, onSent }: { balance: bigint; disabled: boolean; tx: string | null; onSent: (txHash: string) => void }) {
  const [to, setTo] = useState("");
  const [step, setStep] = useState<"edit" | "confirm" | "busy">("edit");
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const trimmed = to.trim();
  const net = trimmed ? addressNetwork(trimmed) : null;
  const problem = !trimmed ? null : !net ? "That is not a CKB address." : net !== NETWORK ? `That is a ${net} address; this wallet is on ${NETWORK}.` : null;
  if (tx)
    return (
      <p className={s.muted} data-testid="withdraw-done">
        Sent.{" "}
        <a className={s.explorer} href={explorerTxUrl(tx)} target="_blank" rel="noreferrer noopener">
          Transaction <Icon name="external" size={14} />
        </a>
      </p>
    );
  return (
    <div className={s.withdraw} data-testid="withdraw">
      <label htmlFor={id} className={s.muted}>
        Send to my own wallet
      </label>
      <input
        id={id}
        className={ui.input}
        value={to}
        onChange={(e) => {
          setTo(e.target.value);
          setStep("edit");
          setError(null);
        }}
        placeholder={`${CHAIN.addressPrefix}1...`}
        spellCheck={false}
        autoComplete="off"
        disabled={disabled || step === "busy"}
        data-testid="withdraw-address"
      />
      {problem && <p className={ui.fieldError}>{problem}</p>}
      {step === "confirm" ? (
        <div className={s.confirm}>
          <p>
            Send all {ckbShort(balance)} on {CHAIN.label} to {trimmed.slice(0, 14)}...{trimmed.slice(-8)}, minus a small fee? Licences stay in this wallet.
          </p>
          <div className={s.confirmActions}>
            <Button
              variant="danger"
              size="sm"
              onClick={async () => {
                setStep("busy");
                setError(null);
                try {
                  onSent(await getWallet().withdraw(trimmed));
                } catch (e) {
                  setError(describeError(e));
                  setStep("edit");
                }
              }}
              data-testid="withdraw-confirm"
            >
              Send it
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setStep("edit")}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="secondary" size="sm" busy={step === "busy"} disabled={disabled || !trimmed || !!problem || balance <= 0n} onClick={() => setStep("confirm")} data-testid="withdraw-start">
          Send all
        </Button>
      )}
      {error && <p className={ui.fieldError}>{error}</p>}
    </div>
  );
}

/** Restores a cleared browser's wallet from the server-held backup with the player's passkey. */
function RestoreButton({ onRestored }: { onRestored: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className={s.restore}>
      <Button
        variant="secondary"
        busy={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            if (!(await browserTabs().tryAcquire())) throw new Error("Your wallet is open in another tab. Close it first.");
            const api = getApi();
            const wallet = getWallet();
            await wallet.restoreWithPasskey(async (id) => {
              const b = await api.passkeyBackup(id);
              return b?.encryptedBackup ? { encryptedBackup: b.encryptedBackup } : null;
            });
            await signInPlayer(api, wallet, browserStore());
            onRestored();
          } catch (e) {
            setError(e instanceof Error && /cancel|abort|not allowed/i.test(e.message) ? "The passkey was cancelled." : describeError(e));
          } finally {
            setBusy(false);
          }
        }}
        data-testid="restore-button"
      >
        <Icon name="key" size={16} /> Restore with passkey
      </Button>
      <span className={s.muted}>Played here before and cleared your browser? Your passkey brings the same wallet back.</span>
      {error && (
        <p className={ui.fieldError} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Time left until `at`, in words ("about 3 hours", "a few minutes"). */
function untilWords(at: number, now: number): string {
  const min = Math.max(0, Math.round((at - now) / 60_000));
  if (min < 10) return "a few minutes";
  if (min < 90) return `about ${Math.round(min / 10) * 10} minutes`;
  return `about ${Math.round(min / 60)} hours`;
}

/**
 * Channels this browser lost. A channel's live state lives only in the browser that opened it: after the browser's
 * data is cleared and the wallet restored with its passkey, the hub still holds the channel (and the player's money in
 * it), but this browser cannot use or close it. Here the player asks, with their wallet's own signature, for the hub
 * to close it; Ownd's watchtower then claims their share after the channel's safety delay and it comes back to this
 * wallet's address.
 */
function LostChannels({ running, onReturned, onLocked }: { running: boolean; onReturned: () => void; onLocked: (held: bigint) => void }) {
  const [view, setView] = useState<{ lost: HubChannelDto[]; recovering: HubChannelDto[]; enabled: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    const [mine, known] = await Promise.all([getApi().myChannels(), getWallet().knownChannelIds()]);
    const knownSet = new Set(known.map((k) => k.toLowerCase()));
    const lost = mine.channels.filter((c) => !c.recovery && !knownSet.has(c.channelId) && /ready/i.test(c.state));
    const recovering = mine.channels.filter((c) => c.recovery && c.recovery.status !== "returned");
    const returned = mine.channels.filter((c) => c.recovery?.status === "returned");
    setView({ lost, recovering: [...recovering, ...returned], enabled: mine.recoveryEnabled });
    return known;
  }, []);

  useEffect(() => {
    if (!running) return;
    let live = true;
    const tick = async () => {
      try {
        await load();
      } catch {
        /* the node may still be starting: the next tick retries */
      }
      if (live) setNow(Date.now());
    };
    void tick();
    const t = setInterval(() => void tick(), 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [running, load]);

  useEffect(() => {
    if (view?.recovering.some((c) => c.recovery?.status === "returned")) onReturned();
  }, [view, onReturned]);

  // What these channels still hold (each share counts its reserve), for the page's "Locked" figure.
  useEffect(() => {
    if (!view) return;
    const held = [...view.lost, ...view.recovering.filter((c) => c.recovery?.status !== "returned")].reduce((a, c) => a + BigInt(c.playerBalance), 0n);
    onLocked(held);
  }, [view, onLocked]);

  if (!view || (!view.lost.length && !view.recovering.length)) return null;
  const watchedLost = view.lost.filter((c) => c.watched);
  const total = watchedLost.reduce((a, c) => a + BigInt(c.playerBalance), 0n);
  return (
    <section className={`${ui.surface} ${s.card} ${s.lost}`} aria-labelledby="lost-title" data-testid="lost-channels">
      <div className={s.cardHead}>
        <h2 id="lost-title" className={s.cardTitle}>
                <span className={s.titleIcon} aria-hidden="true">
                  <Icon name="refresh" size={15} />
                </span>
          Your earlier channel
        </h2>
        <Pill tone="accent">{view.lost.length ? "Not in this browser" : "Coming back"}</Pill>
      </div>
      {watchedLost.length > 0 && (
        <>
          <p className={s.big}>{ckbShort(total, 2)}</p>
          <p className={s.muted}>
            This browser&apos;s data was cleared, so it no longer has the channel that holds this, counting the {ckbShort(CHANNEL_RESERVE)}{" "}
            reserve set aside when it opened. It is still yours: Ownd&apos;s hub can close the channel, and
            Ownd&apos;s watchtower then returns your share to this wallet after the channel&apos;s safety delay, usually about 4 to 5 hours.
            {NETWORK_RULES.deposit ? " Until it is back, playing on needs a new channel, funded by a new deposit." : ""}
          </p>
          {!view.enabled ? (
            <p className={s.muted} data-testid="recovery-off">
              Bringing it back from this page is not switched on for this network yet. Until it is, the money stays in the channel with Ownd&apos;s hub.
            </p>
          ) : (
          <div className={s.cardFoot}>
            <Button
              variant="primary"
              size="sm"
              busy={busy}
              data-testid="recover-button"
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  const known = await getWallet().knownChannelIds();
                  const ids = watchedLost.map((c) => c.channelId).sort();
                  const { nonce } = await getApi().nonce("player");
                  const signature = await getWallet().signMessage(recoverMessage(nonce, ids));
                  await getApi().recoverChannels({ nonce, channelIds: ids, knownChannelIds: known, signature });
                  await load();
                } catch (e) {
                  setError(describeError(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Bring it back to this wallet
            </Button>
          </div>
          )}
        </>
      )}
      {view.lost.some((c) => !c.watched) && (
        <p className={s.muted}>
          {ckbShort(view.lost.filter((c) => !c.watched).reduce((a, c) => a + BigInt(c.playerBalance), 0n), 2)} is in a channel Ownd&apos;s watchtower does not
          watch, so it cannot be brought back from here. If you still have the browser that opened it, open Ownd there and cash out.
        </p>
      )}
      {view.recovering.map((c) => (
        <p key={c.channelId} className={s.muted} data-testid="recovery-status">
          {c.recovery!.status === "closing" && <>Closing the channel. {ckbShort(BigInt(c.playerBalance), 2)} comes back to this wallet.</>}
          {c.recovery!.status === "waiting" && (
            <>
              {ckbShort(BigInt(c.playerBalance), 2)} is on its way back to this wallet
              {c.recovery!.expectedBy ? `, in ${untilWords(c.recovery!.expectedBy, now)}` : ""}. Nothing to do: you can close this page.
            </>
          )}
          {c.recovery!.status === "claimed" && <>Claimed. Sending {ckbShort(BigInt(c.playerBalance), 2)} to this wallet now.</>}
          {c.recovery!.status === "returned" && (
            <>
              {ckbShort(BigInt(c.recovery!.returnedAmount ?? c.playerBalance), 2)} came back to this wallet.{" "}
              {c.recovery!.returnedTxHash && (
                <a className={s.explorer} href={explorerTxUrl(c.recovery!.returnedTxHash)} target="_blank" rel="noreferrer noopener">
                  Transaction <Icon name="external" size={14} />
                </a>
              )}
            </>
          )}
        </p>
      ))}
      {error && (
        <p className={ui.fieldError} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * Where a channel's CKB is: still spendable, the reserve set aside at opening, in flight, and what has already gone to
 * the hub for minutes played. The four add up to the channel's capacity.
 */
function ChannelBar({ spendable, inFlight, capacity }: { spendable: bigint; inFlight: bigint; capacity: bigint }) {
  if (capacity <= 0n) return null;
  const paid = capacity - spendable - CHANNEL_RESERVE - inFlight;
  const parts = [
    { key: "spendable", label: "Spendable", value: spendable, cls: s.segSpendable },
    { key: "flight", label: "In flight", value: inFlight, cls: s.segFlight },
    { key: "paid", label: "Paid for minutes", value: paid > 0n ? paid : 0n, cls: s.segPaid },
    { key: "reserve", label: "Reserve", value: CHANNEL_RESERVE, cls: s.segReserve },
  ].filter((p) => p.value > 0n);
  const share = (v: bigint) => `${(Number((v * 10_000n) / capacity) / 100).toFixed(2)}%`;
  return (
    <div className={s.channelBar}>
      <div className={s.segments} role="img" aria-label={parts.map((p) => `${p.label} ${ckbShort(p.value)}`).join(", ")}>
        {parts.map((p) => (
          <span key={p.key} className={p.cls} style={{ width: share(p.value) }} />
        ))}
      </div>
      <ul className={s.segKey} aria-hidden="true">
        {parts.map((p) => (
          <li key={p.key}>
            <i className={p.cls} />
            {p.label} <span>{ckbShort(p.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function UnlockButton() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className={s.restore}>
      <Button
        variant="primary"
        size="sm"
        busy={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await getWallet().unlock();
          } catch (e) {
            setError(e instanceof Error && /cancel|abort|not allowed/i.test(e.message) ? "The passkey was cancelled." : describeError(e));
          } finally {
            setBusy(false);
          }
        }}
        data-testid="unlock-button"
      >
        <Icon name="key" size={14} /> Unlock with passkey
      </Button>
      {error && <p className={ui.fieldError}>{error}</p>}
    </div>
  );
}

export function WalletPage() {
  const hydrated = useHydrated();
  const [restored, setRestored] = useState(0);
  const hasPlayer = hydrated && restored >= 0 && !!browserStore().get(KEYS.playerToken);
  const me = useAsync(async () => (hasPlayer ? getApi().me() : null), [hasPlayer]);
  const games = useAsync(() => getApi().listGames(), []);
  const [lock, setLock] = useState<"checking" | "held" | "elsewhere">("checking");
  const status = useWalletStatus(hasPlayer && lock === "held");
  const [closing, setClosing] = useState<"idle" | "confirm" | "busy" | "error">("idle");
  const [closeStarted, setCloseStarted] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [lostHeld, setLostHeld] = useState(0n);
  // Kept here, so the result stays on screen after the balance it sent drops to zero.
  const [withdrawTx, setWithdrawTx] = useState<string | null>(null);

  useEffect(() => {
    if (!hasPlayer) return;
    let live = true;
    const tabs = browserTabs();
    // A game tab asking for the wallet gets it: stop the node here, then hand over the lock.
    const off = tabs.onTakeoverRequest(() => {
      void getWallet()
        .stop()
        .finally(() => {
          tabs.release();
          if (live) setLock("elsewhere");
        });
    });
    void tabs.tryAcquire().then((ok) => {
      if (!live) return;
      setLock(ok ? "held" : "elsewhere");
      if (ok) void getWallet().start().catch(() => undefined);
    });
    return () => {
      live = false;
      off();
    };
  }, [hasPlayer, restored]);

  // Balances move on chain (a cash-out landing, a deposit): re-read them while this page holds the wallet.
  useEffect(() => {
    if (lock !== "held") return;
    const t = setInterval(() => void getWallet().refresh().catch(() => undefined), 10_000);
    return () => clearInterval(t);
  }, [lock]);

  const refreshWallet = useCallback(() => void getWallet().refresh().catch(() => undefined), []);
  const budget = me.data?.budget ?? null;
  const owned = (me.data?.progress ?? []).filter((p) => p.ownedAt);
  const inProgress = (me.data?.progress ?? []).filter((p) => !p.ownedAt && (p.activeMs > 0 || p.paidMinutes > 0));
  const gameBySlug = new Map((games.data ?? []).map((g) => [g.slug, g]));
  const ch = status?.channel ?? null;
  const label = ch ? channelLabel(ch.state) : null;
  const ready = label?.tone === "ok";
  const showBalances = lock === "held" && !!status && status.phase !== "locked";
  const { total: locked, parts: lockedParts } = lockedBalance(ch, ready, lostHeld);
  const hidden = status?.phase === "locked" ? "Unlock to see it" : lock === "elsewhere" ? "Shown where a game is playing" : "Starting your wallet";

  return (
    <div className={s.page} data-stagger>
      <PageHeader title="Your wallet" description="It lives in this browser and pays the minutes you play. Ownd never holds your keys." />

      {!hydrated || (hasPlayer && me.loading && !me.data) ? (
        <div className={s.stack} aria-busy="true">
          <Skeleton height={112} radius={18} />
          <div className={s.grid}>
            <Skeleton height={180} radius={18} />
            <Skeleton height={180} radius={18} />
          </div>
        </div>
      ) : !hasPlayer ? (
        <div className={`${ui.surface} ${s.card} ${s.empty}`} data-testid="wallet-empty">
          <span className={s.emptyIcon}>
            <Icon name="wallet" size={24} />
          </span>
          <h2 className={s.cardTitle}>No wallet yet</h2>
          <p className={s.muted}>
            {NETWORK_RULES.deposit
              ? "A wallet is created in this browser the first time you press Play. You protect it with a passkey, then add your own CKB to it."
              : "A wallet is created in this browser the first time you press Play. The testnet sponsor funds it, so there is nothing to buy or install."}
          </p>
          {/* A plain link: this page is cross-origin isolated, so leaving it needs a full document load. */}
          <a href="/library" className={s.link}>
            Find a game to play <Icon name="arrow-right" size={14} />
          </a>
          <RestoreButton onRestored={() => setRestored((n) => n + 1)} />
        </div>
      ) : (
        <>
          {lock === "elsewhere" && (
            <p className={`${ui.note} ${ui.noteAccent}`} role="status">
              <Icon name="tabs" size={16} /> Your wallet is open in another tab, where a game is playing. Balances show there; your budget and licences are below.
            </p>
          )}
          <LostChannels
            running={lock === "held" && !!status && !["idle", "starting", "locked", "other-tab", "error"].includes(status.phase)}
            onReturned={refreshWallet}
            onLocked={setLostHeld}
          />

          <StatRow label="Balances">
            <Stat
              label="Channel, spendable"
              icon="spark"
              tone="accent"
              value={showBalances && ch && ready ? ckbShort(ch.spendable) : "-"}
              note={showBalances ? (ch && ready ? `${money(ch.spendable)} to pay minutes with` : "No open channel") : hidden}
            />
            <Stat
              label="On-chain"
              icon="coin"
              value={showBalances && status.onchainBalance != null ? ckbShort(status.onchainBalance, 2) : "-"}
              note={showBalances ? `At your address on ${CHAIN.label}` : hidden}
            />
            <Stat label="Locked" icon="lock" value={showBalances ? ckbShort(locked, 2) : "-"} note={showBalances ? (lockedParts.length ? lockedParts.join(", ") : "Nothing locked") : hidden} />
          </StatRow>

          <div className={s.grid}>
            <section className={`${ui.surface} ${s.card}`} aria-labelledby="channel-title" data-testid="wallet-channel">
              <div className={s.cardHead}>
                <h2 id="channel-title" className={s.cardTitle}>
                <span className={s.titleIcon} aria-hidden="true">
                  <Icon name="spark" size={15} />
                </span>
                  Payment channel
                </h2>
                {ch && label ? (
                  <Pill tone={label.tone === "ok" ? "ok" : label.tone === "warn" ? "warn" : "neutral"}>{label.text}</Pill>
                ) : (
                  <Pill>{status?.phase === "locked" ? "Locked" : lock === "held" ? "Not open" : "Unknown"}</Pill>
                )}
              </div>
              {status?.phase === "locked" && <UnlockButton />}
              <p className={s.muted}>
                {ch
                  ? `${ckbShort(ch.spendable)} spendable in a ${ckbShort(ch.capacity)} channel with the Ownd hub. ${ckbShort(CHANNEL_RESERVE)} of it is a reserve set aside when the channel opened; it comes back to you when the channel closes.`
                  : status?.phase === "locked"
                    ? "Your keys are protected with a passkey. Unlock to see balances and cash out."
                    : NETWORK_RULES.deposit
                      ? "Opens once you add CKB while you play."
                      : "Opens when you next play."}
              </p>
              {ch && ch.offeredTlcBalance > 0n && <p className={s.muted}>{ckbShort(ch.offeredTlcBalance)} in flight</p>}
              {ch && ready && <ChannelBar spendable={ch.spendable} inFlight={ch.offeredTlcBalance} capacity={ch.capacity} />}
              {ch && (
                <div className={s.cardFoot}>
                  {closeStarted ? (
                    <p className={s.muted} data-testid="cash-out-started">
                      {`Closing the channel. Its balance and the ${ckbShort(CHANNEL_RESERVE)} reserve come back to this wallet's on-chain balance in a minute or two.`}
                    </p>
                  ) : closing === "confirm" ? (
                    <div className={s.confirm}>
                      <p>
                        {`Close the channel and send ${ckbShort(ch.localBalance + CHANNEL_RESERVE)} back to this wallet's on-chain balance? ` +
                          `That is the balance plus the ${ckbShort(CHANNEL_RESERVE)} reserve, minus a small network fee. Playing again needs a new channel.`}
                      </p>
                      <div className={s.confirmActions}>
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={async () => {
                            setClosing("busy");
                            setCloseError(null);
                            try {
                              await getWallet().cashOut();
                              setCloseStarted(true);
                              setClosing("idle");
                            } catch (e) {
                              setCloseError(describeError(e));
                              setClosing("error");
                            }
                          }}
                        >
                          Close and cash out
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => setClosing("idle")}>
                          Keep it open
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button variant="secondary" size="sm" busy={closing === "busy"} onClick={() => setClosing("confirm")} disabled={lock !== "held"}>
                      Cash out
                    </Button>
                  )}
                  {closeError && <p className={ui.fieldError}>{closeError}</p>}
                </div>
              )}
            </section>

            <section className={`${ui.surface} ${s.card}`} aria-labelledby="chain-title" data-testid="wallet-onchain">
              <div className={s.cardHead}>
                <h2 id="chain-title" className={s.cardTitle}>
                <span className={s.titleIcon} aria-hidden="true">
                  <Icon name="coin" size={15} />
                </span>
                  On-chain balance
                </h2>
                <Pill tone={NETWORK === "mainnet" ? "accent" : "neutral"}>{CHAIN.label}</Pill>
              </div>
              <p className={s.muted}>Holds the deposit for your licences and anything you cash out.</p>
              {lock === "held" && status?.onchainBalance != null && (status.onchainBalance > 0n || withdrawTx) && (
                <WithdrawForm balance={status.onchainBalance} disabled={status.phase === "locked"} tx={withdrawTx} onSent={setWithdrawTx} />
              )}
              {(status?.ckbAddress ?? me.data?.ckbAddress) && (
                <div className={s.address}>
                  <span className={s.muted}>Address</span>
                  <Hash value={(status?.ckbAddress ?? me.data?.ckbAddress) as string} head={12} tail={8} />
                </div>
              )}
            </section>
          </div>

          <section className={`${ui.surface} ${s.card}`} aria-labelledby="explain-title">
            <div className={s.cardHead}>
              <h2 id="explain-title" className={s.cardTitle}>
                <span className={s.titleIcon} aria-hidden="true">
                  <Icon name="lock" size={15} />
                </span>
                Spendable and locked
              </h2>
            </div>
            <dl className={s.terms}>
              <div className={s.term}>
                <dt>Channel, spendable</dt>
                <dd>Your side of the payment channel with the Ownd hub. Each minute you play is paid from it, one minute ahead. Cash out to move it to your on-chain balance.</dd>
              </div>
              <div className={s.term}>
                <dt>Reserve</dt>
                <dd>{ckbShort(CHANNEL_RESERVE)} set aside when the channel opened. It cannot pay for minutes, and it comes back to you when the channel closes.</dd>
              </div>
              <div className={s.term}>
                <dt>On-chain</dt>
                <dd>CKB at this wallet&apos;s own address on {CHAIN.label}. It holds the deposit for your licences and anything you cash out, and you can send it to your own wallet at any time.</dd>
              </div>
              <div className={s.term}>
                <dt>Closing</dt>
                <dd>
                  While a channel closes, what it holds is locked until the close settles on chain. A cash-out takes a minute or two; an earlier channel brought back after
                  cleared browser data waits out the channel&apos;s safety delay, usually about 4 to 5 hours.
                </dd>
              </div>
            </dl>
          </section>

          <section className={`${ui.surface} ${s.card}`} aria-labelledby="budget-title">
            <div className={s.cardHead}>
              <h2 id="budget-title" className={s.cardTitle}>
                <span className={s.titleIcon} aria-hidden="true">
                  <Icon name="sliders" size={15} />
                </span>
                Daily budget
              </h2>
              {/* A plain link: this page is cross-origin isolated, so leaving it needs a full document load. */}
              <a href="/settings" className={s.link}>
                Change it in Settings <Icon name="arrow-right" size={14} />
              </a>
            </div>
            {budget ? <BudgetMeter budget={budget} /> : <Skeleton height={48} />}
          </section>

          <section className={`${ui.surface} ${s.card}`} aria-labelledby="owned-title" data-testid="wallet-licences">
            <div className={s.cardHead}>
              <h2 id="owned-title" className={s.cardTitle}>
                <span className={s.titleIcon} aria-hidden="true">
                  <Icon name="seal" size={15} />
                </span>
                Games you own
              </h2>
              {owned.length > 0 && (
                <a href="/licences" className={s.link}>
                  Licences <Icon name="arrow-right" size={14} />
                </a>
              )}
            </div>
            {owned.length === 0 ? (
              <p className={s.muted}>None yet. Keep playing a game and it becomes yours at its price; your wallet then mints the licence.</p>
            ) : (
              <ul className={s.list}>
                {owned.map((p) => (
                  <li key={p.slug} className={s.item}>
                    <Ring size={36} free={0} paid={1} owned ariaLabel="Owned" />
                    <div className={s.itemMain}>
                      <strong>{p.title}</strong>
                      {p.sporeId ? (
                        <span className={s.itemMeta}>
                          Spore id <Hash value={p.sporeId} head={10} tail={6} />
                        </span>
                      ) : (
                        <span className={s.itemMeta}>
                          {p.licenceStatus === "pending" ? "Licence minted - confirming on chain (about a minute)." : "Licence not minted yet - open the game to mint it."}
                        </span>
                      )}
                    </div>
                    {p.licenceTxHash ? (
                      <a className={s.link} href={explorerTxUrl(p.licenceTxHash)} target="_blank" rel="noreferrer noopener">
                        Explorer <Icon name="external" size={14} />
                      </a>
                    ) : (
                      <a className={s.link} href={`/play/${p.slug}`}>
                        Play
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {inProgress.length > 0 && (
            <section className={`${ui.surface} ${s.card}`} aria-labelledby="progress-title">
              <div className={s.cardHead}>
                <h2 id="progress-title" className={s.cardTitle}>
                <span className={s.titleIcon} aria-hidden="true">
                  <Icon name="grid" size={15} />
                </span>
                  In progress
                </h2>
              </div>
              <ul className={s.list}>
                {inProgress.map((p) => {
                  const g = gameBySlug.get(p.slug);
                  const pr = g ? progressPercent(g, p) : null;
                  return (
                    <li key={p.slug} className={s.item}>
                      <Ring size={36} free={pr?.free ?? 0} paid={pr?.paid ?? 0} ariaLabel={`${pr?.percent ?? 0}% owned`} />
                      <div className={s.itemMain}>
                        <strong>{p.title}</strong>
                        <span className={s.itemMeta}>
                          {pr?.percent ?? 0}% owned, {p.paidMinutes} paid {p.paidMinutes === 1 ? "minute" : "minutes"}
                        </span>
                      </div>
                      <a className={s.link} href={`/play/${p.slug}`}>
                        Keep playing
                      </a>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
