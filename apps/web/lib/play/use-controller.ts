"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { getApi } from "../api";
import { browserStore, deviceId, visitorId } from "../storage";
import { getWallet, setWalletHub } from "../wallet/factory";
import { PlayController, type PlayView } from "./controller";
import { browserTabs } from "./tabs";

interface Entry {
  c: PlayController;
  refs: number;
  started: boolean;
  stopTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * One controller per game per page. React StrictMode mounts, unmounts and mounts again in
 * development; a deferred stop keeps that from ending the session or dropping the wallet lock.
 */
const registry = new Map<string, Entry>();

function entryFor(slug: string): Entry {
  let e = registry.get(slug);
  if (!e) {
    const c = new PlayController({
      api: getApi(),
      wallet: getWallet(),
      slug,
      kv: browserStore(),
      tabs: browserTabs(),
      visitorId: visitorId(),
      deviceId: deviceId(),
      onHub: setWalletHub,
    });
    e = { c, refs: 0, started: false, stopTimer: null };
    registry.set(slug, e);
  }
  return e;
}

export function usePlayController(slug: string): { c: PlayController; view: PlayView } {
  const [c] = useState(() => entryFor(slug).c);
  useEffect(() => {
    const e = entryFor(slug);
    e.refs += 1;
    if (e.stopTimer) {
      clearTimeout(e.stopTimer);
      e.stopTimer = null;
    }
    if (!e.started) {
      e.started = true;
      void e.c.start();
    }
    return () => {
      e.refs -= 1;
      if (e.refs > 0) return;
      e.stopTimer = setTimeout(() => {
        if (e.refs > 0) return;
        e.c.stop();
        registry.delete(slug);
      }, 0);
    };
  }, [slug]);
  const view = useSyncExternalStore(c.subscribe, c.getSnapshot, c.getSnapshot);
  return { c, view };
}
