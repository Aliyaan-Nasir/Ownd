/** Values baked into the shim bundle. Kept free of DOM types so server packages can import @ownd/shim. */
export interface ShimConfig {
  /**
   * Exact origins the play page may be served from, the primary first. Messages are accepted only from the
   * parent window at one of them; the first such message locks the shim to its origin for the life of the page.
   */
  parentOrigins: string[];
  /** `SHIM_PROTOCOL` from @ownd/core. */
  proto: string;
  /** `SHIM_VERSION`, sent in `ready`. */
  version: string;
  /** `FRAME_INTERVAL_MS` from @ownd/core. */
  frameIntervalMs: number;
  /** `INPUT_THROTTLE_MS` from @ownd/core. */
  inputThrottleMs: number;
}

/** The optional SDK a game can call as `window.ownd`. */
export interface OwndSdk {
  readonly version: string;
  /** Reports the level the player reached (integer 0 to 100000). */
  level(n: number): void;
  /** Called after the shim has frozen the game; returns an unsubscribe function. */
  onPause(cb: (reason: string) => void): () => void;
  /** Called after the shim has released the game; returns an unsubscribe function. */
  onResume(cb: () => void): () => void;
  /** Reports that the player finished the game. */
  finished(): void;
  /**
   * The current Ownd play token for the game's own server, or null (none yet, or the player may not play
   * right now). The first call asks the play page to start sending tokens; they follow a moment later.
   */
  playToken(): string | null;
  /**
   * Called with every new play token (or null); returns an unsubscribe function. Subscribing asks the play
   * page to send tokens. It is never called synchronously: read `playToken()` for the current one.
   */
  onPlayToken(cb: (token: string | null) => void): () => void;
}

export interface ShimHandle {
  readonly paused: boolean;
  readonly sdk: OwndSdk;
  pause(reason: string): void;
  resume(): void;
}
