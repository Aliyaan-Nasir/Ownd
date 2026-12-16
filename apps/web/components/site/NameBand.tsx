"use client";

import { useEffect, useRef, type CSSProperties } from "react";

const LETTERS = ["O", "W", "N", "D"];

/**
 * "OWND" in huge letters below the footer, cropped by the bottom of the page. The first time it comes into view the
 * letters slide up in turn; without JavaScript or with reduced motion they are simply there.
 */
export function NameBand() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.dataset.state = "armed";
    const io = new IntersectionObserver(
      ([e]) => {
        if (e?.isIntersecting) {
          el.dataset.state = "in";
          io.disconnect();
        }
      },
      { threshold: 0.35 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={ref} aria-hidden className="ow-nameband">
      <div className="ow-nameband-clip">
        <div className="ow-nameband-glow" />
        <p className="ow-nameband-word">
          {LETTERS.map((l, i) => (
            <span key={i} style={{ "--i": i } as CSSProperties}>
              {l}
            </span>
          ))}
        </p>
      </div>
    </div>
  );
}
