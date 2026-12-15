/**
 * Dot Board: a tiny shared board where every connected player moves one dot. It exists to show how a game
 * server enforces Ownd's meter with play tokens:
 *
 * - The first message on a connection must be `{ type: "hello", token }` within a few seconds; the token is
 *   verified offline with Ownd's public key and must be for this game. (Not in the URL: URLs end up in logs.)
 * - The page sends every fresh token as `{ type: "token", token }`; it must be valid and for the same player.
 * - A player whose newest token expires is disconnected (close code 4402): the player stopped paying, paused,
 *   or closed the page. One live connection per player: a new one replaces the old (4409).
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { verifyPlayToken, type PlayTokenClaims, type PlayTokenPublicKey } from "@ownd/play-token";
import { WebSocket, WebSocketServer, type RawData } from "ws";

export const BOARD_SIZE = 16;
/** Close codes this server uses (4000-4999 are free for applications). */
export const CLOSE = { badMessage: 4400, unauthorized: 4401, expired: 4402, replaced: 4409 } as const;

export interface DotBoardOptions {
  /** Ownd's play token public key (hex, raw bytes or JWK), or several during a key rotation. */
  publicKey: PlayTokenPublicKey | PlayTokenPublicKey[];
  /** This game's slug on Ownd; tokens for any other game are refused. */
  game: string;
  /** When set, tokens must name this network (for example "testnet"). */
  network?: string;
  /** Clock in Unix ms (tests move it by hand). */
  now?: () => number;
  /** How often expiry is checked (default 1000 ms). */
  checkIntervalMs?: number;
  /** Time allowed for the hello message (default 5000 ms). */
  helloTimeoutMs?: number;
  /** Clock tolerance for token times (default 2000 ms). */
  clockToleranceMs?: number;
}

export interface Dot {
  id: string;
  x: number;
  y: number;
}

export type ClientMessage = { type: "hello"; token: string } | { type: "token"; token: string } | { type: "move"; dx: number; dy: number };
export type ServerMessage = { type: "welcome"; you: string; size: number; dots: Dot[] } | { type: "board"; dots: Dot[] };

interface Player {
  ws: WebSocket;
  claims: PlayTokenClaims;
  dot: Dot;
  /** Start of the current one-second move window and the moves in it. */
  moveWindow: number;
  moves: number;
}

/** Quick taps all count; a flood is dropped. */
const MOVES_PER_SECOND = 20;
const MAX_MESSAGE_BYTES = 4096;

function parseMessage(data: RawData): ClientMessage | null {
  let m: unknown;
  try {
    m = JSON.parse(data.toString());
  } catch {
    return null;
  }
  if (typeof m !== "object" || m === null) return null;
  const o = m as Record<string, unknown>;
  if ((o.type === "hello" || o.type === "token") && typeof o.token === "string") return { type: o.type, token: o.token };
  if (o.type === "move" && [-1, 0, 1].includes(o.dx as number) && [-1, 0, 1].includes(o.dy as number)) return { type: "move", dx: o.dx as number, dy: o.dy as number };
  return null;
}

const clamp = (n: number) => Math.max(0, Math.min(BOARD_SIZE - 1, n));

export class DotBoardServer {
  readonly http: Server;
  private readonly wss: WebSocketServer;
  private readonly players = new Map<string, Player>();
  private readonly now: () => number;
  private readonly checker: ReturnType<typeof setInterval>;

