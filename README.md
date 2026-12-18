<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="assets/readme/hero-light.png">
  <img src="assets/readme/hero-dark.png" alt="Ownd: play first, own it as you play, never more than the price" width="960">
</picture>

<p align="center">
  <a href="https://tryownd.site"><img alt="Testnet: live" src="https://img.shields.io/badge/testnet-live-F2B544?style=flat-square&labelColor=0D0C0A"></a>
  <a href="https://mainnet.tryownd.site"><img alt="Mainnet: live pilot" src="https://img.shields.io/badge/mainnet-live%20pilot-F2B544?style=flat-square&labelColor=0D0C0A"></a>
  <a href="https://github.com/nervosnetwork/fiber"><img alt="Fiber v0.10.1" src="https://img.shields.io/badge/Fiber-v0.10.1-9D9486?style=flat-square&labelColor=0D0C0A"></a>
  <a href="#ownership-on-chain"><img alt="Licences: Spore on CKB" src="https://img.shields.io/badge/licences-Spore%20on%20CKB-9D9486?style=flat-square&labelColor=0D0C0A"></a>
  <a href="docs/testing.md"><img alt="Tests: 867 passing" src="https://img.shields.io/badge/tests-867%20passing-9D9486?style=flat-square&labelColor=0D0C0A"></a>
  <a href="#for-ai-agents"><img alt="MCP: read-only" src="https://img.shields.io/badge/MCP-read--only-9D9486?style=flat-square&labelColor=0D0C0A"></a>
  <a href="LICENSE"><img alt="Licence: Ownd Community License" src="https://img.shields.io/badge/licence-Ownd_Community-9D9486?style=flat-square&labelColor=0D0C0A"></a>
</p>

<p align="center">
  <a href="https://youtu.be/VG-hu4xF3U0"><b>Watch the demo</b></a> ·
  <a href="docs/review.md"><b>Review in 10 minutes</b></a> ·
  <a href="#try-it">Try it</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#your-money-stays-yours">Your money</a> ·
  <a href="#testnet-and-mainnet">Testnet and mainnet</a> ·
  <a href="#run-it-locally">Run it</a> ·
  <a href="#quality">Quality</a> ·
  <a href="#for-ai-agents">Agents</a> ·
  <a href="#repository">Repository</a> ·
  <a href="https://x.com/TryOwnd">X</a>
</p>

---

> **Reviewing Ownd, or an AI agent?** Start with [Review in 10 minutes](docs/review.md): what to try, the tests, the on-chain checks with exact commands, and where each claim's evidence lives.
> Agents reading the repository: [llms.txt](llms.txt).

## Play first. Own it as you play.

