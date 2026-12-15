import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { generatePlayTokenSeed, playTokenKeyFromSeed, signPlayToken, type PlayTokenClaims } from "@ownd/play-token";
import { CLOSE, DotBoardServer, type ServerMessage } from "../src/server";

/** Ownd uses ports 43000-43099; this example's tests own 43071. */
const PORT = 43071;
const GAME = "dot-board";
const ownd = playTokenKeyFromSeed(generatePlayTokenSeed());
const forger = playTokenKeyFromSeed(generatePlayTokenSeed());

let now = 1_800_000_000_000;
let server: DotBoardServer;

beforeEach(async () => {
  now = 1_800_000_000_000;
  server = new DotBoardServer({ publicKey: ownd.publicKeyHex, game: GAME, network: "testnet", now: () => now, checkIntervalMs: 10, helloTimeoutMs: 300, clockToleranceMs: 0 });
  await server.listen(PORT);
});
afterEach(async () => server.close());

function token(over: Partial<PlayTokenClaims> = {}, key = ownd): string {
  return signPlayToken(
    { v: 1, iss: "ownd", kid: key.kid, net: "testnet", game: GAME, sub: "player-one-sub", sid: "se_one", state: "paid", paidUntil: now + 60_000, iat: now, exp: now + 30_000, ...over },
    key,
  );
}

class Client {
  readonly ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  readonly messages: ServerMessage[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  constructor() {
    this.ws.on("message", (d) => this.messages.push(JSON.parse(d.toString()) as ServerMessage));
    this.closed = new Promise((resolve) => this.ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() })));
  }
  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws.once("open", () => resolve());
      this.ws.once("error", reject);
    });
  }
  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }
  /** Resolves with the first message of `type` (already received or still to come). */
  next<T extends ServerMessage["type"]>(type: T, after = 0): Promise<Extract<ServerMessage, { type: T }>> {
    return new Promise((resolve, reject) => {
      const check = () => {
        const m = this.messages.slice(after).find((x) => x.type === type);
        if (m) {
          clearInterval(timer);
          resolve(m as Extract<ServerMessage, { type: T }>);
        }
      };
      const timer = setInterval(check, 5);
      check();
      setTimeout(() => {
        clearInterval(timer);
        reject(new Error(`no ${type} message`));
      }, 2_000);
    });
  }
  get isOpen(): boolean {
    return this.ws.readyState === WebSocket.OPEN;
  }
}

