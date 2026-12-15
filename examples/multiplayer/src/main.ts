/**
 * Runs the Dot Board server.
 *   GAME_SLUG       the game's slug on Ownd (required)
 *   OWND_API_URL    Ownd API base, for the public key at /api/play-token/key (default http://127.0.0.1:43001)
 *   OWND_PUBLIC_KEY the key as hex instead of fetching it
 *   OWND_NETWORK    require tokens for this network, for example "testnet" (optional)
 *   PORT, HOST      listener (default 127.0.0.1:43070)
 */
import { DotBoardServer } from "./server";

const game = process.env.GAME_SLUG;
if (!game) throw new Error("set GAME_SLUG to the game's slug on Ownd");
const api = (process.env.OWND_API_URL ?? "http://127.0.0.1:43001").replace(/\/$/, "");

async function publicKey(): Promise<string> {
  if (process.env.OWND_PUBLIC_KEY) return process.env.OWND_PUBLIC_KEY;
  const res = await fetch(`${api}/api/play-token/key`);
  if (!res.ok) throw new Error(`could not fetch the play token key from ${api}: HTTP ${res.status}`);
  const body = (await res.json()) as { publicKey: string };
  return body.publicKey;
}

const server = new DotBoardServer({ publicKey: await publicKey(), game, network: process.env.OWND_NETWORK || undefined });
const port = await server.listen(Number(process.env.PORT ?? 43070), process.env.HOST ?? "127.0.0.1");
console.error(`dot board for ${game} on ws://${process.env.HOST ?? "127.0.0.1"}:${port}`);

const stop = () => void server.close().then(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
