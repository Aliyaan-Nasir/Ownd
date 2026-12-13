/**
 * Server-sent events per play session (`GET /api/sessions/:id/stream`). Single process, in memory.
 */
import type { ServerResponse } from "node:http";
import type { StreamEvent } from "@ownd/core";

interface Stream {
  res: ServerResponse;
  playerId: string;
  gameId: string;
}

export class SseHub {
  private readonly bySession = new Map<string, Set<Stream>>();
  private readonly timer: NodeJS.Timeout;

  constructor(keepaliveMs = 15_000) {
    // Comments keep proxies from closing idle streams.
    this.timer = setInterval(() => this.broadcastComment("keepalive"), keepaliveMs);
    this.timer.unref();
  }

  attach(sessionId: string, playerId: string, gameId: string, res: ServerResponse): void {
    let set = this.bySession.get(sessionId);
    if (!set) {
      set = new Set();
      this.bySession.set(sessionId, set);
    }
    const stream = { res, playerId, gameId };
    set.add(stream);
    res.on("close", () => {
      set.delete(stream);
      if (set.size === 0 && this.bySession.get(sessionId) === set) this.bySession.delete(sessionId);
    });
  }

  publish(sessionId: string, event: StreamEvent): number {
    const set = this.bySession.get(sessionId);
    if (!set) return 0;
    const frame = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const s of set) s.res.write(frame);
    return set.size;
  }

  /** Publishes to every open stream of the player, or only those playing `gameId`. */
  publishToPlayer(playerId: string, event: StreamEvent, gameId?: string): number {
    let n = 0;
    for (const [sessionId, set] of this.bySession) {
      if ([...set].some((s) => s.playerId === playerId && (!gameId || s.gameId === gameId))) n += this.publish(sessionId, event);
    }
    return n;
  }

  /** Ends every stream of a session (after takeover or end). */
  close(sessionId: string): void {
    const set = this.bySession.get(sessionId);
    if (!set) return;
    for (const s of set) s.res.end();
    this.bySession.delete(sessionId);
  }

  count(sessionId: string): number {
    return this.bySession.get(sessionId)?.size ?? 0;
  }

  private broadcastComment(text: string): void {
    for (const set of this.bySession.values()) for (const s of set) s.res.write(`: ${text}\n\n`);
  }

  shutdown(): void {
    clearInterval(this.timer);
    for (const id of [...this.bySession.keys()]) this.close(id);
  }
}
