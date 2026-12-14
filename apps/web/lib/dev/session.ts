"use client";

/**
 * Developer sign-in state: the API token and a small profile, kept in localStorage.
 * The token is separate from the player's token; developer routes send it as the bearer.
 */
import { useMemo, useSyncExternalStore } from "react";
import { browserStore, KEYS } from "../storage";

export interface DevProfile {
  developerId: string;
  name: string | null;
  address: string;
}

const listeners = new Set<() => void>();

function notify(): void {
  for (const l of [...listeners]) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEYS.devToken || e.key === KEYS.devProfile) cb();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

export function saveDevSession(token: string, profile: DevProfile): void {
  const kv = browserStore();
  kv.set(KEYS.devToken, token);
  kv.set(KEYS.devProfile, JSON.stringify(profile));
  notify();
}

export function signOutDev(): void {
  const kv = browserStore();
  kv.remove(KEYS.devToken);
  kv.remove(KEYS.devProfile);
  notify();
}

/** Called when the API answers `unauthorized` to a developer request. */
export function expireDevSession(): void {
  signOutDev();
}

export type DevSessionState = { status: "loading" } | { status: "signed-out" } | { status: "signed-in"; profile: DevProfile };

/** Hydration-safe: "loading" on the server and during hydration. */
export function useDevSession(): DevSessionState {
  const raw = useSyncExternalStore(
    subscribe,
    () => {
      const kv = browserStore();
      return kv.get(KEYS.devToken) ? (kv.get(KEYS.devProfile) ?? "{}") : "";
    },
    () => null,
  );
  return useMemo<DevSessionState>(() => {
    if (raw === null) return { status: "loading" };
    if (raw === "") return { status: "signed-out" };
    try {
      const p = JSON.parse(raw) as Partial<DevProfile>;
      return { status: "signed-in", profile: { developerId: p.developerId ?? "", name: p.name ?? null, address: p.address ?? "" } };
    } catch {
      return { status: "signed-in", profile: { developerId: "", name: null, address: "" } };
    }
  }, [raw]);
}
