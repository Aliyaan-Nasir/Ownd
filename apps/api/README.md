# @ownd/api

The Ownd backend: business state for players, games, minutes, licences and developers.
It never holds a wallet's keys; after a force close it forwards the watchtower's claim of a player's share to that player.
It talks to fnn nodes over localhost JSON-RPC and to CKB testnet through CCC.

## Run

- `pnpm --filter @ownd/api dev` starts it with `tsx watch` on `127.0.0.1:43001`.
- `pnpm --filter @ownd/api start` starts it once.
- `pnpm --filter @ownd/api seed` upserts the pilot developers and their games from `seed/games.json`.
- `pnpm --filter @ownd/api admin pending` lists games waiting for review.
- `pnpm --filter @ownd/api admin approve <slug>` puts a game in review live (there is no admin HTTP route).
- `pnpm --filter @ownd/api test` runs every route test against in-memory fakes (no node, no chain).
- `pnpm --filter @ownd/api typecheck` runs `tsc`.
- `pnpm --filter @ownd/api db:generate` writes a new SQL migration to `drizzle/` after a schema change.

Migrations in `drizzle/` are applied on every start.
The default database is embedded PGlite under `<repo>/var/db`; a `postgres://` URL uses node-postgres instead.
In `seed/games.json`, a developer's `ckbAddress` set to a real testnet address lets that pilot developer sign in to the dashboard.
Seeded games take the status written in the seed file (the pilot games are `live`); prices change only through the API.

## Environment

Every variable is documented with its default in `.env.example`.

- `PORT`, `HOST`: listener, `127.0.0.1:43001` by default.
- `PLAY_ORIGIN`: the web app's origins, comma-separated, the primary first (the same value as the game host's); every entry must be https on mainnet.
  It is only validated here: there is no CORS because the web app proxies `/api`.
- `GAMES_BASE_URL`: base for per-game origins, so `cube-composer` lives at `http://cube-composer.games.localhost:43002`.
- `GAMES_DIR`: where builds are unpacked for the game host.
- `DATABASE_URL`: `pglite://<dir>`, `memory:` or `postgres://...`.
- `HUB_RPC_URL`, `HUB_RPC_TOKEN`: the hub's fnn RPC and optional Biscuit token.
- `HUB_PEER_ADDRESS`: the multiaddr browsers dial, returned with every session.
- `CKB_RPC_URL`: CKB testnet RPC.
- `TREASURY_KEY_FILE`, `LICENCE_KEY_FILE`: 0x-prefixed 32-byte hex secrets for sponsor transfers and licence signing.
- `SPONSOR_AMOUNT_CKB` (1100), `SPONSOR_DAILY_CEILING` (CKB per day), `SPONSOR_PER_IP_DAILY`: testnet funding limits.
- `MINUTE_MS` (60000): the metered minute; smaller values apply everywhere, including evidence plausibility.
- `FEE_PPM` (111111): the hub fee assumed for fallback splits; direct minutes use the fee read from the hub channel.
- `INVOICE_EXPIRY_S` (300), `SESSION_SILENCE_MS` (45000), `INVOICE_CANCEL_GRACE_MS` (30000): timing of invoices and the session meter.
- `TRUST_PROXY`, `RATE_LIMIT`, `RATE_LIMIT_MAX` (per IP), `PLAYER_RATE_LIMIT_MAX` (per signed-in account), `MAX_UPLOAD_MB`: HTTP hardening.
- `ALLOWED_NODE_HOSTS` (`127.0.0.1:43021,127.0.0.1:43031`): `host:port` pairs a developer may name as a plain-http node RPC; https is always allowed and the hub's RPC never is.
- `BUILDS_PACKAGE` (`@ownd/builds`): module that processes build zips; an empty value disables uploads (503).
- `JOBS`: run the background jobs in this process.
- `PLAY_TOKEN_KEY_FILE` (`keys/play-token.key`): the Ed25519 seed that signs play tokens for game servers; without it the play token routes answer `unavailable` (see [docs/multiplayer.md](../../docs/multiplayer.md)).

## Routes

All bodies and responses follow `packages/core/src/api.ts`; errors are `{ code, message }` with a code from `ERROR_CODES`.
Player routes take `Authorization: Bearer <player token>`; developer routes take a developer token.
Every route is rate limited per client IP before authentication, and signed-in routes also per account.

