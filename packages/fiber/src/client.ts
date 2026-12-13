/**
 * JSON-RPC client for one fnn node.
 *
 * fnn v0.10.1 answers HTTP 429 above about 100 concurrent requests (issue 1742), so every node gets
 * one queue with a small concurrency cap. Read-only methods are retried with jittered backoff;
 * methods that move money or create state are never retried automatically, because a timeout means
 * "outcome unknown", not "failed".
 */

export class FiberRpcError extends Error {
  constructor(
    readonly method: string,
    readonly code: number | string,
    message: string,
    readonly data?: unknown,
  ) {
    super(`${method}: ${message}`);
    this.name = "FiberRpcError";
  }
}

/** Transport-level failure: the request may or may not have reached the node. */
export class FiberTransportError extends Error {
  constructor(
    readonly method: string,
    readonly status: number | null,
    message: string,
  ) {
    super(`${method}: ${message}`);
    this.name = "FiberTransportError";
  }
}

const READ_ONLY = new Set([
  "node_info",
  "list_channels",
  "list_peers",
  "get_invoice",
  "parse_invoice",
  "get_payment",
  "list_payments",
  "graph_nodes",
  "graph_channels",
]);

export interface FiberClientOptions {
  url: string;
  /** Biscuit token, sent as `Authorization: Bearer`. */
  token?: string | null;
  concurrency?: number;
  timeoutMs?: number;
  maxRetries?: number;
  fetch?: typeof fetch;
  /** Injected for tests. */
  sleep?: (ms: number) => Promise<void>;
}

export class FiberClient {
  readonly url: string;
  private readonly token: string | null;
  private readonly concurrency: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private nextId = 1;

  constructor(opts: FiberClientOptions) {
    this.url = opts.url;
    this.token = opts.token ?? null;
    this.concurrency = opts.concurrency ?? 8;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.maxRetries = opts.maxRetries ?? 4;
    this.fetchImpl = opts.fetch ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async acquire(): Promise<void> {
    if (this.active < this.concurrency) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active++;
  }

  private release(): void {
    this.active--;
    this.waiting.shift()?.();
  }

  /** Calls `method` with a single params object (fnn's convention). */
  async call<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    const retryable = READ_ONLY.has(method);
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.once<T>(method, params);
      } catch (err) {
        const transient = err instanceof FiberTransportError && (err.status === null || err.status === 429 || err.status >= 500);
        if (!retryable || !transient || attempt >= this.maxRetries) throw err;
        const base = Math.min(4_000, 250 * 2 ** attempt);
        await this.sleep(base / 2 + Math.random() * base);
      }
    }
  }

  private async once<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    await this.acquire();
    try {
      let res: Response;
      try {
        res = await this.fetchImpl(this.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method, params: params === undefined ? [] : [params] }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (e) {
        throw new FiberTransportError(method, null, (e as Error).message);
      }
      if (!res.ok) throw new FiberTransportError(method, res.status, `HTTP ${res.status}`);
      const body = (await res.json()) as { result?: T; error?: { code: number; message: string; data?: unknown } };
      if (body.error) throw new FiberRpcError(method, body.error.code, body.error.message, body.error.data);
      return body.result as T;
    } finally {
      this.release();
    }
  }
}
