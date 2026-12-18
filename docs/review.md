# Review Ownd in 10 minutes

A guide for reviewers and AI agents: what to try, what to read, how to run the tests and how to check the on-chain claims yourself.
Commands run from the repository root unless they change directory, and every transaction hash below is a full hash from [evidence.md](evidence.md) or the [README](../README.md#ownership-on-chain).

Watch the 6-minute demo first if you like: https://youtu.be/VG-hu4xF3U0 (testnet and a live mainnet run with real CKB).
Updates: https://x.com/TryOwnd

## 1. Try it (no setup)

| | Site | Money |
|---|---|---|
| Testnet | https://tryownd.site | Test CKB from Ownd's sponsor; nothing to buy |
| Mainnet | https://mainnet.tryownd.site | Real CKB, as a capped pilot |

1. Open https://tryownd.site/library and pick a game: the price, the minutes to own it, the author credit and the code licence.
2. Press **Play**: the game starts at once while a Fiber node starts inside the page and opens a channel to Ownd's hub (about 90 seconds, during the 10 free minutes).
3. Paid minutes begin at minute 10, after one passkey approval, so a full purchase takes longer than this review.
   To see real payments without waiting, open a game's public dashboard: https://tryownd.site/dev/pilot/elevator-saga lists recent minutes with their payment hashes and whether each arrived at the developer's node.
4. https://tryownd.site/play/diagnostics checks in about 20 seconds whether this browser can run the in-page wallet.
5. https://tryownd.site/about explains where the money goes and who controls it.

The earlier addresses https://ownd-rose.vercel.app and https://ownd-mainnet.vercel.app still serve; a wallet made there opens only there, because a wallet and its passkey belong to the address they were made on.

## 2. Ask the MCP server

The read-only MCP server answers from the live API and the chain; nothing to log in to, and no tool moves money.

```bash
claude mcp add --transport http ownd https://mcp.tryownd.site/mcp
```

| Tool | Input | What it answers |
|---|---|---|
| `list_games` | none | Every live game: price in dollars, CKB and shannons, rate, free minutes, minutes to own, credits, URLs |
| `get_game` | `slug` | One game, with what owning it costs from zero minutes |
| `ownership_cost` | `slug`, `minutesAlreadyPlayed` | Percent owned, what is paid and what is left, split into the developer's share and Ownd's fee, exact to the shannon |
| `game_dashboard` | `slug` | A pilot game's public dashboard: minutes, players, revenue, Ownd's fee, recent payment hashes |
| `verify_licence` | `txHash` | The on-chain licence checks of `packages/chain`, with the evidence for each |
| `network_status` | none | API health, the hub's public key and dial address, Ownd's licence issuer key |

Mainnet has its own server at `https://mcp.mainnet.tryownd.site/mcp`.
Each site describes its server at `/.well-known/mcp.json`; setup for other clients is in [apps/mcp/README.md](../apps/mcp/README.md).
Try: "List Ownd's games and verify the licence 0xa652ea7a82ec5548c4be17df9b795e2b172b1fb936d7aa9067f7929b18e96724 on mainnet" (ask the mainnet server).

## 3. Read the public API

The public read-only routes are described in OpenAPI 3.1 at https://tryownd.site/openapi.json (mainnet: https://mainnet.tryownd.site/openapi.json).
The document is generated from the same zod schemas the web app parses responses with (`packages/core/src/openapi.ts`), and `apps/api/test/openapi.test.ts` checks every path against the API's route table and every response against its schema.

```bash
curl -s https://api.tryownd.site/api/games
curl -s https://api.tryownd.site/api/network
curl -s https://api.tryownd.site/api/games/elevator-saga/dashboard
```

## 4. Check the licences on chain

A licence is a Spore cell held by the player's own key, whose content Ownd's licence key signed.
`ops/src/verify-chain.ts` checks one from public chain data alone, with the same code as the MCP tool (`packages/chain/src/verify-licence.ts`):

```bash
pnpm install --frozen-lockfile
pnpm ops src/verify-chain.ts 0xb6d8b2c580d6f30c266f1f8bdc35c48f5bf608295b674effd663cd98547e885d
pnpm ops src/verify-chain.ts --mainnet 0xa652ea7a82ec5548c4be17df9b795e2b172b1fb936d7aa9067f7929b18e96724
```

Each prints 11 checks and ends with "All checks passed": a committed transaction, the official Spore V2 script whose deployed code really hashes to its code hash, Ownd licence content naming the cell's owner, the player's own lock, a signature that recovers to Ownd's published licence key, and a deposit that covers the cell.

| | Testnet | Mainnet |
|---|---|---|
| Licence transaction | [0xb6d8b2c5...e885d](https://testnet.explorer.nervos.org/transaction/0xb6d8b2c580d6f30c266f1f8bdc35c48f5bf608295b674effd663cd98547e885d) (Cube Composer, 100 CKB paid) | [0xa652ea7a...6724](https://explorer.nervos.org/transaction/0xa652ea7a82ec5548c4be17df9b795e2b172b1fb936d7aa9067f7929b18e96724) (Cube Composer, 800 CKB paid with real CKB) |
| Licence issuer key | `0x021942b4c745af91ced0d8f5ba84cfdbea595424e228036585c4526c68140719e7` | `0x03649788af4178bd525873e8496c16902f6b694a095c42788aada687e02a099407` |

The testnet licence's Spore id is `0x32c691402c7c80c5456cf33d30e3d8593e6a235df940b29f8363c8827f5c5cc2`.
Ownd deploys no contracts of its own: it uses the standard secp256k1 lock, the Spore protocol and Fiber's channel scripts ([evidence](evidence.md#on-chain-scripts-2026-12-14)).

## 5. Run the tests

Requirements: Node.js 22.12 or newer and pnpm 10.

```bash
pnpm install --frozen-lockfile
pnpm verify
```

`pnpm verify` typechecks every package, lints, runs every unit and integration test, and checks repo hygiene and the README's commands and links; it needs no Fiber node and no keys.
Browser tests run the web app against its in-memory mock backend (ports 43080 to 43084):

```bash
cd apps/web
E2E_PORT=43081 pnpm exec playwright test
E2E_MAINNET_PORT=43082 pnpm exec playwright test -c playwright.mainnet.config.ts
```

What each suite covers, with counts: [testing.md](testing.md).
The live drills (real Fiber payments on testnet or mainnet) need funded nodes, so they are recorded in [evidence.md](evidence.md) with the command that ran each one.

## 6. What to read in the code

| Where | What |
|---|---|
| `packages/core/src/meter.ts` | The minute engine: free minutes, pay one minute ahead, pause at the paid boundary (property tests in `packages/core/test/meter.test.ts`) |
| `packages/core/src/pricing.ts` | Prices, per-minute charges and the 10% fee in bigint shannons |
| `apps/web/lib/play/controller.ts` | The page's half of the minute engine: pays each minute and never re-pays one in flight |
| `packages/wallet/src/fiber-wallet.ts` | The in-page Fiber node, its channel, the passkey and the stall watchdog |
| `apps/api/src/services/minutes.ts` | One invoice per (player, game, minute) on the developer's node, never above the price |
| `apps/api/src/services/recovery.ts`, `settlements.ts` | A cleared browser's channel closed on the wallet's signature; the watchtower's claim forwarded to the player |
| `packages/chain/src/verify-licence.ts` | The on-chain licence checks |
| `packages/core/src/network.ts` | Testnet and mainnet rules in one place |

## 7. Architecture in brief

- **In the player's browser:** the Next.js app (`apps/web`) and a fiber-js node in Web Workers (`packages/wallet`), keys in IndexedDB behind a passkey; the game runs in a sandboxed iframe on its own origin (`apps/gamehost`) with a pause shim.
- **Money path:** each paid minute is an invoice on the developer's Fiber node for 90% of the minute, paid by the browser's node over its one-way channel through Ownd's hub, which keeps a forwarding fee of 111,111 parts per million (10% of what the player pays).
- **Server:** a Fastify API (`apps/api`) keeps business state only, never a wallet's keys or a player balance; it talks to the hub, developer and watchtower nodes over JSON-RPC.
- **Ownership:** at the price, the player's own key mints a Spore licence on CKB, signed by Ownd's licence key.
- **Hosting:** the web app on Vercel; the API, game host, MCP server and the Fiber nodes on one VM behind Caddy (`infra/gcp`).

## 8. Where each claim's evidence lives

| Claim | Evidence | Tests |
|---|---|---|
| A player pays exactly the minute's price and the developer receives 90% | [Money path](evidence.md#money-path-spike-1-native-and-browser-payer) | `packages/core/test/pricing.test.ts` |
| 35 paid minutes to ownership and a licence, on testnet | [End-to-end journey](evidence.md#end-to-end-journey-live) | `apps/api/test/minutes.test.ts` ("stops billing at the price and grants ownership") |
| The first purchase with real CKB on mainnet | [Live on CKB mainnet](evidence.md#live-on-ckb-mainnet-2026-12-15) | The mainnet build's deposit and passkey flow: `apps/web/e2e/mainnet.spec.ts` |
| Nobody plays an unpaid second and nothing is paid twice | [Network cuts](evidence.md#network-cuts-and-the-browser-node-spike-5) | `packages/core/test/meter.test.ts`, `apps/web/test/controller.test.ts` |
| Browser channels survive network cuts | [Network cuts](evidence.md#network-cuts-and-the-browser-node-spike-5) | `packages/wallet/test/fiber-wallet.test.ts` |
| Money in a cleared browser's channel comes back | [Hosted testnet](evidence.md#a-cleared-browser-the-wallet-comes-back-and-so-does-the-money-in-its-channel-2026-12-15-hosted-testnet), [mainnet](evidence.md#a-cleared-browser-on-mainnet-with-real-ckb-2026-12-16) | `apps/api/test/recovery.test.ts`, `apps/api/test/settlements.test.ts` |
| The watchtower claims after a force close and the player is paid | [Force close](evidence.md#force-close-the-watchtower-claims-the-api-forwards-2026-12-15-testnet) | `apps/api/test/settlements.test.ts` |
| A developer whose node is offline is paid later | [Developer node offline](evidence.md#developer-node-offline-live-drill) | `apps/api/test/minutes.test.ts` |
| Licences are Spores held by the player and signed by Ownd | Section 4 above; [licence size](evidence.md#licence-size-spike-2) | `packages/chain/test/verify-licence.test.ts`, `packages/core/test/licence.test.ts` |

What is real and what is simulated on each network is listed in the [README](../README.md#what-is-real-and-what-is-simulated).
