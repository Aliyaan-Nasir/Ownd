/**
 * OwndApi mirrors every route of the HTTP contract in packages/core/src/api.ts.
 * HttpApi talks to apps/api through the same-origin /api rewrite; MockApi is an in-memory stand-in
 * for UI work and tests (development builds with NEXT_PUBLIC_OWND_MOCK=1 only).
 *
 * Route map (method, path, auth):
 *   POST /api/auth/nonce                    none     player sign-in nonce
 *   POST /api/dev/auth/nonce                none     developer sign-in nonce
 *   POST /api/players                       none     register the in-page wallet as a player
 *   POST /api/sponsor                       player   testnet sponsor CKB for the wallet (testnet rules only)
 *   GET  /api/network                       none     network, rules, display rate and whether new wallets are admitted
 *   GET  /api/me                            player   budget, progress, sponsor, passkey record
 *   PUT  /api/me/budget                     player   daily budget
 *   POST /api/me/passkey                    player   passkey credential id, PRF salt and encrypted key backup
 *   GET  /api/passkeys/:credentialId        none     backup for "Restore with passkey" (null on 404)
 *   GET  /api/me/channels                   player   the hub's channels with this wallet, and any being recovered
 *   POST /api/me/channels/recover           player   close channels a cleared browser lost (signed by the wallet)
 *   GET  /api/games                         none     the live game list (library)
 *   GET  /api/games/:slug                   none     game page; the arm comes from x-visitor-id
 *   POST /api/funnel                        none     7-stage funnel event (x-visitor-id)
 *   POST /api/sessions                      player   start a metered session (x-visitor-id)
 *   POST /api/sessions/:id/heartbeat        player   every 15 s
 *   POST /api/sessions/:id/end              player   quit; also navigator.sendBeacon on pagehide
 *   GET  /api/sessions/:id/stream?ticket=   ticket   server-sent events (EventSource, session-scoped ticket)
 *   POST /api/minutes                       player   invoice for a minute index (idempotent)
 *   POST /api/minutes/:hash/result          player   the page's own payment outcome
 *   POST /api/sessions/:id/play-token       player   a play token for the game's own server (only games that ask)
 *   GET  /api/minutes?slug=                 player   this player's minute rows for a game
 *   POST /api/licences/:slug/prepare        player   signed licence content to mint
 *   POST /api/licences/:slug/confirm        player   minted Spore transaction
 *   POST /api/exit                          none     exit questions (anonymous)
 *   POST /api/reports                       player   report a problem with a game
 *   POST /api/dev/auth                      none     developer sign-in with a CCC signature
 *   GET  /api/dev/games                     dev      the developer's games
 *   POST /api/dev/games                     dev      create a game
 *   POST /api/dev/games/:id/builds          dev      multipart zip upload, returns the build report
 *   PUT  /api/dev/games/:id/price           dev      price and playthrough
 *   PUT  /api/dev/games/:id/settings        dev      listing settings (design viewport); never the price
 *   PUT  /api/dev/payout                    dev      payout choice
 *   GET  /api/dev/games/:id/dashboard       dev      dashboard
 */
import type {
  confirmLicenceRequest,
  confirmLicenceResponse,
  createGameRequest,
  devAuthRequest,
  devAuthResponse,
  endSessionRequest,
  endSessionResponse,
  exitRequest,
  funnelRequest,
  heartbeatRequest,
  heartbeatResponse,
  minuteRequest,
  minuteResultRequest,
  nonceResponse,
  passkeyRecordRequest,
  payoutRequest,
  prepareLicenceResponse,
  putBudgetRequest,
  receiptsResponse,
  minuteResultResponse,
  reportResponse,
  passkeyBackupResponse,
  myChannelsResponse,
  recoverChannelsRequest,
  registerPlayerRequest,
  registerPlayerResponse,
  reportRequest,
  deviceCheckRequest,
  deviceCheckResponse,
  hubInfoResponse,
  networkResponse,
  sessionReceiptSchema,
  sponsorResponse,
  startSessionRequest,
  updateGameSettingsRequest,
  updatePriceRequest,
  Arm,
  Budget,
  BuildReport,
  Dashboard,
  GamePublic,
  MeResponse,
  MinuteResponse,
  PlayTokenResponse,
  StartSessionResponse,
  StreamEvent,
} from "@ownd/core";
import type { z } from "zod";

