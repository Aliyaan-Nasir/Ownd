/**
 * Watchtower relay for in-page wallets: see services/watchtower.ts. Off unless WATCHTOWER_RPC_URL is set.
 *
 * The in-page node's watchtower client (jsonrpsee's wasm client) speaks JSON-RPC over a WebSocket, so the relay
 * accepts a WebSocket at /api/watchtower/:identity/:signature (the credential is checked before the upgrade);
 * the same path also takes plain HTTP POSTs (one request or a batch) for other clients.
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { FastifyInstance } from "fastify";
import { WebSocketServer, type WebSocket } from "ws";
import type { Ctx } from "../context";
import { WATCHTOWER_LIMIT } from "../lib/http";
import { relayClosed, relayOpened, relayWatchtower, watchtowerPlayer } from "../services/watchtower";

const PATH_RE = /^\/api\/watchtower\/(0x[0-9a-fA-F]{66})\/(0x[0-9a-fA-F]{130})\/?$/;
/** Messages per connection per minute, and the largest message (settlement data is a few kilobytes). */
const WS_MESSAGES_PER_MINUTE = 240;
const WS_MAX_BYTES = 256 * 1024;
const WS_PING_MS = 25_000;

export async function registerWatchtowerRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.post<{ Params: { identity: string; signature: string } }>("/api/watchtower/:identity/:signature", { config: WATCHTOWER_LIMIT }, async (req, reply) => {
    if (!ctx.config.watchtowerRpcUrl) return reply.status(404).send({ code: "not_found", message: "No watchtower on this deployment." });
    const who = await watchtowerPlayer(ctx, req.params.identity.toLowerCase(), req.params.signature.toLowerCase());
    if (!who) return reply.status(401).send({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "unknown wallet" } });
    return relayWatchtower(ctx, who, req.body);
  });

  if (!ctx.config.watchtowerRpcUrl) return;
  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_BYTES });
  const refuse = (socket: Duplex, status: number, text: string) => {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  };

  app.server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const m = PATH_RE.exec((req.url ?? "").split("?")[0] ?? "");
    if (!m) return; // not ours: other upgrade handlers (or none) decide
    void (async () => {
      const who = await watchtowerPlayer(ctx, m[1]!.toLowerCase(), m[2]!.toLowerCase()).catch(() => null);
      if (!who) return refuse(socket, 401, "Unauthorized");
      wss.handleUpgrade(req, socket, head, (ws) => serve(ws, who));
    })();
  });

  const serve = (ws: WebSocket, who: { playerId: string; nodePubkey: string }) => {
    ctx.log.info({ playerId: who.playerId }, "watchtower relay connected");
    relayOpened(who.playerId);
    // Keep the link alive: an idle WebSocket through the proxy was dropped after a few minutes, and the in-page node's
    // watchtower client never reconnects. The browser answers pings by itself.
    const ping = setInterval(() => {
      if (ws.readyState === ws.OPEN) ws.ping();
    }, WS_PING_MS);
    let windowStart = Date.now();
    let count = 0;
    let chain = Promise.resolve();
    ws.on("message", (data) => {
      ctx.log.debug({ playerId: who.playerId, bytes: data.toString().length, head: data.toString().slice(0, 80) }, "watchtower relay message");
      const now = Date.now();
      if (now - windowStart > 60_000) {
        windowStart = now;
        count = 0;
      }
      if (++count > WS_MESSAGES_PER_MINUTE) {
        ws.close(1008, "too many messages");
        return;
      }
      // One at a time, in order: a revocation update must never overtake the watch it belongs to.
      chain = chain.then(async () => {
        let body: unknown;
        try {
          body = JSON.parse(data.toString());
        } catch {
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }));
          return;
        }
        const reply = await relayWatchtower(ctx, who, body);
        ctx.log.debug({ playerId: who.playerId, reply: JSON.stringify(reply).slice(0, 120), open: ws.readyState === ws.OPEN }, "watchtower relay reply");
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(reply));
      }).catch((err: unknown) => {
        // Never leave the chain rejected: every later message would be dropped without a reply.
        ctx.log.error({ err: (err as Error).message, playerId: who.playerId }, "watchtower relay message failed");
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "relay error" } }));
      });
    });
    ws.on("close", (code) => {
      clearInterval(ping);
      relayClosed(who.playerId);
      ctx.log.info({ playerId: who.playerId, code }, "watchtower relay closed");
    });
    ws.on("error", (err) => ctx.log.warn({ playerId: who.playerId, err: err.message }, "watchtower relay socket error"));
  };

  // Before the server waits for its connections: upgraded sockets are not the HTTP server's to close, so a later hook
  // would only run once every page had left by itself (a restart used to hang for about a minute).
  app.addHook("preClose", async () => {
    for (const c of wss.clients) c.terminate();
    wss.close();
  });
}