  constructor(private readonly opts: DotBoardOptions) {
    this.now = opts.now ?? Date.now;
    this.http = createServer((req, res) => {
      if (req.url === "/healthz") {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, players: this.players.size }));
        return;
      }
      res.writeHead(404).end();
    });
    this.wss = new WebSocketServer({ server: this.http, maxPayload: MAX_MESSAGE_BYTES });
    this.wss.on("connection", (ws) => this.accept(ws));
    this.checker = setInterval(() => this.expire(), opts.checkIntervalMs ?? 1_000);
  }

  /** Listens on host:port; resolves with the bound port. */
  listen(port: number, host = "127.0.0.1"): Promise<number> {
    return new Promise((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(port, host, () => resolve((this.http.address() as AddressInfo).port));
    });
  }

  async close(): Promise<void> {
    clearInterval(this.checker);
    for (const ws of this.wss.clients) ws.terminate();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    await new Promise<void>((resolve) => this.http.close(() => resolve()));
  }

  /** Number of players currently on the board. */
  get size(): number {
    return this.players.size;
  }

  private verify(token: string) {
    return verifyPlayToken(token, {
      publicKey: this.opts.publicKey,
      game: this.opts.game,
      network: this.opts.network,
      now: this.now(),
      clockToleranceMs: this.opts.clockToleranceMs,
    });
  }

  private accept(ws: WebSocket): void {
    let player: Player | null = null;
    const helloTimer = setTimeout(() => ws.close(CLOSE.unauthorized, "no play token"), this.opts.helloTimeoutMs ?? 5_000);

    ws.on("message", (data) => {
      const msg = parseMessage(data);
      if (!msg) return ws.close(CLOSE.badMessage, "bad message");
      if (!player) {
        if (msg.type !== "hello") return ws.close(CLOSE.unauthorized, "say hello with a play token first");
        const r = this.verify(msg.token);
        if (!r.ok) return ws.close(CLOSE.unauthorized, r.reason);
        clearTimeout(helloTimer);
        player = this.join(ws, r.claims);
        return;
      }
      if (msg.type === "token") {
        const r = this.verify(msg.token);
        // A fresh token must be valid and for the same player (sid changes when Ownd starts a new session).
        if (!r.ok) return ws.close(CLOSE.unauthorized, r.reason);
        if (r.claims.sub !== player.claims.sub) return ws.close(CLOSE.unauthorized, "token is for another player");
        if (r.claims.exp > player.claims.exp) player.claims = r.claims;
      } else if (msg.type === "move") {
        const t = this.now();
        if (t - player.moveWindow >= 1_000) {
          player.moveWindow = t;
          player.moves = 0;
        }
        if (++player.moves > MOVES_PER_SECOND) return;
        player.dot.x = clamp(player.dot.x + msg.dx);
        player.dot.y = clamp(player.dot.y + msg.dy);
        this.broadcast();
      }
    });

    ws.on("close", () => {
      clearTimeout(helloTimer);
      if (player && this.players.get(player.claims.sub) === player) {
        this.players.delete(player.claims.sub);
        this.broadcast();
      }
    });
  }

  private join(ws: WebSocket, claims: PlayTokenClaims): Player {
    const old = this.players.get(claims.sub);
    if (old) old.ws.close(CLOSE.replaced, "replaced by a newer connection");
    const dot = old?.dot ?? { id: claims.sub, x: Math.floor(Math.random() * BOARD_SIZE), y: Math.floor(Math.random() * BOARD_SIZE) };
    const player: Player = { ws, claims, dot, moveWindow: 0, moves: 0 };
    this.players.set(claims.sub, player);
    this.send(ws, { type: "welcome", you: claims.sub, size: BOARD_SIZE, dots: this.dots() });
    this.broadcast();
    return player;
  }

  /** Disconnects every player whose newest token has expired. */
  private expire(): void {
    const cutoff = this.now() - (this.opts.clockToleranceMs ?? 2_000);
    let removed = false;
    for (const p of this.players.values()) {
      if (cutoff >= p.claims.exp) {
        this.players.delete(p.claims.sub);
        p.ws.close(CLOSE.expired, "play token expired");
        removed = true;
      }
    }
    if (removed) this.broadcast();
  }

  private dots(): Dot[] {
    return [...this.players.values()].map((p) => ({ ...p.dot }));
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  private broadcast(): void {
    const msg: ServerMessage = { type: "board", dots: this.dots() };
    for (const p of this.players.values()) this.send(p.ws, msg);
  }
}
