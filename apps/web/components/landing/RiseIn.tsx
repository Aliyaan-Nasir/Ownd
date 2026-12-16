"use client";

import { useEffect, useRef, type ElementType, type ReactNode } from "react";

/**
 * Slides its `data-appear-item` children up into place, `stagger` ms apart, when it first scrolls into view. Content
 * already on screen at load, reduced motion and no JavaScript all skip the animation.
 */
export function RiseIn({
  as: Tag = "div",
  children,
  className = "",
  stagger = 70,
  threshold = 0.18,
}: {
  as?: ElementType;
  children: ReactNode;
  className?: string;
  stagger?: number;
  threshold?: number;
}) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.querySelectorAll<HTMLElement>("[data-appear-item]").forEach((item, i) => item.style.setProperty("--appear-i", String(i)));
    el.style.setProperty("--appear-step", `${stagger}ms`);
    const r = el.getBoundingClientRect();
    if (r.top < window.innerHeight * 0.9 && r.bottom > 0) return;
    el.dataset.appear = "armed";
    const io = new IntersectionObserver(
      ([e]) => {
        if (e?.isIntersecting) {
          el.dataset.appear = "in";
          io.disconnect();
        }
      },
      { threshold },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [stagger, threshold]);

  return (
    <Tag ref={ref} className={`ow-appear ${className}`}>
      {children}
    </Tag>
  );
}
