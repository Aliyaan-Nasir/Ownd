# Testing

Ownd is tested at four layers: unit and integration tests in every package, browser tests of the web app, one-command verification, and live journeys on CKB testnet with real Fiber payments.

## One command

`pnpm verify` runs every check a change must pass: no secrets or private notes tracked, ignore rules, no em dash, banned terms, every bundled game file tracked, README commands and files exist, typecheck of every package, lint, and every unit and integration test.
`pnpm verify --live` adds the end-to-end journey on CKB testnet.

## Unit and integration tests

| Package | What it covers | Tests |
|---|---|---|
| `packages/core` | Pricing in bigint shannons, the minute engine (meter reducer), evidence, licence format, API contract and its OpenAPI description, design viewports, play token contract, network profiles, the display rate and each network's price range, play origin lists | 109 |
| `packages/fiber` | The typed fnn JSON-RPC client: retries, concurrency, typed calls | 8 |
| `packages/shim` | The in-game pause shim and SDK: message protocol, allowed play origins and the lock to the parent's, input, pause and resume, play tokens | 109 |
| `packages/builds` | Zip processing: limits, traversal, symlinks, zip bombs, decoding, builds | 41 |
| `packages/wallet` | The in-browser Fiber wallet: keys, passkey wrapping, link loop, stall watchdog, identity, networks, deposits, withdraw, the watchtower URL and its reconnect | 34 |
| `packages/chain` | On-chain licence verification against recorded testnet data; the issuer and explorer per network | 11 |
| `packages/play-token` | The play token verifier (node:crypto and WebCrypto): expiry, wrong game, tampering, wrong key, rotation, malformed input | 30 |
| `apps/api` | Every API route and job (and every OpenAPI path against the route table): sign-in, sessions, minutes, licences, payouts, dashboards, device checks, play tokens, mainnet rules, the admission gate, the watchtower relay and its link guard, settlement forwarding (including the watchtower key's second spender and the closing fee), lost-channel recovery, channel acceptance and mainnet invoices | 209 |
| `apps/gamehost` | Serving games on their own origins: headers (one or several play origins), pinning, traversal, TLS ask hook (and another host's) | 37 |
| `apps/web` | The play controller (including the watchtower reconnect), play token delivery, the mainnet deposit flow, fit-to-screen math, the developer portal (prices, bounds and revenue at the mainnet rate), the read-only pilot dashboards, CSP, the event stream reopening after an API restart, and what the site publishes for agents (llms.txt, OpenAPI, the MCP description, robots, sitemap and JSON-LD) | 142 |
| `apps/mcp` | The MCP server's tools and resources over in-memory, stdio and HTTP transports, on testnet and mainnet | 44 |
| `examples/multiplayer` | Dot Board's server: valid tokens connect, expired, forged and wrong-game tokens are refused, players are cut off when tokens stop | 10 |
| **Total** | | **784** |

Plus **83 Playwright browser tests** (`apps/web/e2e`: 75 on the testnet build, 8 on the mainnet build): **867 automated tests** in all, every one passing.

Highlights:
- **The minute engine** (`packages/core`): property tests drive 120,000 random events (ticks, input, tab switches, network drops, wallet state, payments) and check that play never passes the paid boundary, that at most one payment is ever outstanding, and that only the next minute is paid.
- **Payments** (`apps/api`): exactly-once minutes, pay-one-ahead, unknown outcomes resolved on the node before any retry, the cap at the price, fallback invoices when a developer node is offline, and the payout reconciler, against fake Fiber nodes and a real PGlite database.
- **Sign-in**: secp256k1 signatures and real JoyID passkey signatures (P-256 WebAuthn assertions), including a JoyID lock checked against a real account on testnet.
- **The game host** (`apps/gamehost`): path traversal over a real socket, header limits, pinned builds, the on-demand TLS ask hook, cookies never set.
- **Uploads** (`packages/builds`): zip bombs, symlinks, absolute paths, entry limits and decoding.
- **The pause shim** (`packages/shim`): the message protocol between the play page and every game.
- **The wallet** (`packages/wallet`): the link loop, the stall watchdog, passkey wrapping and unlocking, and restores.
- **Lost channels** (`apps/api`): a cleared browser's channel is closed only on the wallet's own signature over the exact channel ids, never for a channel the node still knows, one the watchtower does not watch, one with a payment in flight, or while a session is live elsewhere; a replayed nonce or another wallet's key is refused; the status follows the close, the claim and the forward to the shannon. A watched wallet is given no new minute while its watchtower link is down.
- **Forwarding** (`apps/api`): the watchtower key's client never spends a cell from memory (the watchtower spends from the same key), and a share closed for recovery is made whole when the player's side pays the closing fee.
- **The MCP server** (`apps/mcp`): every tool and resource over the in-memory and Streamable HTTP transports.
- **Play tokens** (`packages/play-token`, `apps/api`, `examples/multiplayer`): a page that under-reports play runs out of free minutes on the server clock, a pause forfeits at most one token lifetime, and a game server drops a player whose tokens stop.

## Browser tests

Playwright drives the web app in Chromium against the mock backend (`apps/web/e2e`): the landing page, the player journey from the library to ownership, the library and licences, the developer portal from sign-in to a live dashboard, the content security policy on every page, fit-to-screen play on desktop and phones in both orientations, and full-page screenshots of every screen.
A second config (`playwright.mainnet.config.ts`) builds the same app for mainnet and checks the network switch, market-rate dollars, the deposit flow behind a passkey, the admission gate, withdraw, a lost channel brought back, developer prices and revenue at the market rate within mainnet's price range, and the wallet-only developer sign-in.

## Live on CKB testnet and mainnet

Every number is recorded in [evidence.md](evidence.md).
- **Mainnet, real CKB:** the same `e2e-deposit.ts` journey on the hosted mainnet site with 60-second minutes: a 1,500 CKB deposit, 35 real paid minutes through the hub to the developer node, ownership at exactly 800 CKB, a licence verified on mainnet (11 of 11 checks), then the channel cashed out and the rest returned. Its recovery path also returned the full deposit of two runs that stopped early.
- **Mainnet rules on testnet:** `ops/src/harness/e2e-deposit.ts` drives the real web app, wallet and nodes under mainnet rules: no sponsor, the passkey and backup before the deposit address, a 1,000 CKB channel, paid minutes to ownership, a licence checked on chain, and withdraw (see [mainnet.md](mainnet.md)).
- **Journeys:** `ops/src/harness/e2e-journey.ts` (API journey to ownership and a minted licence), `e2e-ui.ts` (the real web app with a virtual passkey), `e2e-fallback.ts` (a developer node offline and the payout reconciler), `e2e-hosted.ts` (the hosted site, real 60-second minutes).
- **A cleared browser:** `e2e-restore.ts` (hosted testnet, real Chromium and a virtual passkey) pays minutes, optionally restarts the API, clears the site's data, restores with the passkey and has the lost channel closed; `wait-return.ts` checks the forward to the shannon. Four channels came back at 491.43 CKB each, about four hours after the tap.
  On mainnet (`E2E_DEPOSIT=treasury-main:1500 E2E_HUB_PORT=43016 E2E_RETURN_TO=treasury-main`: the hub's RPC port for the SSH read, and the address every CKB goes home to) the lost channel's 954.29 CKB came back to the shannon 3 h 59 min after the tap.
- **Soaks:** two hours of per-minute payments from a native node and from the in-browser node, through a chaos proxy that cuts the network between payments and while a payment is in flight.
- **Spikes:** routing fees and hop hints, licence size on chain, spendable channel balance, passkey wrapping, and one key with two spenders (the watchtower's).
- **On chain:** `pnpm ops src/verify-chain.ts <txHash>` proves a minted licence from public testnet data.
- **Devices:** `/play/diagnostics` checks a browser's wallet capabilities and reports them to the server; recorded for Safari 17.6 and Chrome on Android (Pixel 7 profile). `?hold=<seconds>` also keeps the node linked with the tab in the background (Safari 17.6: linked at 58 of 58 checks over 2 minutes hidden).