async function join(tok = token()): Promise<Client> {
  const c = new Client();
  await c.open();
  c.send({ type: "hello", token: tok });
  return c;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Dot Board server", () => {
  it("lets a player with a valid play token onto the board", async () => {
    const c = await join();
    const welcome = await c.next("welcome");
    expect(welcome.you).toBe("player-one-sub");
    expect(welcome.dots.map((d) => d.id)).toEqual(["player-one-sub"]);
    expect(server.size).toBe(1);
  });

  it("refuses an expired token", async () => {
    const c = await join(token({ iat: now - 60_000, exp: now - 1 }));
    expect(await c.closed).toEqual({ code: CLOSE.unauthorized, reason: "expired" });
    expect(server.size).toBe(0);
  });

  it("refuses forged and tampered tokens", async () => {
    const forged = await join(token({ kid: forger.kid }, forger));
    expect(await forged.closed).toEqual({ code: CLOSE.unauthorized, reason: "unknown_key" });

    const [, sig] = token({ state: "free" }).split(".");
    const owned = token({ state: "owned", paidUntil: null, exp: now + 3_600_000 }).split(".")[0];
    const tampered = await join(`${owned}.${sig}`);
    expect(await tampered.closed).toEqual({ code: CLOSE.unauthorized, reason: "bad_signature" });

    const garbage = await join("hello.world");
    expect(await garbage.closed).toEqual({ code: CLOSE.unauthorized, reason: "malformed" });
    expect(server.size).toBe(0);
  });

  it("refuses tokens for another game or network", async () => {
    expect(await (await join(token({ game: "other-game" }))).closed).toEqual({ code: CLOSE.unauthorized, reason: "wrong_game" });
    expect(await (await join(token({ net: "mainnet" }))).closed).toEqual({ code: CLOSE.unauthorized, reason: "wrong_network" });
  });

  it("closes a connection that never says hello, or says something else first", async () => {
    const silent = new Client();
    await silent.open();
    expect(await silent.closed).toEqual({ code: CLOSE.unauthorized, reason: "no play token" });
    const rude = new Client();
    await rude.open();
    rude.send({ type: "move", dx: 1, dy: 0 });
    expect((await rude.closed).code).toBe(CLOSE.unauthorized);
  });

  it("cuts a player off when tokens stop arriving", async () => {
    const c = await join(token({ exp: now + 30_000 }));
    await c.next("welcome");
    now += 29_000;
    await sleep(50);
    expect(c.isOpen).toBe(true);
    now += 1_000;
    expect(await c.closed).toEqual({ code: CLOSE.expired, reason: "play token expired" });
    expect(server.size).toBe(0);
  });

  it("keeps a player whose fresh tokens keep arriving, then cuts them off when they stop", async () => {
    const c = await join();
    await c.next("welcome");
    for (let i = 0; i < 5; i++) {
      now += 10_000;
      c.send({ type: "token", token: token({ sid: i < 2 ? "se_one" : "se_two" }) }); // a new Ownd session keeps the same player
      await sleep(30);
    }
    expect(c.isOpen).toBe(true); // 50 s in, past the first token's 30 s
    now += 30_000;
    expect((await c.closed).code).toBe(CLOSE.expired);
  });

  it("refuses a refresh with a bad token or another player's token", async () => {
    const a = await join();
    await a.next("welcome");
    a.send({ type: "token", token: token({ sub: "someone-else" }) });
    expect(await a.closed).toEqual({ code: CLOSE.unauthorized, reason: "token is for another player" });

    const b = await join();
    await b.next("welcome");
    b.send({ type: "token", token: token({ game: "other-game" }) });
    expect(await b.closed).toEqual({ code: CLOSE.unauthorized, reason: "wrong_game" });
  });

  it("allows one connection per player: a new one replaces the old", async () => {
    const first = await join();
    await first.next("welcome");
    const second = await join();
    await second.next("welcome");
    expect((await first.closed).code).toBe(CLOSE.replaced);
    expect(server.size).toBe(1);
    expect(second.isOpen).toBe(true);
  });

  it("shares every move with everyone on the board", async () => {
    const a = await join(token({ sub: "player-a" }));
    const welcome = await a.next("welcome");
    const start = welcome.dots[0]!;
    const b = await join(token({ sub: "player-b" }));
    await b.next("welcome");
    const seen = b.messages.length;
    a.send({ type: "move", dx: start.x === 0 ? 1 : -1, dy: 0 });
    const board = await b.next("board", seen);
    const moved = board.dots.find((d) => d.id === "player-a")!;
    expect(Math.abs(moved.x - start.x)).toBe(1);
    expect(board.dots.map((d) => d.id).sort()).toEqual(["player-a", "player-b"]);
    // Quick taps all count; past 20 moves in a second the rest are dropped (every accepted move is broadcast).
    const before = b.messages.length;
    for (let i = 0; i < 25; i++) a.send({ type: "move", dx: 0, dy: 1 });
    await sleep(100);
    const boards = b.messages.slice(before).filter((m) => m.type === "board");
    expect(boards).toHaveLength(19); // the first move above used one of the 20
    const last = boards.at(-1)!.dots.find((d) => d.id === "player-a")!;
    expect(last.y).toBe(15); // clamped to the board
    a.send({ type: "move", dx: 5, dy: 0 }); // not a unit step: refused
    expect((await a.closed).code).toBe(CLOSE.badMessage);
  });
});
