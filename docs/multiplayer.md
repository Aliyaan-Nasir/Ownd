# Multiplayer and streamed games: play tokens

Ownd meters play in the player's browser: the play page pauses the game the moment payment stops.
A game with its own server (multiplayer, cloud streaming, server-side saves) cannot trust the browser, so Ownd also gives that server a way to check, for itself, that a player may play right now.
That check is the **play token**: a short-lived statement, signed by Ownd, that one player's session of your game is in its free minutes, has paid minutes left, or owns the game.

Your server accepts a player only with a valid token and drops them when their tokens stop arriving.
Single-player games need none of this and are not affected: the play page fetches tokens only for games that ask for them.

## How it works

1. Your game calls `ownd.onPlayToken(...)` (or `ownd.playToken()`) from the Ownd SDK, which the pause shim provides as `window.ownd`.
2. The play page asks the Ownd API for a token for the player's session and posts it into your game frame.
3. Your game sends the token to your server, which verifies it offline with Ownd's public key.
4. While the game runs, the page fetches a fresh token every 7 seconds, at once when a paid minute is covered, and again when play resumes after a pause.
5. A token lives at most 20 seconds, and never past the player's covered play time plus 5 seconds.
   When tokens stop (the player stopped paying, paused, closed the tab, or the API refused), the last one expires and your server drops the player.

## 1. In the game: the SDK

```js
// window.ownd is installed by Ownd's pause shim, the first script on every game page.
let socket = null;

function useToken(token) {
  if (!token) return; // no token right now: the last one will expire on the server
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "token", token }));
  else if (!socket) connect(token);
}

window.ownd.onPlayToken(useToken); // every new token, or null; never called synchronously
useToken(window.ownd.playToken()); // the current token, or null until the first one arrives
```

- `ownd.playToken()` returns the current token or `null`.
  The first call asks the play page to start sending tokens, so expect `null` the first time and a token a moment later.
- `ownd.onPlayToken(cb)` calls `cb(token)` for every new token (and `null` when the player may not play right now), and returns an unsubscribe function.
- Send the token in your first WebSocket message, not in the URL: URLs end up in access logs.
- Tokens keep arriving while the game runs and stop while it is paused.
  Expect your server to drop a player after a long pause, and reconnect when the next token arrives.

The SDK needs shim 1.1.0 or later; the game host serves the current shim to every game automatically.

## 2. On the server: verify every token

In Node, use the dependency-free verifier in `packages/play-token` (`@ownd/play-token`):

```ts
import { verifyPlayToken } from "@ownd/play-token";

const r = verifyPlayToken(token, { publicKey: OWND_PUBLIC_KEY, game: "your-game-slug", network: "testnet" });
if (!r.ok) closeConnection(r.reason); // malformed, bad_signature, unknown_key, wrong_game, wrong_network, expired, ...
else admit(r.claims.sub, r.claims.exp);
```

For Deno, Bun, Cloudflare Workers and other runtimes without `node:crypto`, import `@ownd/play-token/web`: the same function, async, on WebCrypto.

Rules that make the check hold:
- Verify the token in the first message and refuse anything else first; give the client a few seconds, then close.
- Keep the newest `exp` you have seen per connection and drop the player once it passes (allow a second or two of clock difference).
- Accept a refreshed token only if it verifies and has the same `sub` as the connection; `sid` changes when Ownd starts a new session for the same player.
- Keep one live connection per `sub`: a token is a bearer credential, so a second connection with the same `sub` should replace the first.
- Always check `game`: a token for another game must never work on yours.

You can also verify without the package; the format is small enough to check by hand (Node shown):

```ts
import { createPublicKey, verify } from "node:crypto";

const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: jwk.x }, format: "jwk" });
const [payload, signature] = token.split(".");
const ok = verify(null, Buffer.from(payload, "ascii"), key, Buffer.from(signature, "base64url"));
const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
// then check claims.iss === "ownd", claims.v === 1, claims.game, and Date.now() < claims.exp
```

## The public key

`GET /api/play-token/key` (no authentication, cacheable for 5 minutes):

```json
{
  "alg": "Ed25519",
  "kid": "3f1c0a9be2d47c18",
  "publicKey": "3f1c0a9be2d47c18...64 hex characters",
  "jwk": { "kty": "OKP", "crv": "Ed25519", "x": "PxwKm-LUfBg...", "kid": "3f1c0a9be2d47c18", "alg": "EdDSA", "use": "sig" },
  "issuer": "ownd",
  "net": "testnet",
  "ttlMs": 20000
}
```

Fetch it at start-up and pin it in your configuration once you trust it.
Every token names its key in `kid` (the first 8 bytes of the public key, hex).
During a key rotation, pass both keys to `verifyPlayToken` (`publicKey: [oldKey, newKey]`).

## Online verification

