import net from "node:net";

/**
 * TCP proxy that can simulate a network cut: during a cut it destroys every live connection and
 * refuses new ones. Used for Wi-Fi-cut drills, because this shared Mac's own network must not be touched.
 */
export class ChaosProxy {
  private server: net.Server | null = null;
  private readonly sockets = new Set<net.Socket>();
  private cutUntil = 0;
  connections = 0;
  refused = 0;

  constructor(
    readonly listenPort: number,
    readonly targetPort: number,
    readonly targetHost = "127.0.0.1",
  ) {}

  start(): Promise<void> {
    this.server = net.createServer((client) => {
      if (Date.now() < this.cutUntil) {
        this.refused++;
        client.destroy();
        return;
      }
      this.connections++;
      const upstream = net.connect(this.targetPort, this.targetHost);
      for (const s of [client, upstream]) {
        this.sockets.add(s);
        s.on("close", () => this.sockets.delete(s));
        s.on("error", () => s.destroy());
      }
      client.pipe(upstream);
      upstream.pipe(client);
      client.on("close", () => upstream.destroy());
      upstream.on("close", () => client.destroy());
    });
    return new Promise((resolve) => this.server!.listen(this.listenPort, "127.0.0.1", resolve));
  }

  /** Drops all connections now and refuses new ones for `ms`. */
  cut(ms: number): void {
    this.cutUntil = Date.now() + ms;
    for (const s of this.sockets) s.destroy();
  }

  get live(): number {
    return this.sockets.size;
  }

  stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    return new Promise((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }
}
