"use client";

import { VIEWPORT_LIMITS, viewportErrors, type Viewport } from "@ownd/core";
import { useId } from "react";
import { Field, ui } from "../ui";
import s from "./dev.module.css";

/** What the developer typed: "fill" (responsive) or a design size as raw strings. */
export interface ScreenDraft {
  mode: "fill" | "fixed";
  width: string;
  height: string;
}

export function screenDraft(viewport: Viewport | null): ScreenDraft {
  return viewport ? { mode: "fixed", width: String(viewport.width), height: String(viewport.height) } : { mode: "fill", width: "", height: "" };
}

/** The viewport to send, or the first problem with the typed size. */
export function readScreen(d: ScreenDraft): { viewport: Viewport | null; error: string | null } {
  if (d.mode === "fill") return { viewport: null, error: null };
  const num = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v) : NaN);
  const width = num(d.width);
  const height = num(d.height);
  const errors = viewportErrors(width, height);
  return errors.length ? { viewport: null, error: errors[0] ?? null } : { viewport: { width, height }, error: null };
}

/**
 * "Fills any screen" or "Designed for a screen of at least W x H px". Phones and small windows then
 * show the whole game scaled down to fit, instead of cutting off a fixed-size layout.
 */
export function ScreenFields({ value, onChange, showError, name }: { value: ScreenDraft; onChange(next: ScreenDraft): void; showError: boolean; name: string }) {
  const id = useId();
  const error = showError ? readScreen(value).error : null;
  const { width: w, height: h } = VIEWPORT_LIMITS;
  return (
    <div className={s.choices} role="radiogroup" aria-label="Screen size">
      <div className={s.choice}>
        <label className={s.choiceLabel}>
          <input type="radio" name={name} checked={value.mode === "fill"} onChange={() => onChange({ ...value, mode: "fill" })} data-testid="screen-fill" />
          <span className={s.choiceText}>
            <strong>Fills any screen</strong>
            The game adapts to any window size, from a phone to a wide monitor. It gets the whole play area as it is.
          </span>
        </label>
      </div>
      <div className={s.choice}>
        <label className={s.choiceLabel}>
          <input type="radio" name={name} checked={value.mode === "fixed"} onChange={() => onChange({ ...value, mode: "fixed" })} data-testid="screen-fixed" />
          <span className={s.choiceText}>
            <strong>Designed for a screen of at least a set size</strong>
            On smaller screens, such as phones, Ownd scales the whole game down to fit, so nothing is cut off. Bigger screens show it at full size.
          </span>
        </label>
        {value.mode === "fixed" && (
          <div className={s.choiceBody}>
            <div className={s.grid2}>
              <Field label="Width" htmlFor={`${id}-w`} hint={`CSS px, ${w.min}-${w.max}`} error={error && /Width/.test(error) ? error : null}>
                <div className={s.prefixed}>
                  <input
                    id={`${id}-w`}
                    className={`${ui.input} tnum`}
                    value={value.width}
                    inputMode="numeric"
                    placeholder="800"
                    onChange={(e) => onChange({ ...value, width: e.target.value })}
                    aria-invalid={(error && /Width/.test(error)) || undefined}
                    data-testid="screen-width"
                  />
                  <span className={`${s.prefix} ${s.suffix}`}>px</span>
                </div>
              </Field>
              <Field label="Height" htmlFor={`${id}-h`} hint={`CSS px, ${h.min}-${h.max}`} error={error && /Height/.test(error) ? error : null}>
                <div className={s.prefixed}>
                  <input
                    id={`${id}-h`}
                    className={`${ui.input} tnum`}
                    value={value.height}
                    inputMode="numeric"
                    placeholder="600"
                    onChange={(e) => onChange({ ...value, height: e.target.value })}
                    aria-invalid={(error && /Height/.test(error)) || undefined}
                    data-testid="screen-height"
                  />
                  <span className={`${s.prefix} ${s.suffix}`}>px</span>
                </div>
              </Field>
            </div>
            <p className={s.fine}>Open the game in a desktop browser and shrink the window until something is cut off: the smallest size where everything still shows is the one to enter.</p>
          </div>
        )}
      </div>
    </div>
  );
}
