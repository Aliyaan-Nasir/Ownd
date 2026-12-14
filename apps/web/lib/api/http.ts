import {
  buildUploadResponse,
  confirmLicenceResponse,
  dashboardSchema,
  devAuthResponse,
  devGameResponse,
  endSessionResponse,
  deviceCheckResponse,
  errorSchema,
  gameResponse,
  gamesResponse,
  heartbeatResponse,
  hubInfoResponse,
  networkResponse,
  meResponse,
  minuteResponse,
  minuteResultResponse,
  nonceResponse,
  okResponse,
  passkeyBackupResponse,
  myChannelsResponse,
  payoutResponse,
  playTokenResponse,
  prepareLicenceResponse,
  putBudgetResponse,
  receiptsResponse,
  registerPlayerResponse,
  reportResponse,
  sponsorResponse,
  startSessionResponse,
  streamEventSchema,
} from "@ownd/core";
import type { z } from "zod";
import { browserStore, KEYS, visitorId, type KeyValue } from "../storage";
import { OwndApiError, toErrorCode, type ClientErrorCode } from "./errors";
import type * as T from "./types";

type Auth = "none" | "player" | "dev";

const STREAM_EVENT_TYPES = streamEventSchema.options.map((o) => o.shape.type.value);

interface CallOptions<S extends z.ZodType | null> {
  auth?: Auth;
  body?: unknown;
  form?: FormData;
  /** Sends x-visitor-id, from which the API assigns the game page headline arm. */
  visitor?: boolean;
  schema: S;
}

/** Real backend over the same-origin /api rewrite. Responses are zod-parsed; errors carry their code. */
export class HttpApi implements T.OwndApi {
  readonly kind = "http" as const;

  constructor(
    private readonly base = "/api",
    private readonly kv: KeyValue = browserStore(),
    private readonly fetchImpl: typeof fetch = (...a) => fetch(...a),
  ) {}

  private token(auth: Auth): string | null {
    if (auth === "player") return this.kv.get(KEYS.playerToken);
    if (auth === "dev") return this.kv.get(KEYS.devToken);
    return null;
  }

