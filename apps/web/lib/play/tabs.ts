/**
 * One wallet per browser: a Web Lock named "ownd-wallet" is held for as long as this tab runs the
 * wallet, and a BroadcastChannel of the same name carries "take over" requests. A second tab shows
 * "Open in another tab" and can take over; the first tab then stops its node and releases the lock.
 */

export const WALLET_LOCK = "ownd-wallet";
const STEAL_AFTER_MS = 10_000;

export interface TabCoordinator {
  /** Takes the lock if no other tab holds it; true when this tab holds it (now or already). */
  tryAcquire(): Promise<boolean>;
  /** Asks the holder to let go and waits for the lock (steals it if the holder does not answer). */
  takeOver(): Promise<void>;
  /** Another tab asked this one to let go. */
  onTakeoverRequest(cb: () => void): () => void;
  release(): void;
  held(): boolean;
}

type Msg = { type: "takeover"; from: string };

class BrowserTabs implements TabCoordinator {
  private isHeld = false;
  private releaseFn: (() => void) | null = null;
  private readonly id = Math.random().toString(36).slice(2);
  private readonly callbacks = new Set<() => void>();
  private readonly channel: BroadcastChannel | null;

  constructor() {
    this.channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(WALLET_LOCK) : null;
    this.channel?.addEventListener("message", (e: MessageEvent<Msg>) => {
      if (e.data?.type === "takeover" && e.data.from !== this.id && this.isHeld) for (const cb of [...this.callbacks]) cb();
    });
  }

  held(): boolean {
    return this.isHeld;
  }

  private hold(): Promise<void> {
    this.isHeld = true;
    return new Promise<void>((r) => {
      this.releaseFn = r;
    });
  }

  tryAcquire(): Promise<boolean> {
    if (this.isHeld) return Promise.resolve(true);
    if (typeof navigator === "undefined" || !navigator.locks) {
      this.isHeld = true; // no Web Locks: assume a single tab
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      navigator.locks
        .request(WALLET_LOCK, { ifAvailable: true }, (lock) => {
          if (!lock) {
            resolve(false);
            return;
          }
          resolve(true);
          return this.hold();
        })
        .catch(() => this.lost());
    });
  }

  /** Another tab stole the lock (it waited 10 s for a hand-over): stop here as if asked to. */
  private lost(): void {
    if (!this.isHeld) return;
    this.isHeld = false;
    this.releaseFn = null;
    for (const cb of [...this.callbacks]) cb();
  }

  takeOver(): Promise<void> {
    if (this.isHeld) return Promise.resolve();
    this.channel?.postMessage({ type: "takeover", from: this.id } satisfies Msg);
    if (typeof navigator === "undefined" || !navigator.locks) {
      this.isHeld = true;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let done = false;
      const acquired = () => {
        if (done) return; // the other request already holds it: release this grant at once
        done = true;
        resolve();
        return this.hold();
      };
      navigator.locks.request(WALLET_LOCK, acquired).catch(() => this.lost());
      setTimeout(() => {
        if (!done) navigator.locks.request(WALLET_LOCK, { steal: true }, acquired).catch(() => this.lost());
      }, STEAL_AFTER_MS);
    });
  }

  onTakeoverRequest(cb: () => void): () => void {
    this.callbacks.add(cb);
    return () => this.callbacks.delete(cb);
  }

  release(): void {
    this.isHeld = false;
    this.releaseFn?.();
    this.releaseFn = null;
  }
}

let shared: TabCoordinator | null = null;

/** Page-wide coordinator: the lock outlives React remounts (StrictMode) and is released only on hand-over. */
export function browserTabs(): TabCoordinator {
  shared ??= new BrowserTabs();
  return shared;
}

/** In-process stand-in for tests: tabs created from the same hub share one lock. */
export class TabHub {
  holder: MemoryTabs | null = null;
  readonly tabs = new Set<MemoryTabs>();
  tab(): MemoryTabs {
    const t = new MemoryTabs(this);
    this.tabs.add(t);
    return t;
  }
}

export class MemoryTabs implements TabCoordinator {
  private readonly callbacks = new Set<() => void>();
  private waiting: (() => void) | null = null;
  constructor(private readonly hub: TabHub) {}
  held(): boolean {
    return this.hub.holder === this;
  }
  async tryAcquire(): Promise<boolean> {
    if (this.hub.holder && this.hub.holder !== this) return false;
    this.hub.holder = this;
    return true;
  }
  takeOver(): Promise<void> {
    if (this.held()) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.waiting = () => {
        this.hub.holder = this;
        resolve();
      };
      const holder = this.hub.holder;
      if (!holder) this.waiting();
      else for (const cb of [...holder.callbacks]) cb();
    });
  }
  onTakeoverRequest(cb: () => void): () => void {
    this.callbacks.add(cb);
    return () => this.callbacks.delete(cb);
  }
  release(): void {
    if (this.hub.holder !== this) return;
    this.hub.holder = null;
    for (const t of this.hub.tabs)
      if (t.waiting) {
        const w = t.waiting;
        t.waiting = null;
        w();
        break;
      }
  }
}
