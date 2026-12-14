"use client";

/**
 * The ownership ring: free progress is an outlined arc, paid progress is filled. The filled arc only
 * ever grows from a payment-success callback (the controller), and eases in over 600 ms.
 * Legible at 40 px (play bar) and 160 px (prompt, celebration, receipt).
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import styles from "./Ring.module.css";

const TAU = Math.PI * 2;

function point(cx: number, r: number, a: number): [number, number] {
  return [cx + r * Math.sin(a), cx - r * Math.cos(a)];
}

/** Annular sector from angle a0 to a1 (radians, clockwise from 12 o'clock). */
function sector(c: number, rOut: number, rIn: number, a0: number, a1: number): string {
  const sweep = Math.min(Math.max(a1 - a0, 0), TAU - 1e-4);
  const end = a0 + sweep;
  const large = sweep > Math.PI ? 1 : 0;
  const [ox0, oy0] = point(c, rOut, a0);
  const [ox1, oy1] = point(c, rOut, end);
  const [ix1, iy1] = point(c, rIn, end);
  const [ix0, iy0] = point(c, rIn, a0);
  const f = (n: number) => n.toFixed(3);
  return `M${f(ox0)} ${f(oy0)}A${f(rOut)} ${f(rOut)} 0 ${large} 1 ${f(ox1)} ${f(oy1)}L${f(ix1)} ${f(iy1)}A${f(rIn)} ${f(rIn)} 0 ${large} 0 ${f(ix0)} ${f(iy0)}Z`;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Eases a number toward its target over `ms`; jumps when reduced motion is preferred. */
export function useTween(target: number, ms = 600): number {
  const [value, setValue] = useState(target);
  const from = useRef(target);
  const shown = useRef(target);
  useEffect(() => {
    if (prefersReducedMotion() || Math.abs(target - shown.current) < 1e-6) {
      shown.current = target;
      setValue(target);
      return;
    }
    from.current = shown.current;
    const start = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      const v = from.current + (target - from.current) * e;
      shown.current = v;
      setValue(v);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return value;
}

export interface RingProps {
  size: number;
  /** 0..1 of the whole ring, drawn outlined. */
  free: number;
  /** 0..1 of the whole ring, drawn filled after the free arc. */
  paid: number;
  owned?: boolean;
  /** Where the free minutes end (0..1): a small notch on larger rings. */
  freeEnd?: number;
  label?: ReactNode;
  ariaLabel: string;
  className?: string;
}

export function Ring({ size, free, paid, owned = false, freeEnd, label, ariaLabel, className }: RingProps) {
  const paidShown = useTween(owned ? 1 - free : paid);
  const t = Math.max(5, Math.round(size * 0.1));
  const c = size / 2;
  const r = c - t / 2 - 1;
  const rOut = r + t / 2;
  const rIn = r - t / 2;
  const outline = size >= 100 ? 1.5 : 1.1;
  const gap = free > 0 && paidShown > 0 ? 1.6 / r : 0;
  const aFree = Math.min(free, 1) * TAU;
  const aPaid = aFree + gap;
  const aPaidEnd = Math.min(1, free + paidShown) * TAU;

  return (
    <div className={`${styles.ring} ${owned ? styles.owned : ""} ${className ?? ""}`} style={{ width: size, height: size }} role="img" aria-label={ariaLabel}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={c} cy={c} r={r} className={styles.track} strokeWidth={t} fill="none" />
        {owned ? (
          <circle cx={c} cy={c} r={r} className={styles.full} strokeWidth={t} fill="none" />
        ) : (
          <>
            {free > 0.0005 && <path d={sector(c, rOut - outline / 2, rIn + outline / 2, 0, aFree)} className={styles.free} strokeWidth={outline} />}
            {paidShown > 0.0005 && aPaidEnd > aPaid && <path d={sector(c, rOut, rIn, aPaid, aPaidEnd)} className={styles.paid} />}
            {freeEnd !== undefined && size >= 100 && freeEnd > 0 && freeEnd < 1 && (
              <line
                x1={point(c, rOut + 3, freeEnd * TAU)[0]}
                y1={point(c, rOut + 3, freeEnd * TAU)[1]}
                x2={point(c, rOut - 1, freeEnd * TAU)[0]}
                y2={point(c, rOut - 1, freeEnd * TAU)[1]}
                className={styles.notch}
              />
            )}
          </>
        )}
      </svg>
      {label !== undefined && <div className={styles.label}>{label}</div>}
    </div>
  );
}
