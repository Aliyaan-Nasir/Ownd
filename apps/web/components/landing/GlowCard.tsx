"use client";

import Link from "next/link";
import { useRef, type ElementType, type PointerEvent, type ReactNode } from "react";

/**
 * A card with a gold glow under the mouse pointer (`.ow-glow`). Purely decorative: touch and keyboard users see a
 * plain card. Given `href`, it renders as a next/link.
 */
export function GlowCard({
  as,
  href,
  children,
  className = "",
  ...rest
}: { as?: ElementType; href?: string; children: ReactNode; className?: string } & Record<string, unknown>) {
  const Tag: ElementType = href ? Link : (as ?? "div");
  const ref = useRef<HTMLElement>(null);
  const move = (e: PointerEvent<HTMLElement>) => {
    const el = ref.current;
    if (!el || e.pointerType !== "mouse") return;
    const r = el.getBoundingClientRect();
    el.style.setProperty("--mx", `${e.clientX - r.left}px`);
    el.style.setProperty("--my", `${e.clientY - r.top}px`);
  };
  return (
    <Tag ref={ref} href={href} onPointerMove={move} className={`ow-glow ${className}`} {...rest}>
      {children}
    </Tag>
  );
}