export type NonceResponse = z.infer<typeof nonceResponse>;
export type RegisterPlayerRequest = z.input<typeof registerPlayerRequest>;
export type RegisterPlayerResponse = z.infer<typeof registerPlayerResponse>;
export type SponsorResponse = z.infer<typeof sponsorResponse>;
export type PutBudgetRequest = z.input<typeof putBudgetRequest>;
export type PasskeyRecordRequest = z.input<typeof passkeyRecordRequest>;
export type FunnelRequest = z.input<typeof funnelRequest>;
export type StartSessionRequest = z.input<typeof startSessionRequest>;
export type HeartbeatRequest = z.input<typeof heartbeatRequest>;
export type HeartbeatResponse = z.infer<typeof heartbeatResponse>;
export type EndSessionRequest = z.input<typeof endSessionRequest>;
export type EndSessionResponse = z.infer<typeof endSessionResponse>;
export type SessionReceipt = z.infer<typeof sessionReceiptSchema>;
export type MinuteRequest = z.input<typeof minuteRequest>;
export type MinuteResultRequest = z.input<typeof minuteResultRequest>;
export type ReceiptsResponse = z.infer<typeof receiptsResponse>;
export type MinuteResultResponse = z.infer<typeof minuteResultResponse>;
export type ReportResponse = z.infer<typeof reportResponse>;
export type PasskeyBackup = z.infer<typeof passkeyBackupResponse>;
export type MyChannels = z.infer<typeof myChannelsResponse>;
export type RecoverChannelsRequest = z.input<typeof recoverChannelsRequest>;
export type PrepareLicenceResponse = z.infer<typeof prepareLicenceResponse>;
export type ConfirmLicenceRequest = z.input<typeof confirmLicenceRequest>;
export type ConfirmLicenceResponse = z.infer<typeof confirmLicenceResponse>;
export type ExitRequest = z.input<typeof exitRequest>;
export type ReportRequest = z.input<typeof reportRequest>;
export type DeviceCheckRequest = z.input<typeof deviceCheckRequest>;
export type DeviceCheckResponse = z.infer<typeof deviceCheckResponse>;
export type HubInfo = z.infer<typeof hubInfoResponse>;
export type NetworkInfo = z.infer<typeof networkResponse>;
export type DevAuthRequest = z.input<typeof devAuthRequest>;
export type DevAuthResponse = z.infer<typeof devAuthResponse>;
export type CreateGameRequest = z.input<typeof createGameRequest>;
export type UpdatePriceRequest = z.input<typeof updatePriceRequest>;
export type UpdateGameSettingsRequest = z.input<typeof updateGameSettingsRequest>;
export type PayoutRequest = z.input<typeof payoutRequest>;

export type { Arm, Budget, BuildReport, Dashboard, GamePublic, MeResponse, MinuteResponse, PlayTokenResponse, StartSessionResponse, StreamEvent };

export type NoticeDto = HeartbeatResponse["notices"][number];

export interface StreamHandlers {
  onEvent(event: StreamEvent): void;
  /** Connection state of the stream, for diagnostics; the stream reconnects by itself. */
  onStatus?(connected: boolean): void;
}

export interface OwndApi {
  readonly kind: "http" | "mock";

  // auth and players
  nonce(purpose: "player" | "developer"): Promise<NonceResponse>;
  registerPlayer(req: RegisterPlayerRequest): Promise<RegisterPlayerResponse>;
  sponsor(): Promise<SponsorResponse>;
  me(): Promise<MeResponse>;
  putBudget(req: PutBudgetRequest): Promise<Budget>;
  recordPasskey(req: PasskeyRecordRequest): Promise<void>;
  passkeyBackup(credentialId: string): Promise<PasskeyBackup | null>;
  myChannels(): Promise<MyChannels>;
  recoverChannels(req: RecoverChannelsRequest): Promise<MyChannels>;

  // games: the library and game pages
  listGames(): Promise<GamePublic[]>;
  getGame(slug: string, visitorId: string): Promise<{ game: GamePublic; arm: Arm }>;
  funnel(req: FunnelRequest): Promise<void>;

  // sessions
  startSession(req: StartSessionRequest): Promise<StartSessionResponse>;
  heartbeat(sessionId: string, req: HeartbeatRequest): Promise<HeartbeatResponse>;
  endSession(sessionId: string, req: EndSessionRequest): Promise<EndSessionResponse>;
  /** Fire-and-forget end on pagehide (navigator.sendBeacon); returns whether it was queued. */
  endSessionBeacon(sessionId: string, req: EndSessionRequest): boolean;
  stream(sessionId: string, ticket: string, handlers: StreamHandlers): () => void;
  /** A fresh play token for the game's own server, or why there is none (see packages/core/src/play-token.ts). */
  playToken(sessionId: string): Promise<PlayTokenResponse>;

  // minutes
  requestMinute(req: MinuteRequest): Promise<MinuteResponse>;
  minuteResult(paymentHash: string, req: MinuteResultRequest): Promise<MinuteResultResponse>;
  receipts(slug: string): Promise<ReceiptsResponse>;

  // licences
  prepareLicence(slug: string): Promise<PrepareLicenceResponse>;
  confirmLicence(slug: string, req: ConfirmLicenceRequest): Promise<ConfirmLicenceResponse>;

  // feedback
  exit(req: ExitRequest): Promise<void>;
  report(req: ReportRequest): Promise<ReportResponse>;

  // device check (phone tests)
  hubInfo(): Promise<HubInfo>;
  network(): Promise<NetworkInfo>;
  sendDeviceCheck(req: DeviceCheckRequest): Promise<DeviceCheckResponse>;

  // developer
  devAuth(req: DevAuthRequest): Promise<DevAuthResponse>;
  devGames(): Promise<GamePublic[]>;
  createGame(req: CreateGameRequest): Promise<GamePublic>;
  uploadBuild(gameId: string, file: File | Blob, fileName: string): Promise<BuildReport>;
  updatePrice(gameId: string, req: UpdatePriceRequest): Promise<GamePublic>;
  updateSettings(gameId: string, req: UpdateGameSettingsRequest): Promise<GamePublic>;
  setPayout(req: PayoutRequest): Promise<void>;
  dashboard(gameId: string): Promise<Dashboard>;
  /** Read-only dashboard of a pilot game run by Ownd; no developer account needed. */
  pilotDashboard(slug: string): Promise<Dashboard>;
}
