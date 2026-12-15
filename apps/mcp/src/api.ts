/**
 * Read-only client for Ownd's public API. Responses are parsed with the API contract in @ownd/core, so a
 * contract change fails loudly here instead of producing wrong numbers. Only public GET routes are used:
 * no tokens, no player data.
 */
import { z } from "zod";
import { dashboardSchema, errorSchema, gameResponse, gamesResponse, hubInfoResponse, type Dashboard, type GamePublic } from "@ownd/core";
import { SERVER_NAME, SERVER_VERSION } from "./config";

/** `/api/health` (apps/api routes/player.ts): answered with this body on 200 and on 503. */
export const healthSchema = z.object({
  ok: z.boolean(),
  db: z.boolean(),
  hub: z.object({ ok: z.boolean(), pubkey: z.string().nullable() }),
  builds: z.boolean(),
  time: z.number(),
});
export type Health = z.infer<typeof healthSchema>;
export type HubInfo = z.infer<typeof hubInfoResponse>;

export class OwndApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = "OwndApiError";
  }
}

export interface OwndApi {
  readonly baseUrl: string;
  games(): Promise<GamePublic[]>;
  game(slug: string): Promise<GamePublic>;
  dashboard(slug: string): Promise<Dashboard>;
  hub(): Promise<HubInfo>;
  health(): Promise<Health>;
}

export interface OwndApiOptions {
  baseUrl: string;
  timeoutMs: number;
  /** Injected in tests; defaults to the global fetch. */
  fetch?: typeof fetch;
}

export function createOwndApi(opts: OwndApiOptions): OwndApi {
  const doFetch = opts.fetch ?? fetch;

  async function get<T>(path: string, schema: z.ZodType<T>, acceptStatus: number[] = []): Promise<T> {
    const url = `${opts.baseUrl}${path}`;
    let res: Response;
    try {
      res = await doFetch(url, {
        headers: { accept: "application/json", "user-agent": `${SERVER_NAME}-mcp/${SERVER_VERSION}` },
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
    } catch (e) {
      const err = e as Error;
      const timedOut = err.name === "TimeoutError" || err.name === "AbortError";
      throw new OwndApiError(
        timedOut ? "timeout" : "unreachable",
        timedOut ? `Ownd API did not answer ${path} within ${opts.timeoutMs / 1000} s` : `Ownd API unreachable (${err.message})`,
        null,
      );
    }
    const text = await res.text();
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      throw new OwndApiError("bad_response", `Ownd API answered ${path} with HTTP ${res.status} and a body that is not JSON`, res.status);
    }
    if (!res.ok && !acceptStatus.includes(res.status)) {
      const e = errorSchema.safeParse(body);
      throw new OwndApiError(e.success ? e.data.code : "http_error", e.success ? e.data.message : `HTTP ${res.status} from ${path}`, res.status);
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new OwndApiError("bad_response", `Ownd API answer to ${path} does not match the contract: ${parsed.error.message}`, res.status);
    return parsed.data;
  }

  const enc = encodeURIComponent;
  return {
    baseUrl: opts.baseUrl,
    games: async () => (await get("/api/games", gamesResponse)).games,
    game: async (slug) => (await get(`/api/games/${enc(slug)}`, gameResponse)).game,
    dashboard: (slug) => get(`/api/games/${enc(slug)}/dashboard`, dashboardSchema),
    hub: () => get("/api/hub", hubInfoResponse),
    health: () => get("/api/health", healthSchema, [503]),
  };
}
