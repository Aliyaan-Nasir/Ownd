"use client";

import { centsToShannons } from "@ownd/core";
import { centsText, dollarsFromCents, type PlanPreview } from "../../lib/dev/plan";
import { aboutDuration, ckbShort } from "../../lib/format";
import { Ring } from "../Ring";
import { Icon, NetworkLabel, ui } from "../ui";
import s from "./dev.module.css";

/** The live suggested rate: what this price and playthrough mean for players and for you. */
export function PlanPanel({ preview, priceCents, freeMinutes, title = "What players will see" }: { preview: PlanPreview; priceCents: number; freeMinutes: number; title?: string }) {
  const ok = preview.errors.length === 0 && preview.plan !== null;
  const M = preview.minutesToOwn;
  return (
    <section className={`${ui.panel} ${s.plan}`} aria-labelledby="plan-title" aria-live="polite" data-testid="plan-panel">
      <h2 id="plan-title" className={ui.panelTitle}>
        {title}
      </h2>
      <div className={s.planTop}>
        <Ring
          size={84}
          free={M > 0 ? Math.min(freeMinutes, M) / M : 0}
          paid={M > 0 ? Math.max(0, preview.paidMinutes) / M : 0}
          freeEnd={M > 0 ? freeMinutes / M : undefined}
          ariaLabel={ok ? `${freeMinutes} free minutes then ${preview.paidMinutes} paid minutes` : "Price not valid yet"}
        />
        <div>
          <div className={s.planFigure} data-testid="plan-rate">
            {ok ? `${centsText(preview.rateCents)} a minute` : "-"}
          </div>
          <div className={s.planFigureLabel}>{ok ? "suggested rate, worked out from your price" : "fix the price to see the rate"}</div>
        </div>
      </div>
      {ok ? (
        <p className={s.planSentence} data-testid="plan-sentence">
          Players own it after {M} minutes: {preview.paidMinutes} paid minutes at about {centsText(preview.rateCents)} a minute. They never pay more than {dollarsFromCents(priceCents)}.
        </p>
      ) : (
        <ul className={s.issues} role="alert">
          {preview.errors.map((e) => (
            <li key={e} className={`${s.issue} ${s.issueError}`}>
              <Icon name="alert" size={16} />
              <span>{e}</span>
            </li>
          ))}
        </ul>
      )}
      <dl className={s.planRows}>
        <div className={s.planRow}>
          <dt>Price</dt>
          <dd>
            {dollarsFromCents(priceCents)} {priceCents > 0 && <span className={s.muted}>({ckbShort(centsToShannons(priceCents))})</span>}
          </dd>
        </div>
        <div className={s.planRow}>
          <dt>Free, then paid</dt>
          <dd>
            {freeMinutes} + {ok ? preview.paidMinutes : "-"} min
          </dd>
        </div>
        <div className={s.planRow}>
          <dt>You receive</dt>
          <dd>{ok ? `${centsText(preview.developerCents)} a minute (90%)` : "-"}</dd>
        </div>
        <div className={s.planRow}>
          <dt>Ownd fee</dt>
          <dd>{ok ? `${centsText(preview.feeCents)} a minute (10%)` : "-"}</dd>
        </div>
        <div className={s.planRow}>
          <dt>Owned after</dt>
          <dd>{ok ? aboutDuration(M) : "-"}</dd>
        </div>
      </dl>
      <div>
        <NetworkLabel />
      </div>
    </section>
  );
}