Ownd is a play page and small store for short indie web games on the [Fiber Network](https://www.fiber.world/).
The first 10 minutes are free.
After that the page pays a few cents for each minute of real play, over Fiber, from a wallet that lives inside the page.
Progress shows as "% owned", never as a ticking cents counter.
When the payments reach the game's price, billing stops and the player's own wallet mints an ownership licence on CKB (a Spore).
Developers upload an HTML5 zip, set a price and a typical playthrough length, share a link, and receive every minute on their own Fiber node within a second, minus Ownd's 10%.

| | Site | Money |
|---|---|---|
| **Testnet** | **https://tryownd.site** | Test CKB from Ownd's sponsor; nothing to buy |
| **Mainnet** | **https://mainnet.tryownd.site** | Real CKB, as a capped pilot |

Open either in a modern browser on a computer or a phone; there is nothing to install.
The earlier addresses, https://ownd-rose.vercel.app and https://ownd-mainnet.vercel.app, keep working: a wallet and its passkey belong to the address they were made on, so a wallet made there opens only there.
The web app runs on Vercel; the API, the game host, the MCP server and the Fiber hub, developer and watchtower nodes run on one Google Cloud VM behind Caddy.

## Try it

Every game fits the screen it is played on: a game declares the smallest screen it was designed for, and on smaller screens Ownd scales the whole game down so nothing is cut off.
To see whether a device is ready, open [/play/diagnostics](https://tryownd.site/play/diagnostics): it checks everything the in-page wallet uses in about 20 seconds.

1. Open the library and pick **Elevator Saga**: the price ($3.00), "own it after about 2 hours", the author credit and the MIT licence.
2. Press **Play** and confirm you are an adult: the game starts at once while a Fiber node starts in the page, the testnet sponsor funds it and it opens a channel to Ownd's hub (about 90 seconds).
3. Play for 10 minutes: the ring fills as an outlined arc (free minutes).
4. At minute 10 the game pauses and asks "Keep playing - pay as you go?" with the rate, the cap ("Never more than $3") and today's budget; **Approve with passkey** once.
5. Keep playing: the ring fills solid only when a payment succeeds; **Receipts** shows each minute's payment hash, the amount, Ownd's fee, and "Arrived at developer node".
6. Switch tabs or leave the keyboard for a minute: the game pauses ("Paused - you're not paying") and resumes when you return.
7. Quit: the receipt shows minutes played and paid, the amount and "% owned".
8. Come back later: progress carries over (one passkey tap unlocks the wallet); at the price, **Mint my licence** mints a Spore with your own key, and the status reads "Owned - no meter".
9. Play **Cube Composer** (a second developer) from the same wallet and channel: nothing to set up again.
10. Open **/dev**, sign in with a CKB wallet, and read a game's dashboard: minutes, paying players, drop-off, revenue against an ads baseline, Ownd's fee and payments arriving.

## How it works

<img src="assets/readme/pipeline.png" alt="How playing becomes owning: in the player's browser a Fiber node plays ten free minutes then pays one minute ahead; each paid minute is an invoice on the developer's node paid through Ownd's hub, which keeps 10%; at the price the player's own key mints a Spore licence. If a channel is lost, the watchtower holds its latest balances and returns the player's share." width="960">

- **Each paid minute is an invoice** the API creates on the developer's node for 90% of the minute's price.
  The page pays it with `send_payment` through the hub, with a hop hint for the private last hop; the hub keeps a forwarding fee of 111,111 parts per million, exactly 10% of what the player pays, to the shannon.
- **One minute ahead.** At second 45 of each paid minute the page pays for the next one; if it is not paid by the boundary, play pauses exactly there, so nobody plays an unpaid second and nobody prepays more than one minute.
- **Exactly once.** One invoice per (player, game, minute); a payment in flight is never re-paid; the payment hash is saved before sending and checked after a reload or a dropped connection.
- **Signed play evidence** (session, minute, active seconds, last input, level, previous payment hash) is signed by the player's CKB key, hashed into the invoice and carried inside the payment as a custom record.
- **The backend holds no player balance**: no stored balance, no minutes bank, no prepaid credit.

```
Player's browser (desktop or phone), cross-origin isolated
  Ownd UI (Next.js) + wallet: fiber-js 0.10.1 node in Web Workers, keys in IndexedDB behind a passkey
  game: sandboxed iframe on its own origin <slug>.GAMES_DOMAIN, with a pause shim
      |  WSS (P2P)                         |  HTTPS /api, SSE    |  WSS watchtower relay
      v                                    v                     v
  Hub fnn  <-- JSON-RPC (localhost) --  Ownd API (Fastify, PGlite)  -->  Watchtower fnn
      |  one-way private channel per player
      |  private channel to each developer node, forwarding fee 10%
      v
  Developer fnn (managed by Ownd, or the developer's own node)
```

Every node, in the page and on the server, runs Fiber v0.10.1.
There is no hosted liquidity provider (LSP): Fiber's LSP support is in the v0.11 release candidates, so each in-page wallet opens its own channel to Ownd's hub.

### Ownership on chain

The licence is a compact Spore (268 bytes for the live games, so a 434 CKB deposit held by the player) signed by Ownd's licence key.
The deposit stays locked in the licence's own cell, so every licence holds that much CKB; melting the Spore ends the licence and returns the deposit to its owner.
Anyone can check one from public chain data alone:

```bash
pnpm ops src/verify-chain.ts --mainnet 0xa652ea7a82ec5548c4be17df9b795e2b172b1fb936d7aa9067f7929b18e96724
```

It confirms the official Spore script and code, the player's ownership and the signature (11 checks); drop `--mainnet` for a testnet licence.
Licence issuers: testnet `0x021942b4c745af91ced0d8f5ba84cfdbea595424e228036585c4526c68140719e7`, mainnet `0x03649788af4178bd525873e8496c16902f6b694a095c42788aada687e02a099407`.

## Your money stays yours

The wallet lives in the player's browser, and Ownd never holds its keys.
What happens in each case:

| If | What happens |
|---|---|
| You close the tab or the browser | Nothing moves. Keys and channel stay in this browser; one passkey tap unlocks the same wallet next time. |
| You clear the browser's data | **Restore with passkey** (on the wallet page, and offered before Play) brings back the same wallet: keys, address, on-chain CKB, progress and licences. |
| ...with money still in the open channel | The channel's live state was in the cleared storage, so the wallet page shows it as "Your earlier channel" with the amount. One tap, signed by the wallet's own key, has the hub close it; Ownd's watchtower claims the player's share after the channel's safety delay (about 4 to 5 hours) and the API sends all of it to the wallet's address, including the 100 CKB reserve set aside when the channel opened. [Proven on hosted testnet](docs/evidence.md#a-cleared-browser-the-wallet-comes-back-and-so-does-the-money-in-its-channel-2026-12-15-hosted-testnet) with four channels, one through a server restart: 491.43 CKB each, about four hours after the tap. [Proven on mainnet](docs/evidence.md#a-cleared-browser-on-mainnet-with-real-ckb-2026-12-16) with real CKB: 954.29 CKB back to the shannon, 3 h 59 min after the tap. The drills found three faults on the way back, all fixed. On for testnet and mainnet. |
| A channel is force-closed while the page is shut | The watchtower claims the share after the delay and the API forwards all of it to the player ([proven on testnet](docs/evidence.md)). |
| Ownd's server restarts mid-game | The page's watchtower link drops with it, so the next minute waits until the page has reconnected it: the watchtower always holds the latest balance. |
| You want your money out | Cash out the channel and withdraw to your own address, any time. |

Two things to know:
- After a force close, the claimed share sits on Ownd's watchtower key for a moment before it is forwarded: Fiber's watchtower pays claims to itself.
- Restoring on a different device needs the passkey to be synced there (iCloud Keychain, Google Password Manager); the restore itself was tested on the same device after clearing its data.

See [SECURITY.md](SECURITY.md) for every protection and how it is tested.

## Who receives each payment

- **The player's own node pays**, from its own channel; Ownd never holds a player's keys or balance.
  It pays at most one minute ahead, and a minute either settles at the receiving node or fails and stays in the player's channel.
- **The developer's node receives** each minute's invoice: Ownd's managed node for the pilot's two bundled games (on testnet and mainnet), or a node the developer registers.
  While a developer uses Ownd's managed node, Ownd controls those funds, and the developer form says so.
- **Who knows the secret (preimage).** Ownd's API makes a fresh secret for each minute, creates the invoice with it on the receiving node, and stores only its hash.
  The hub, also run by Ownd, only forwards the payment and keeps its 10% fee.
  So during the pilot a developer trusts Ownd's code not to settle a minute at the hub; the developer's dashboard lists recent minutes with their payment hash and whether each arrived.
- **No hold invoices.** A paid minute settles as soon as it arrives, so it cannot be cancelled afterwards.
- **If the developer's node is offline**, the minute is invoiced on the hub instead, recorded as owed, and paid out to the developer's node when it is back ([drill](docs/evidence.md)).

## Testnet and mainnet

One codebase, two deployments, with a **Testnet | Mainnet** switch between the sites ([docs/mainnet.md](docs/mainnet.md)).
Mainnet applies stricter rules, set in one place (`packages/core/src/network.ts`):
- **No free CKB.** The player adds their own CKB, and only after the wallet is protected with a passkey and its encrypted backup is stored.
- **Small, capped amounts.** A 1,000 CKB channel, prices up to 880 CKB, dollar amounts at the deployment's CKB price.
- **The hub accepts only registered wallets' channels**, of the pilot's size, and only while it can serve them.
- **The API refuses to start on mainnet with any test setting**, or with a treasury key on the host.

**First real purchase, end to end on mainnet:** a 1,500 CKB deposit, 35 paid minutes of real CKB through the hub to the developer node, ownership at exactly $1.00 (800 CKB), a licence that verifies on chain, then cash out and withdraw ([docs/evidence.md](docs/evidence.md)).
On mainnet the two bundled games pay Ownd's own developer node; a developer who lists a game is paid on their own Fiber node, or in a pilot account Ownd holds for them (custodial) until they connect one.
On testnet, prices show in dollars at a fixed 1 CKB = 1 cent, and Ownd's testnet treasury funds each new wallet (1,100 CKB).

## What is real and what is simulated

- **Real on both networks:** the in-page Fiber node, its channel and every per-minute payment, the hub's fee, the passkey, the watchtower and its forwards, and the Spore licences on chain.
- **Testnet only:** the sponsor that funds each new wallet with test CKB, and the fixed rate of 1 CKB = 1 cent.
- **Run by Ownd for the pilot:** the hub, the watchtower, and the developer nodes of the two bundled games, which are MIT-licensed games used with credit to their authors.
- **Measured in the browser:** what counts as an active minute (input, a visible tab, the game running) is decided by the page and the game's pause shim, then signed by the player's key and carried inside each payment.
- **Mocked:** nothing on the hosted sites; a mock mode exists only for local UI tests and cannot be built for production.
- **Not yet tested:** restoring a wallet on a second device.

## Multiplayer and streamed games

Ownd is ready for games with their own servers, though none is listed yet.
The play page hands the game short-lived **play tokens** signed by Ownd; the game's server verifies them offline and can refuse anyone who is not in their free minutes, paying, or an owner.
See [docs/multiplayer.md](docs/multiplayer.md), the verifier in `packages/play-token`, and **Dot Board** in `examples/multiplayer`.

## Run it locally

Requirements: macOS or Linux, Node.js 22.12 or newer, pnpm 10.

```bash
pnpm install
```

```bash
pnpm dev
```

`pnpm dev` downloads fnn v0.10.1, creates testnet keys in `keys/`, claims testnet CKB from the public faucet, funds a hub and two developer nodes, opens their channels, imports both games, seeds the database, and starts the API (43001), the game host (43002) and the web app (43000).
Then open http://localhost:43000.
`pnpm dev stop` stops the app services; the Fiber nodes keep running, because a node must never be restarted with payments in flight.

```bash
pnpm verify
```

`pnpm verify` typechecks every package, lints, runs every unit and integration test, and checks this README's commands and links; `pnpm verify --live` adds the full journey on testnet.

## Quality

867 automated tests (784 unit and integration across twelve packages, 83 Playwright browser tests), `pnpm verify` as the single gate, and live drills on both networks with real Fiber payments: the testnet journey to ownership, a 2-hour soak with network cuts, a watchtower claim after a force close, a cleared-browser restore on both networks, and the first real purchase on mainnet.
See [docs/testing.md](docs/testing.md) and [docs/evidence.md](docs/evidence.md).

| Criterion | Where to look |
|---|---|
| Functional completeness | The walkthrough on the hosted sites; [docs/evidence.md](docs/evidence.md) (35 paid minutes to ownership on testnet and on mainnet, licences verified on chain) |
| User flow and experience | Play starts before the wallet exists; one passkey approval at minute 10; pauses that explain themselves; receipts |
| Relevance to Fiber and CKB | One-way private channels from an in-browser fiber-js node; hop hints to private developer channels; the hub's forwarding fee as the business model; custom records carrying signed play evidence; a watchtower for in-page wallets; Spore licences |
| Technical soundness | Exactly-once minutes, pay-one-ahead, the stall watchdog that keeps browser channels alive through network cuts, the watchtower link guard, and the findings in [docs/evidence.md](docs/evidence.md) |
| User friendliness | "% owned" instead of a meter, a hard cap at the price, 10 free minutes, a daily budget, a free minute after a crash, money that comes back after a cleared browser |
| Market viability | Developers keep 90% of every engaged minute instead of fractions of a cent from ads |
| Documentation quality | This README, [the review guide](docs/review.md), [docs/](docs), [SECURITY.md](SECURITY.md), the READMEs of [apps/api](apps/api/README.md), [apps/gamehost](apps/gamehost/README.md), [apps/mcp](apps/mcp/README.md) and [infra/deploy](infra/deploy/README.md), [llms.txt](https://tryownd.site/llms.txt) |
| Practical usefulness | Any HTML5 game uploads as a zip, priced in minutes; the licence is a CKB cell other stores can check |
| Potential for further development | Live on mainnet with guardrails, play tokens for multiplayer games, and the roadmap below |

## For AI agents

- **MCP server:** `https://mcp.tryownd.site/mcp` (mainnet: `https://mcp.mainnet.tryownd.site/mcp`), Streamable HTTP, read-only: games, prices and ownership cost, public dashboards, network status, and on-chain licence verification. Setup for Claude Code, Claude Desktop and Cursor: [apps/mcp/README.md](apps/mcp/README.md).
- **llms.txt:** [/llms.txt](https://tryownd.site/llms.txt) and [/llms-full.txt](https://tryownd.site/llms-full.txt) on each site, and [llms.txt](llms.txt) for the repository.
- **OpenAPI 3.1** of the public read-only API: [/openapi.json](https://tryownd.site/openapi.json), generated from the API contract and checked against the API's routes.
- **MCP server description:** [/.well-known/mcp.json](https://tryownd.site/.well-known/mcp.json) (endpoint, transport, tools, network).
- **Structured data:** schema.org JSON-LD on the landing (WebApplication) and on each game page (VideoGame with its author, code licence and price).
- **Review guide:** [docs/review.md](docs/review.md).

## Roadmap

- **Mainnet beyond the pilot caps.**
- **Prices in a dollar stablecoin with regional rates.** Fiber's mainnet configuration already lists the USDI stablecoin.
- **Receiving for developers without a node**, through a hosted liquidity provider (LSP) that holds channels and receives on their behalf.
- **Lightning deposits** through Fiber's cross-chain hub, so a player could fund the wallet from any Lightning wallet.
- Redundant hub and developer nodes across regions.
- An itch.io embed mode, parental controls and a one-tap "Not for me" refund.
- Licences checked by other stores, and one "library" Spore per player.

## Repository

<img src="assets/readme/repository.png" alt="What lives in the repository: apps/web (play controller, wallet page, diagnostics), apps/api (minutes, channel acceptance, lost-channel recovery, settlement forwarding), packages (in-page wallet, pricing, network rules, chain checks, play tokens), plus the game host and the MCP server" width="960">

<img src="assets/readme/tree.png" alt="Annotated file tree; the money path is highlighted: minutes, recovery, settlements and the watchtower relay in the API, the in-page wallet and pricing in packages" width="960">

Also: `packages/fiber` (typed fnn JSON-RPC client), `packages/shim` and `packages/builds` (the in-game pause shim and zip processing), `games/` (the two bundled MIT games with provenance), `examples/multiplayer`, `infra/deploy` (templates for another single host), and `tools/` (the logo and these figures, drawn from the site's own tokens: `var/venv/bin/python -m tools.make_readme_art`).

## Licence

Ownd's own code is source-available under the [Ownd Community License 1.0](LICENSE).
Anyone may run, study, change and share Ownd itself, and contribute back to it.
Building any part of it into a different product or project needs written permission first: open an issue to ask.
Bundled games and libraries in `games/` are not covered by it: they keep their own licences, listed in each folder.
