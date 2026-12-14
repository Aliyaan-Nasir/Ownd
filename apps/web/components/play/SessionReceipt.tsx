"use client";

import { formatCkb } from "@ownd/core";
import { useId, useState } from "react";
import type { SessionReceipt as Receipt } from "../../lib/api/types";
import { ckbShort, money, receiptLine } from "../../lib/format";
import type { PlayController, PlayView } from "../../lib/play/controller";
import { Ring } from "../Ring";
import { Button, Icon, LinkButton, ui } from "../ui";
import s from "./play.module.css";

const FAIR = [1, 2, 3, 5];

export function SessionReceipt({ c, view, receipt }: { c: PlayController; view: PlayView; receipt: Receipt }) {
  const [stress, setStress] = useState<number | null>(null);
  const [fair, setFair] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const stressId = useId();
  const fairId = useId();
  const own = view.ownership;
  const played = Math.max(0, Math.round(receipt.minutesPlayed));
  const fairNum = fair.trim() === "" ? null : Number(fair);
  const fairValid = fairNum === null || (Number.isFinite(fairNum) && fairNum >= 0 && fairNum <= 100);

  return (
    <div className={s.receiptPage}>
      <div className={s.receiptCard}>
        <section className={ui.card} aria-labelledby="receipt-title" data-testid="session-receipt">
          <div className={s.receiptHead}>
            <Ring
              size={132}
              free={own?.freeFraction ?? 0}
              paid={own?.paidFraction ?? 0}
              owned={view.owned}
              ariaLabel={`${receipt.percentOwned}% owned`}
              label={
                <span>
                  <span className={s.ringPct}>{receipt.percentOwned}%</span>
                  <span className={s.ringUnit}>owned</span>
                </span>
              }
            />
            <div>
              <span className={s.receiptEyebrow} id="receipt-title">
                Session receipt - {view.game?.title}
              </span>
              <p className={s.receiptLine} data-testid="receipt-line">
                {receiptLine(receipt)}
              </p>
            </div>
          </div>
          <div className={s.facts}>
            <div className={s.fact}>
              <span className={s.termLabel}>Played</span>
              <span className={s.factValue}>{played} min</span>
            </div>
            <div className={s.fact}>
              <span className={s.termLabel}>Paid minutes</span>
              <span className={s.factValue}>{receipt.paidMinutes}</span>
            </div>
            <div className={s.fact}>
              <span className={s.termLabel}>Paid</span>
              <span className={s.factValue}>
                {money(BigInt(receipt.paidShannons))} <span className={s.termNote}>{ckbShort(BigInt(receipt.paidShannons))}</span>
              </span>
            </div>
            <div className={s.fact}>
              <span className={s.termLabel}>Ownd fee</span>
              <span className={s.factValue} title={formatCkb(BigInt(receipt.feeShannons))}>{ckbShort(BigInt(receipt.feeShannons))}</span>
            </div>
          </div>
        </section>

        <section className={`${ui.card} ${s.questions}`} aria-labelledby="questions-title">
          <h2 id="questions-title" className={s.qTitle}>
            Two quick questions
          </h2>
          {state === "sent" ? (
            <p className={s.thanks} role="status" data-testid="exit-thanks">
              <Icon name="check" size={18} /> Thanks - that helps developers set fair prices.
            </p>
          ) : (
            <form
              className={s.exitForm}
              onSubmit={async (e) => {
                e.preventDefault();
                if (!fairValid) return;
                setState("sending");
                try {
                  await c.submitExit({ stress, fairCentsPerMinute: fairNum, comment: null });
                  setState("sent");
                } catch {
                  setState("error");
                }
              }}
            >
              <fieldset className={s.q}>
                <legend id={stressId}>How did the cost feel while you played?</legend>
                <div className={s.scale} role="radiogroup" aria-labelledby={stressId}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button key={n} type="button" role="radio" aria-checked={stress === n} className={ui.segment} onClick={() => setStress(n)} data-testid={`stress-${n}`}>
                      {n}
                    </button>
                  ))}
                </div>
                <div className={s.scaleEnds} aria-hidden="true">
                  <span>1 = stressful</span>
                  <span>5 = didn&apos;t notice</span>
                </div>
              </fieldset>
              <fieldset className={s.q}>
                <legend>
                  <label htmlFor={fairId}>What price per minute would feel fair?</label>
                </legend>
                <div className={s.fairRow}>
                  <span className={s.fairInput}>
                    <input
                      id={fairId}
                      className={ui.input}
                      inputMode="decimal"
                      placeholder="e.g. 2"
                      value={fair}
                      onChange={(e) => setFair(e.target.value.replace(/[^0-9.]/g, ""))}
                      aria-invalid={!fairValid || undefined}
                      data-testid="fair-input"
                    />
                    <span className={s.fairUnit}>c a minute</span>
                  </span>
                  {FAIR.map((f) => (
                    <button key={f} type="button" className={ui.segment} aria-pressed={fairNum === f} onClick={() => setFair(String(f))}>
                      {f}c
                    </button>
                  ))}
                </div>
                {!fairValid && <span className={ui.fieldError}>Enter a number of cents between 0 and 100.</span>}
              </fieldset>
              {state === "error" && (
                <p className={s.error} role="alert">
                  That didn&apos;t send. Try again?
                </p>
              )}
              <div>
                <Button type="submit" variant="primary" busy={state === "sending"} disabled={stress === null && fairNum === null} data-testid="exit-submit">
                  Send answers
                </Button>
              </div>
            </form>
          )}
        </section>

        <div className={s.receiptActions}>
          <Button variant="secondary" size="lg" onClick={() => void c.playAgain()} data-testid="play-again">
            <Icon name="play" size={16} /> Keep playing
          </Button>
          <LinkButton href="/library" variant="ghost" size="lg">
            Back to the library
          </LinkButton>
        </div>
      </div>
    </div>
  );
}
