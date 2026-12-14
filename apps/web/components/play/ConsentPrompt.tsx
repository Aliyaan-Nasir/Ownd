"use client";

import { BUDGET_PRESETS_CENTS, DEFAULT_DAILY_BUDGET_CENTS, shannonsToCents } from "@ownd/core";
import { useEffect, useId, useRef, useState } from "react";
import { ckbShort, gameRate, priceShort, rateText } from "../../lib/format";
import { useMediaQuery } from "../../lib/hooks";
import type { PlayController, PlayView } from "../../lib/play/controller";
import { Ring } from "../Ring";
import { Button, Icon, ui } from "../ui";
import s from "./play.module.css";
import { IS_MAINNET } from "../../lib/env";

/** The minute-10 prompt: rate, cap, today's budget, one passkey approval. */
export function ConsentPrompt({ c, view }: { c: PlayController; view: PlayView }) {
  const titleId = useId();
  const budgetId = useId();
  const primary = useRef<HTMLButtonElement>(null);
  const game = view.game;
  const plan = view.plan;
  const current = view.budget ? Math.round(shannonsToCents(BigInt(view.budget.dailyLimit))) : DEFAULT_DAILY_BUDGET_CENTS;
  const [budget, setBudget] = useState<number | null>(null);
  const small = useMediaQuery("(max-width: 640px)");
  const chosen = budget ?? current;

  useEffect(() => {
    // No scroll: on a short landscape stage the terms show first, with the button a scroll away.
    primary.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") c.declineConsent();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [c]);

  if (!game || !plan) return null;
  const rate = gameRate(game);
  const own = view.ownership;
  const left = Math.max(0, plan.paidMinutes - view.paidMinutes);
  const passkey = view.wallet.passkey === "none";
  const presets = BUDGET_PRESETS_CENTS.includes(current as (typeof BUDGET_PRESETS_CENTS)[number]) ? [...BUDGET_PRESETS_CENTS] : [...BUDGET_PRESETS_CENTS, current].sort((a, b) => a - b).slice(-4);

  return (
    <div className={s.prompt} role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid="consent-prompt">
      <div className={s.promptHead}>
        <Ring
          size={small ? 96 : 132}
          free={own?.freeFraction ?? 0}
          paid={own?.paidFraction ?? 0}
          freeEnd={plan.freeMinutes / plan.minutesToOwn}
          ariaLabel={`${own?.percent ?? 0}% owned`}
          label={
            <span>
              <span className={s.ringPct}>{own?.percent ?? 0}%</span>
              <span className={s.ringUnit}>owned</span>
            </span>
          }
        />
        <div>
          <h2 id={titleId} className={s.promptTitle}>
            Keep playing - pay as you go?
          </h2>
          <p className={s.promptLead}>Your {game.freeMinutes} free minutes are used up. Each minute you play from here pays toward owning {game.title}.</p>
        </div>
      </div>

      <div className={s.terms}>
        <div className={s.term}>
          <span className={s.termLabel}>Rate</span>
          <span className={s.termValue}>{rateText(rate)} a minute</span>
          <span className={s.termNote}>
            {IS_MAINNET ? ckbShort(rate) : `${ckbShort(rate)} of testnet CKB`}
          </span>
        </div>
        <div className={s.term}>
          <span className={s.termLabel}>Cap</span>
          <span className={s.termValue}>Never more than {priceShort(plan.priceShannons)}</span>
          <span className={s.termNote}>Yours after {left} more minutes of play</span>
        </div>
      </div>

      <div className={s.budget} role="radiogroup" aria-labelledby={budgetId}>
        <div className={s.budgetHead}>
          <span id={budgetId} className={s.budgetLabel}>
            Today&apos;s budget
          </span>
          <span className={s.budgetNote}>Across all games. Notices at 50% and 90%.</span>
        </div>
        <div className={s.presets}>
          {presets.map((p) => (
            <button key={p} type="button" role="radio" aria-checked={chosen === p} className={ui.segment} onClick={() => setBudget(p)} data-testid={`budget-${p}`}>
              ${p % 100 === 0 ? p / 100 : (p / 100).toFixed(2)}
            </button>
          ))}
        </div>
      </div>

      {view.prompt.error && (
        <p className={s.error} role="alert">
          {view.prompt.error}
        </p>
      )}

      <div className={s.promptActions}>
        <Button ref={primary} variant="primary" size="lg" busy={view.prompt.busy} onClick={() => void c.approve(chosen)} data-testid="approve">
          {passkey ? (
            <>
              <Icon name="key" size={18} /> Approve with passkey
            </>
          ) : (
            "Keep playing"
          )}
        </Button>
        <Button variant="ghost" size="lg" onClick={() => c.declineConsent()} disabled={view.prompt.busy} data-testid="not-now">
          Not now
        </Button>
      </div>
      <p className={s.fine}>
        {passkey ? "One passkey approval protects your wallet. After that there is nothing to confirm each minute." : "Nothing to confirm each minute."} Switching tabs or going
        idle pauses the meter.
      </p>
    </div>
  );
}