Auth and player:
- `POST /api/auth/nonce` issues a single-use nonce valid for 5 minutes.
- `POST /api/players` verifies a CCC CkbSecp256k1 signature over `authMessage(nonce, "player")`, checks that the key's default lock is exactly the lock of `ckbAddress`, and returns a token.
- `POST /api/players` with a key that already has an account (for example a wallet restored with its passkey) returns a new token for that same player, with progress intact.
- `GET /api/me` returns budget, progress per game, sponsor grant and passkey record.
- `PUT /api/me/budget` sets the daily budget (above 0, at most $100).
- `POST /api/me/passkey` stores the credential id, PRF salt and optional encrypted backup.
- `GET /api/passkeys/:credentialId` (no auth, 10 a minute per IP) returns `{ credentialId, prfSalt, encryptedBackup }` so a cleared browser can restore its wallet with the passkey; nothing in it is usable without the passkey.
- `POST /api/sponsor` sends testnet CKB once per player, within a per-IP daily limit and a daily ceiling.
- `GET /api/health` reports the database and the hub.

Store and feedback:
- `GET /api/games` lists live games.
- `GET /api/games/:slug` returns the game and its store-copy arm, derived from `x-visitor-id` or the `ownd_vid` cookie (minted when absent); the id is always echoed in the `x-visitor-id` response header because the cookie is HttpOnly.
- `POST /api/funnel` records `opened` or `pressed_play` once per visitor, game and stage; every later stage is recorded by the server (`channel_ready` from the hub's channel list, the rest from payments and sessions).
- `POST /api/exit` stores the anonymous exit answers.
- `POST /api/reports` records a problem and makes the reporter's next minute free (one report credit per player, game and day).
- Reports from 3 different players who paid for the game, within 24 hours, send it to `review`: hidden from the library and from new players, still playable by anyone who already started it, until an operator approves it again.

Play:
- `POST /api/sessions` starts a session and holds the device lease: a second device gets 409 `device_conflict` unless `takeover`, which ends the old session and sends it an SSE `takeover`.
- `POST /api/sessions` must carry the visitor id (header or cookie), or the server-side funnel stages are not recorded for that player.
- `POST /api/sessions/:id/heartbeat` records progress (monotonic, never past the covered minutes) and returns pending notices; `minute` and `level` are bounded and oversized numbers are a 400.
- `POST /api/sessions/:id/end` returns the session receipt; it also accepts a `sendBeacon` text/plain body carrying the token.
- The page cannot declare a crash: a `crash` end reason is recorded as `error`.
- `GET /api/sessions/:id/stream?ticket=<streamTicket>` is the SSE stream; the ticket comes from `POST /api/sessions`, is scoped to that session and works only while it is open.
- `POST /api/minutes` returns `covered`, a `credit` or the minute's invoice (details below).
- `POST /api/minutes/:hash/result` takes the page's outcome: only `Success` with a preimage whose CKB hash is the payment hash marks a minute paid.
- `GET /api/minutes?slug=` returns the receipt rows for the drawer.
- `POST /api/licences/:slug/prepare` returns the signed compact licence once the player owns the game, byte for byte the same on every call.
- `POST /api/licences/:slug/confirm` records the mint; a job checks the Spore's content and lock on chain.

Play tokens (contract in `packages/core/src/play-token.ts`, guide in [docs/multiplayer.md](../../docs/multiplayer.md)):
- `POST /api/sessions/:id/play-token` returns a 20-second Ed25519-signed token for the player's open session (free minutes, covered paid minutes or owned), or `{ ok: false, reason }` (`not_covered`, `silent`, `unavailable`); ended or taken-over sessions get the same errors as a heartbeat.
- Time under a token counts as play on the server clock (an in-memory ledger per player and game), so a page cannot under-report play; the response carries the server's `activeMs` and the page raises its meter to it.
- `GET /api/play-token/key` (no auth) serves the public key as hex and JWK.
- `POST /api/play-token/verify` (no auth, 120 a minute per IP) verifies a token for a game and also refuses tokens of sessions that have ended.

Developer:
- `POST /api/dev/auth/nonce`, `POST /api/dev/auth` sign a developer in (CkbSecp256k1 wallets only, see below).
- `GET /api/dev/games`, `POST /api/dev/games` list and create games; plan problems come back as readable sentences.
- `POST /api/dev/games/:id/builds` streams a multipart zip to a temp file and processes it with the build package; one upload per developer at a time.
- A game's first build puts it in `review`; `admin approve <slug>` makes it live, and later builds of a live game stay live.
- `PUT /api/dev/games/:id/price` changes the price: increases never reach players who started, decreases lower their cap (under each player's minute lock) and grant ownership at once when already exceeded, and players who have not paid a minute yet take the whole new plan unless its rate is higher.
- `PUT /api/dev/payout` chooses the developer's own node (pubkey, RPC URL over https or an allowed host, invoice-only token) or the pilot account.
- `GET /api/dev/games/:id/dashboard` returns the dashboard.

## Minutes

Covered minutes are the free minutes plus paid minutes plus credits used.
A request for a minute below that answers `covered`; a minute above it answers 409 `not_due`.
For the next minute the server returns its live invoice if there is one, which makes (player, game, minute) the idempotency key.
A live invoice handed to a new session (reload or takeover) moves to that session.
A live invoice that charges more than is left under the player's cap (after a price drop) is cancelled and replaced; if it cannot be cancelled yet, the request is refused and nothing is charged.
Otherwise the server uses a free-minute credit, or checks the daily budget, verifies the signed evidence and creates an invoice.
Requests for one player and game run one at a time (the session is re-checked under that lock), and a partial unique index allows only one live invoice per minute.
The backend chooses a random preimage, so the invoice row with its payment hash exists before `new_invoice` is called.
Invoices are created with `hash_algorithm: "ckb_hash"` and `allow_trampoline_routing: true`, the latter required for hop hints at fnn 0.10.1.
The invoice amount is `splitCharge(charge, fee).invoiceAmount`, using the fee of the hub's channel that the hop hint names.
A replacement invoice is created only after `cancel_invoice` succeeded; if the node says the old one was paid, the minute is settled instead.
An invoice on a node that cannot be read is never assumed expired: a minute after its expiry it becomes `unknown`, stops being handed out, and is polled with backoff until its node answers.
If that invoice turns out paid after a replacement was paid, the player gets a free minute (a refund credit that does not expire) and an `incident: double_payment` error is logged.
When the developer node is offline or has no ready channel from the hub, the hub issues the invoice for the full charge and owes the developer share through the payouts queue.
The price and rate lock at the first paid minute, and the last minute charges only what is left below the cap.
Budgets count minute charges, so the player pays a few shannons less than the budget shows because the hub fee rounds up.

## Credits

- There is no minutes bank: crash and report credits expire at the end of the UTC day they were granted.
- A credit covers the next minute that is due without a live invoice, so a minute already invoiced ahead is paid and the credit covers the one after.
- Only the server decides crashes, from a session that went silent: its last heartbeat must be in the player's latest paid minute, with play time inside that minute and play active (nothing paused, or only `unresponsive`).
- A hidden or otherwise paused tab is idle, never a crash.
- One credit per crashed minute, at most 3 per player, game and UTC day, shown as `crashNotice` on the next session.
- A reload on the same device within the 45 s silence applies the same rule to the old session when its last heartbeat is more than 20 s old, so the notice shows on that very start.

## Jobs

- Session meter (5 s) closes sessions silent for 45 s as quit, idle or crash.
- Minute confirmer (1 s) polls invoices in flight and `unknown` ones (with backoff after failed reads), settles `Paid` once, records arrival and pushes `minute-arrived`, and cancels open invoices of ended sessions after the grace period, re-reading the invoice and its session under the minute lock first.
- Budget notices (5 s) back up the 50%, 90% and 100% notices raised at payment time, each once per day.
- Licence confirmer (10 s), sponsor confirmer (15 s), payout reconciliation (5 min), channel monitor (30 s) and housekeeping (10 min: expired nonces and tokens).
- The channel monitor also records the `channel_ready` funnel stage when the hub sees a ready channel from a player's node.
- A fallback keysend whose outcome is unknown is parked as `unknown` and never sent again automatically.
- A sponsor transfer's hash is stored before broadcast; a grant with a hash is never deleted or resent, and the sponsor confirmer settles it as confirmed or failed from the chain.

## Design decisions

- Players sign in with their in-page wallet's `CkbSecp256k1` key; developers sign in with `CkbSecp256k1` or JoyID.
- A JoyID main key's lock is derived from its passkey: args `0x0001` followed by the first 20 bytes of the CKB hash of the P-256 public key (checked against main-key spends on testnet). JoyID sub keys sign in from the account's original device.
- The SSE stream uses a session-scoped ticket rather than the bearer token in the URL, and request logs drop query strings.
- Evidence `game` is the game's slug, matching the invoice description `ownd:<slug>:<session>:<minute>:<sha256>`.
- Evidence `active_s` must lie between the start of the previous minute and the end of the requested one, with a second of slack.
- The licence's `n` is what the player actually paid, which is a few shannons under the price; the compact licence format and its size are documented in `packages/core/src/licence.ts`.
- A developer's own-node RPC token is stored in the database so the backend can call that node; it is never returned or logged.
- Per-minute locks, the device lease, per-account limits and SSE live in process memory, so run one API process; the database constraints still prevent a second live invoice for a minute.
- Unit tests run against fake Fiber nodes, a fake chain and PGlite; the live testnet journeys in `ops/src/harness` exercise the real Fiber and CCC gateways.
