"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { browserStore } from "./storage";

export interface AsyncState<T> {
  data: T | null;
  error: unknown;
  loading: boolean;
  reload(): void;
}

/**
 * Runs an async loader on mount and whenever `deps` (strings or numbers) change. Results of stale
 * runs are dropped; the previous data stays visible while a reload is in flight.
 */
export function useAsync<T>(load: () => Promise<T>, deps: readonly (string | number | boolean | null | undefined)[]): AsyncState<T> {
  const [nonce, setNonce] = useState(0);
  const key = `${JSON.stringify(deps)}:${nonce}`;
  const [res, setRes] = useState<{ key: string | null; data: T | null; error: unknown }>({ key: null, data: null, error: null });
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  });
  useEffect(() => {
    let live = true;
    loader.current().then(
      (data) => {
        if (live) setRes({ key, data, error: null });
      },
      (error: unknown) => {
        if (live) setRes((r) => ({ key, data: r.data, error }));
      },
    );
    return () => {
      live = false;
    };
  }, [key]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const current = res.key === key;
  return { data: res.data, error: current ? res.error : null, loading: !current, reload };
}

const noop = () => () => undefined;

/** True once the component runs in the browser (after hydration). */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
}

function subscribeStorage(cb: () => void): () => void {
  window.addEventListener("storage", cb);
  return () => window.removeEventListener("storage", cb);
}

/** A localStorage value, hydration-safe (null on the server and during hydration). */
export function useStoredValue(key: string): string | null {
  return useSyncExternalStore(
    subscribeStorage,
    () => browserStore().get(key),
    () => null,
  );
}

/** Whether a media query matches (false on the server and during hydration). */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}
