"use client";

import { BUDGET_PRESETS_CENTS, centsToShannons, shannonsToCents, toDecimal, type Budget } from "@ownd/core";
import { useId, useState } from "react";
import { describeError, getApi } from "../../lib/api";
import { money } from "../../lib/format";
import { ui } from "../ui";
import s from "./settings.module.css";

/** Today's spend against the daily limit, as a line and a meter. */
export function BudgetMeter({ budget }: { budget: Budget }) {
  const limit = shannonsToCents(BigInt(budget.dailyLimit));
  const spent = shannonsToCents(BigInt(budget.spentToday));
  const share = limit > 0 ? Math.min(1, spent / limit) : 0;
  return (
    <div className={s.meterBlock}>
      <div className={s.meterTop}>
        <span>
          <strong className="tnum">{money(BigInt(budget.spentToday))}</strong> of <strong className="tnum">{money(BigInt(budget.dailyLimit))}</strong> used today
        </span>
        <span className={s.muted}>Resets at midnight UTC</span>
      </div>
      <div className={s.meter} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} aria-label="Today's budget used">
        <span style={{ width: `${share * 100}%` }} />
      </div>
    </div>
  );
}

/** The daily budget across every game: the meter and the presets, saved on the server for this player. */
export function BudgetEditor({ budget, onSaved }: { budget: Budget; onSaved: (b: Budget) => void }) {
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const labelId = useId();
  const limit = shannonsToCents(BigInt(budget.dailyLimit));
  return (
    <div className={s.budget}>
      <BudgetMeter budget={budget} />
      <div className={ui.segments} role="radiogroup" aria-labelledby={labelId} data-testid="budget-presets">
        <span id={labelId} className="visually-hidden">
          Daily budget
        </span>
        {BUDGET_PRESETS_CENTS.map((p) => (
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={Math.round(limit) === p}
            className={ui.segment}
            disabled={busy !== null}
            onClick={async () => {
              setBusy(p);
              setError(null);
              try {
                onSaved(await getApi().putBudget({ dailyLimit: toDecimal(centsToShannons(p)) }));
              } catch (e) {
                setError(describeError(e));
              } finally {
                setBusy(null);
              }
            }}
          >
            ${p / 100}
          </button>
        ))}
      </div>
      <p className={s.muted}>Across every game. You get a notice at 50% and 90%, and play pauses at 100% until you raise it or the day ends.</p>
      {error && (
        <p className={ui.fieldError} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
