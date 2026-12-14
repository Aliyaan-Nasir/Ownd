"use client";

import { useEffect, useId, useRef } from "react";
import { CHAIN, explorerTxUrl, NETWORK_RULES } from "../../lib/env";
import { priceShort } from "../../lib/format";
import type { PlayController, PlayView } from "../../lib/play/controller";
import { Ring } from "../Ring";
import { Button, Hash, Icon, Spinner } from "../ui";
import s from "./play.module.css";

const STEPS = [
  { step: "preparing", label: "Preparing the signed licence" },
  { step: "minting", label: "Minting it with your wallet" },
  { step: "confirming", label: `Confirming on ${CHAIN.label}` },
] as const;

/** The licence mint: prepare -> wallet.mintLicence -> confirm, then the transaction and "Owned". */
export function MintPanel({ c, view, compact }: { c: PlayController; view: PlayView; compact?: boolean }) {
  const m = view.mint;
  if (m.step === "done")
    return (
      <div className={s.mint} data-testid="mint-done">
        <div className={s.mintRow}>
          <span className={s.mintLabel}>Licence</span>
          <span className={s.mintOwned}>
            <Icon name="check" size={16} /> Owned
          </span>
        </div>
        <div className={s.mintRow}>
          <span className={s.mintLabel}>Spore id</span>
          <Hash value={m.sporeId} head={10} tail={6} />
        </div>
        {m.txHash && (
          <>
            <div className={s.mintRow}>
              <span className={s.mintLabel}>Transaction</span>
              <Hash value={m.txHash} head={10} tail={6} />
            </div>
            <div className={s.mintRow}>
              <span />
              <a className={s.explorer} href={explorerTxUrl(m.txHash)} target="_blank" rel="noreferrer noopener" data-testid="explorer-link">
                View on the {CHAIN.label} explorer <Icon name="external" size={14} />
              </a>
            </div>
          </>
        )}
      </div>
    );
  const busy = m.step === "preparing" || m.step === "minting" || m.step === "confirming";
  return (
    <div className={s.mint}>
      {busy ? (
        <ol className={`${s.steps} ${s.mintSteps}`} aria-label="Minting the licence">
          {STEPS.map((x, i) => {
            const at = STEPS.findIndex((y) => y.step === m.step);
            const state = i < at ? "done" : i === at ? "active" : "todo";
            return (
              <li key={x.step} className={s.stepItem} data-state={state}>
                <span className={s.stepMark} aria-hidden="true">
                  {state === "done" ? <Icon name="check" size={12} /> : state === "active" ? <Spinner /> : null}
                </span>
                {x.label}
                {x.step === "minting" && m.step === "minting" ? ` (${m.depositCkb} CKB deposit, ${NETWORK_RULES.sponsor ? "sponsored on testnet" : "yours, held in your licence"})` : ""}
              </li>
            );
          })}
        </ol>
      ) : (
        <>
          {!compact && (
            <p className={s.mintNote}>
              Your wallet mints a licence on CKB: a Spore cell signed by Ownd that says this wallet owns the game. It stays yours, in your wallet.
            </p>
          )}
          {m.step === "error" && (
            <p className={s.error} role="alert">
              {m.message}
            </p>
          )}
          <Button variant="primary" size="lg" block onClick={() => void c.mintLicence()} data-testid="mint-button">
            {m.step === "error" ? "Try minting again" : "Mint my licence"}
          </Button>
        </>
      )}
    </div>
  );
}

export function Celebration({ c, view }: { c: PlayController; view: PlayView }) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  // No scroll: on a short landscape stage the card starts at its top, with the buttons a scroll away.
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  const price = view.plan ? priceShort(view.plan.priceShannons) : "";
  return (
    <div ref={box} tabIndex={-1} className={s.celebrate} role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid="celebration">
      <span className={s.burst} aria-hidden="true">
        {Array.from({ length: 14 }, (_, i) => (
          <i key={i} style={{ ["--a" as string]: `${(360 / 14) * i}deg` }} />
        ))}
      </span>
      <Ring
        size={160}
        free={view.ownership?.freeFraction ?? 0}
        paid={1}
        owned
        ariaLabel="100% owned"
        label={
          <span>
            <span className={s.ringPct}>100%</span>
            <span className={s.ringUnit}>owned</span>
          </span>
        }
      />
      <h2 id={titleId} className={s.celebrateTitle}>
        You own {view.game?.title}
      </h2>
      <p className={s.cardBody}>
        Billing has stopped for good: you paid {price}, exactly the price and never more. Play as long as you like, with no meter.
      </p>
      <MintPanel c={c} view={view} />
      <Button variant={view.mint.step === "done" ? "primary" : "ghost"} size="lg" onClick={() => c.dismissCelebration()} data-testid="keep-playing">
        Keep playing
      </Button>
    </div>
  );
}
