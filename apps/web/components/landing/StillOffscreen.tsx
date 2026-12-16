"use client";

import { useEffect, useRef, type HTMLAttributes } from "react";

/** A div with `data-paused` set whenever it is out of view; its CSS pauses the animations inside. */
export function StillOffscreen(props: HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => {
      el.toggleAttribute("data-paused", !e?.isIntersecting);
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return <div ref={ref} {...props} />;
}
