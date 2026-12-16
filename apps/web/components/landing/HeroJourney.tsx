"use client";

import { DEMO_PLAN, ownership } from "@ownd/core";
import { useEffect, useState } from "react";
import { Ring } from "../Ring";

/** The example: part way through a game that is owned after DEMO_PLAN's minutes. */
const PAID = 34;
const PLAYED = DEMO_PLAN.freeMinutes + PAID;
const EXAMPLE = ownership(DEMO_PLAN, PLAYED, 1, PAID);
const OWNED_STAGE = 2;

const STAGES = [
  { title: `${DEMO_PLAN.freeMinutes} free minutes`, note: "Press Play and the game starts at once. Nothing is paid." },
  {
    title: "Paying per minute over Fiber",
    note: "A few cents for each minute played, paid one minute ahead. Pauses are free.",
  },
  { title: "% owned rising", note: "The ring fills as each payment succeeds." },
  { title: "Licence minted on CKB", note: "At the price, billing stops and your own key mints a Spore licence." },
];

/**
 * Hero card: one player's way from free minutes to a licence. The four phases light up one by one after the page
 * loads (all at once with reduced motion). Marked "Example"; its figures come from DEMO_PLAN in @ownd/core.
 */
export function HeroJourney() {
  const [lit, setLit] = useState(STAGES.length);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timers: number[] = [];
    // dim every phase, then light them one at a time
    timers.push(window.setTimeout(() => setLit(0), 0));
    STAGES.forEach((_, i) => timers.push(window.setTimeout(() => setLit(i + 1), 650 + i * 750)));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, []);

  return (
    <div className="ow-rim ow-lit relative w-full max-w-[400px] p-2" data-testid="hero-journey">
      <div className="rounded-[12px] bg-panel p-5">
        <div className="flex items-center justify-between gap-3 border-b border-line pb-4">
          <div>
            <p className="ow-label">One player, one game</p>
            <p className="mt-2 text-[15px] text-foreground">Owned after {DEMO_PLAN.minutesToOwn} minutes of play</p>
          </div>
          <span className="shrink-0 rounded-full border border-line px-2.5 py-1 text-[11.5px] text-mute">Example</span>
        </div>
        <ol className="relative mt-4">
          {/* the line down the left grows with each lit phase */}
          <span aria-hidden className="absolute bottom-3 left-[4px] top-3 w-px bg-line" />
          <span
            aria-hidden
            className="ow-phase-rail absolute bottom-3 left-[4px] top-3 w-px bg-foreground"
            style={{ transform: `scaleY(${Math.max(0, (lit - 1) / (STAGES.length - 1))})` }}
          />
          {STAGES.map((s, i) => (
            <li key={s.title} className="ow-phase relative flex gap-4 py-2.5" data-lit={i < lit}>
              <span className="ow-phase-dot relative z-10 mt-[5px] shrink-0" />
              <span>
                <span className="block text-[14.5px] leading-snug text-foreground">{s.title}</span>
                <span className="mt-0.5 block text-[12.5px] leading-relaxed text-mute">{s.note}</span>
                {i === OWNED_STAGE && (
                  <span className="mt-2.5 flex items-center gap-3 rounded-[10px] bg-surface px-3 py-2">
                    <Ring
                      size={36}
                      free={EXAMPLE.freeFraction}
                      paid={lit > OWNED_STAGE ? EXAMPLE.paidFraction : 0}
                      ariaLabel={`Example: ${EXAMPLE.percent}% owned`}
                    />
                    <span>
                      <span className="tnum block text-[13.5px] font-medium text-foreground">{EXAMPLE.percent}% owned</span>
                      <span className="tnum block text-[12px] text-mute">
                        {PLAYED} of {DEMO_PLAN.minutesToOwn} minutes: {DEMO_PLAN.freeMinutes} free, {PAID} paid
                      </span>
                    </span>
                  </span>
                )}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