  private async call<S extends z.ZodType | null>(method: string, path: string, o: CallOptions<S>): Promise<S extends z.ZodType ? z.infer<S> : void> {
    const headers: Record<string, string> = { Accept: "application/json" };
    const token = this.token(o.auth ?? "none");
    if (token) headers.Authorization = `Bearer ${token}`;
    if (o.visitor) headers["x-visitor-id"] = visitorId(this.kv);
    let body: BodyInit | undefined;
    if (o.form) body = o.form;
    else if (o.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(o.body);
    }
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, { method, headers, body, cache: "no-store" });
    } catch (e) {
      throw new OwndApiError("network", e instanceof Error ? e.message : "network error");
    }
    if (!res.ok) {
      let code: ClientErrorCode = res.status === 401 ? "unauthorized" : res.status === 429 ? "rate_limited" : "internal";
      let message = res.statusText || `HTTP ${res.status}`;
      try {
        const parsed = errorSchema.safeParse(await res.json());
        if (parsed.success) {
          code = toErrorCode(parsed.data.code);
          message = parsed.data.message;
        }
      } catch {
        /* not JSON */
      }
      throw new OwndApiError(code, message, res.status);
    }
    if (o.schema === null || res.status === 204) return undefined as never;
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new OwndApiError("bad_response", `Invalid JSON from ${path}`, res.status);
    }
    const parsed = o.schema.safeParse(json);
    if (!parsed.success) throw new OwndApiError("bad_response", `Unexpected response from ${path}: ${parsed.error.message}`, res.status);
    return parsed.data as never;
  }

  nonce(purpose: "player" | "developer") {
    return this.call("POST", purpose === "player" ? "/auth/nonce" : "/dev/auth/nonce", { schema: nonceResponse });
  }
  registerPlayer(req: T.RegisterPlayerRequest) {
    return this.call("POST", "/players", { body: req, schema: registerPlayerResponse });
  }
  sponsor() {
    return this.call("POST", "/sponsor", { auth: "player", body: {}, schema: sponsorResponse });
  }
  me() {
    return this.call("GET", "/me", { auth: "player", schema: meResponse });
  }
  async putBudget(req: T.PutBudgetRequest) {
    return (await this.call("PUT", "/me/budget", { auth: "player", body: req, schema: putBudgetResponse })).budget;
  }
  async recordPasskey(req: T.PasskeyRecordRequest) {
    await this.call("POST", "/me/passkey", { auth: "player", body: req, schema: okResponse });
  }
  myChannels() {
    return this.call("GET", "/me/channels", { auth: "player", schema: myChannelsResponse });
  }
  recoverChannels(req: T.RecoverChannelsRequest) {
    return this.call("POST", "/me/channels/recover", { auth: "player", body: req, schema: myChannelsResponse });
  }
  async passkeyBackup(credentialId: string) {
    try {
      return await this.call("GET", `/passkeys/${encodeURIComponent(credentialId)}`, { schema: passkeyBackupResponse });
    } catch (e) {
      if (e instanceof OwndApiError && (e.code === "not_found" || e.status === 404)) return null;
      throw e;
    }
  }

  async listGames() {
    return (await this.call("GET", "/games", { schema: gamesResponse })).games;
  }
  getGame(slug: string, _visitorId: string) {
    return this.call("GET", `/games/${encodeURIComponent(slug)}`, { visitor: true, schema: gameResponse });
  }
  async funnel(req: T.FunnelRequest) {
    await this.call("POST", "/funnel", { body: req, visitor: true, schema: okResponse });
  }

  startSession(req: T.StartSessionRequest) {
    return this.call("POST", "/sessions", { auth: "player", body: req, visitor: true, schema: startSessionResponse });
  }
  heartbeat(sessionId: string, req: T.HeartbeatRequest) {
    return this.call("POST", `/sessions/${encodeURIComponent(sessionId)}/heartbeat`, { auth: "player", body: req, schema: heartbeatResponse });
  }
  endSession(sessionId: string, req: T.EndSessionRequest) {
    return this.call("POST", `/sessions/${encodeURIComponent(sessionId)}/end`, { auth: "player", body: req, schema: endSessionResponse });
  }
  playToken(sessionId: string) {
    return this.call("POST", `/sessions/${encodeURIComponent(sessionId)}/play-token`, { auth: "player", schema: playTokenResponse });
  }
  endSessionBeacon(sessionId: string, req: T.EndSessionRequest): boolean {
    if (typeof navigator === "undefined" || typeof navigator.sendBeacon !== "function") return false;
    // A beacon cannot set headers, so the token travels in the body (the API accepts either).
    const token = this.token("player") ?? undefined;
    const blob = new Blob([JSON.stringify({ ...req, token })], { type: "application/json" });
    return navigator.sendBeacon(`${this.base}/sessions/${encodeURIComponent(sessionId)}/end`, blob);
  }
  /** EventSource cannot send headers; the session-scoped ticket from POST /api/sessions authenticates it. */
  stream(sessionId: string, ticket: string, handlers: T.StreamHandlers): () => void {
    if (typeof EventSource === "undefined") return () => undefined;
    const url = `${this.base}/sessions/${encodeURIComponent(sessionId)}/stream?ticket=${encodeURIComponent(ticket)}`;
    let es: EventSource | null = null;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    const onData = (m: MessageEvent<string>) => {
      try {
        const parsed = streamEventSchema.safeParse(JSON.parse(m.data));
        if (parsed.success) handlers.onEvent(parsed.data);
      } catch {
        /* ignore malformed events */
      }
    };
    const open = () => {
      const source = new EventSource(url);
      es = source;
      source.onopen = () => {
        attempt = 0;
        handlers.onStatus?.(true);
      };
      source.onerror = () => {
        handlers.onStatus?.(false);
        // EventSource redials a dropped stream by itself, but gives up for good when a redial gets an HTTP error
        // (a proxy's 502 while the API restarts): then open a new one, backing off to 30 s.
        if (source.readyState === 2 && !stopped) {
          source.close();
          retry = setTimeout(open, Math.min(30_000, 1_000 * 2 ** attempt++));
        }
      };
      // The API names each frame after its type (`event: minute-arrived`), so listen per name too.
      source.onmessage = onData;
      for (const type of STREAM_EVENT_TYPES) source.addEventListener(type, onData as EventListener);
    };
    open();
    return () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      es?.close();
    };
  }

  requestMinute(req: T.MinuteRequest) {
    return this.call("POST", "/minutes", { auth: "player", body: req, schema: minuteResponse });
  }
  minuteResult(paymentHash: string, req: T.MinuteResultRequest) {
    return this.call("POST", `/minutes/${encodeURIComponent(paymentHash)}/result`, { auth: "player", body: req, schema: minuteResultResponse });
  }
  receipts(slug: string) {
    return this.call("GET", `/minutes?slug=${encodeURIComponent(slug)}`, { auth: "player", schema: receiptsResponse });
  }

  prepareLicence(slug: string) {
    return this.call("POST", `/licences/${encodeURIComponent(slug)}/prepare`, { auth: "player", body: {}, schema: prepareLicenceResponse });
  }
  confirmLicence(slug: string, req: T.ConfirmLicenceRequest) {
    return this.call("POST", `/licences/${encodeURIComponent(slug)}/confirm`, { auth: "player", body: req, schema: confirmLicenceResponse });
  }

  async exit(req: T.ExitRequest) {
    await this.call("POST", "/exit", { body: req, schema: null });
  }
  report(req: T.ReportRequest) {
    return this.call("POST", "/reports", { auth: "player", body: req, schema: reportResponse });
  }
  hubInfo() {
    return this.call("GET", "/hub", { schema: hubInfoResponse });
  }
  network() {
    return this.call("GET", "/network", { schema: networkResponse });
  }
  sendDeviceCheck(req: T.DeviceCheckRequest) {
    return this.call("POST", "/device-checks", { body: req, schema: deviceCheckResponse });
  }

  devAuth(req: T.DevAuthRequest) {
    return this.call("POST", "/dev/auth", { body: req, schema: devAuthResponse });
  }
  async devGames() {
    return (await this.call("GET", "/dev/games", { auth: "dev", schema: gamesResponse })).games;
  }
  async createGame(req: T.CreateGameRequest) {
    return (await this.call("POST", "/dev/games", { auth: "dev", body: req, schema: devGameResponse })).game;
  }
  async uploadBuild(gameId: string, file: File | Blob, fileName: string) {
    const form = new FormData();
    form.append("file", file, fileName);
    return (await this.call("POST", `/dev/games/${encodeURIComponent(gameId)}/builds`, { auth: "dev", form, schema: buildUploadResponse })).report;
  }
  async updatePrice(gameId: string, req: T.UpdatePriceRequest) {
    return (await this.call("PUT", `/dev/games/${encodeURIComponent(gameId)}/price`, { auth: "dev", body: req, schema: devGameResponse })).game;
  }
  async updateSettings(gameId: string, req: T.UpdateGameSettingsRequest) {
    return (await this.call("PUT", `/dev/games/${encodeURIComponent(gameId)}/settings`, { auth: "dev", body: req, schema: devGameResponse })).game;
  }
  async setPayout(req: T.PayoutRequest) {
    await this.call("PUT", "/dev/payout", { auth: "dev", body: req, schema: payoutResponse });
  }
  dashboard(gameId: string) {
    return this.call("GET", `/dev/games/${encodeURIComponent(gameId)}/dashboard`, { auth: "dev", schema: dashboardSchema });
  }
  pilotDashboard(slug: string) {
    return this.call("GET", `/games/${encodeURIComponent(slug)}/dashboard`, { schema: dashboardSchema });
  }
}