`POST /api/play-token/verify` with `{ "token": "...", "game": "your-game-slug" }` answers `{ "valid": true, "claims": { ... } }` or `{ "valid": false, "reason": "expired" }`.
It runs the same checks as the offline verifier and one more: the token's session must still be open, so a session that ended (the player quit or moved to another device) is refused at once rather than when its token expires.
It is limited to 120 requests a minute per IP address, so use it for occasional checks (a login, a purchase) and verify every token offline.

## Token format and fields

`token = base64url(payload JSON) + "." + base64url(Ed25519 signature)`, unpadded base64url, at most 2048 characters (real tokens are about 400).
The signature covers the ASCII bytes of the first segment exactly as received.
It is deliberately not a JWT: there is no header and no algorithm to negotiate, and times are Unix milliseconds like everywhere else in Ownd.

| Field | Meaning |
|---|---|
| `v` | Format version, `1`. Refuse other versions. |
| `iss` | Always `"ownd"`. |
| `kid` | Id of the signing key: the first 8 bytes of its public key, hex. |
| `net` | Payment network, `"testnet"` today. |
| `game` | Your game's slug. Refuse tokens for any other game. |
| `sub` | Pseudonymous player id: stable for one player in your game, different in every other game. Use it as your player key. |
| `sid` | Ownd play session id; changes when the player reloads or switches device. |
| `state` | `"free"` (free minutes), `"paid"` (paid or make-good minutes) or `"owned"`. |
| `paidUntil` | Unix ms when the covered play time runs out if the player plays without pause; `null` when owned. |
| `iat` | Issued at, Unix ms. |
| `exp` | Expires at, Unix ms: at most 20 s after `iat` and at most 5 s after `paidUntil`. |

## Try the example

`examples/multiplayer` is Dot Board, a tiny original game: every player moves one dot on a shared board.
- `examples/multiplayer/src/server.ts` is the server: Node, WebSockets, every rule above.
- `examples/multiplayer/game/` is the client, plain HTML and JavaScript with no build step; zip the folder and upload it as a game.
- Run the server with `GAME_SLUG=<slug> pnpm --filter @ownd/example-multiplayer start` (it fetches the key from the local API on port 43001 and listens on 43070), and set its address in the `dot-board-server` meta tag of `game/index.html`.
- `pnpm --filter @ownd/example-multiplayer test` proves that a valid token connects, that expired, forged, tampered and wrong-game tokens are refused, and that a player is cut off when tokens stop.

The API needs a signing key: `pnpm ops src/keys.ts` creates `keys/play-token.key` (git-ignored) and prints its public key.
Without it, the token routes answer `unavailable` and single-player play is unaffected.

## How play time is counted

The play page normally reports play time in its heartbeats, and a modified page could under-report it to stay in its free minutes forever.
Your server cannot tell, so Ownd counts the time a token is valid for as play time, on its own clock: each new token adds the time since the previous one, up to that token's expiry.
An honest page pauses and stops fetching tokens, so a pause costs the player the unused rest of the last token: 13 to 20 seconds, since tokens are refreshed every 7 seconds and live 20.
A pause cannot hand the rest back early: your server would still accept the token until it expires, so a modified page could keep playing for free.
The page then moves its own meter up to Ownd's count, so both agree on when the next minute is due.

## Threat model in plain words

What a valid token proves:
- Ownd signed it, for your game, within the last 20 seconds.
- At that moment the player's session was open, heard from within the last 45 seconds, not replaced by another device, and in its free minutes, covered by paid minutes, or owned.

What it does not prove, and what to do about it:
- **Tokens are bearer credentials.**
  Whoever holds one can use it until it expires.
  A paying player could pass their tokens to a friend; one connection per `sub` limits that to one seat per payer, and the short life limits the damage of a leaked token.
- **Revocation is by expiry.**
  A token stays valid for up to 20 seconds after the player stops.
  If that matters for an action, check it online first; the online check refuses tokens of ended sessions.
- **The browser is not trusted.**
  A modified page can skip the pause, but it cannot get tokens without paying: tokens come from Ownd's records of minutes the player's own wallet paid, and the time under each token is billed on Ownd's clock.
  The last token of a session can go unbilled for at most its remaining seconds.
- **Tokens for other games are useless to you and yours to them.**
  Every token names one game, and `sub` differs per game, so game servers cannot link one player across games.
  `sub` is derived from Ownd's signing key, so a key rotation changes every `sub`: keep that in mind if you store player data by `sub`.
- **Forgery needs Ownd's private key.**
  Changing any byte of the payload breaks the signature, and the verifier refuses unknown keys, other issuers, other versions and anything malformed.
  If the key is ever exposed, Ownd rotates it and the old key stops verifying anything new.
- **Clocks.**
  Verification allows 2 seconds of clock difference by default; keep your server on NTP.
- **Mock tokens.**
  Ownd's mock mode (local UI development) posts tokens with an all-zero signature that no key verifies; your server refuses them, as it should.
- **No personal data.**
  A token carries no wallet address, name or Ownd account id.
