"use client";

import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import type { StageSize } from "./fit";

/**
 * The live size of an element (the play stage) and of the window. A ResizeObserver catches every
 * layout change (window resize, the bar re-wrapping, fullscreen); orientationchange and visualViewport
 * resize re-measure too, because mobile browsers settle the layout a frame or two after rotating.
 * Measured in a layout effect, so the game frame is first created at its final size.
 */
export function useElementSize<T extends HTMLElement>(): { ref: RefObject<T | null>; size: StageSize | null; screen: StageSize | null } {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState<StageSize | null>(null);
  const [screen, setScreen] = useState<StageSize | null>(null);

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    // clientWidth/Height: the layout box, unaffected by pinch zoom (pinch-zooming stays a magnifier).
    const next = { width: el.clientWidth, height: el.clientHeight };
    setSize((prev) => (prev && prev.width === next.width && prev.height === next.height ? prev : next));
    const win = { width: window.innerWidth, height: window.innerHeight };
    setScreen((prev) => (prev && prev.width === win.width && prev.height === win.height ? prev : win));
  }, []);

  useLayoutEffect(() => {
    measure();
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const later = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", later);
    window.addEventListener("orientationchange", later);
    window.visualViewport?.addEventListener("resize", later);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("resize", later);
      window.removeEventListener("orientationchange", later);
      window.visualViewport?.removeEventListener("resize", later);
    };
  }, [measure]);

  return { ref, size, screen };
}

const noSubscribe = () => () => {};

function fullscreenElement(): Element | null {
  return typeof document === "undefined" ? null : document.fullscreenElement;
}

/**
 * Fullscreen for one element (the whole play screen, so the bar and overlays stay usable).
 * `available` is false where the Fullscreen API is missing or disabled, such as iPhone Safari.
 */
export function useFullscreen<T extends HTMLElement>(ref: RefObject<T | null>): { available: boolean; active: boolean; toggle(): void } {
  // The server cannot know, and iPhone Safari reports no fullscreen support: false until hydrated.
  const available = useSyncExternalStore(
    noSubscribe,
    () => document.fullscreenEnabled === true && typeof document.documentElement.requestFullscreen === "function",
    () => false,
  );
  const active = useSyncExternalStore(
    (cb) => {
      document.addEventListener("fullscreenchange", cb);
      return () => document.removeEventListener("fullscreenchange", cb);
    },
    () => fullscreenElement() !== null && fullscreenElement() === ref.current,
    () => false,
  );
  const toggle = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void ref.current?.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
  }, [ref]);
  return { available, active, toggle };
}
