# Ownd on mainnet

Ownd runs the same code on CKB testnet and CKB mainnet.
Each network is its own deployment: its own web build, API, database, Fiber nodes, watchtower, licence key and game host.
The site's **Testnet | Mainnet** switch is a plain link between the two, so wallets, browser storage and passkeys never mix.

Testnet is the free demo with test CKB.
Mainnet is a contained pilot with real CKB, where every amount is small and capped; it is live at https://ownd-mainnet.vercel.app, and its first real purchase is recorded in [evidence.md](evidence.md).
On mainnet the two bundled games are paid to Ownd's own developer node; a developer who lists a game is paid on their own Fiber node, or in a pilot account Ownd holds for them (custodial) until they connect one.

## What changes on mainnet

| | Testnet | Mainnet |
|---|---|---|
| Who funds a new wallet | Ownd's testnet treasury (1,100 test CKB) | The player, from their own wallet |
| Before CKB can be added | Nothing | The wallet is protected with a passkey and its encrypted backup is stored |
| Payment channel | 500 CKB | 1,000 CKB (900 spendable) |
| Highest game price | No pilot cap | 880 CKB, so any game can be owned on one channel |
| Dollars shown | Fixed 1 CKB = 1 cent | The market CKB price set for the deployment, with its date |
| New wallets admitted | Always | Only while the hub has CKB to accept their channel, and up to 20 player channels |
| Developer sign-in | A wallet, or a key kept in the browser | A wallet only (JoyID or a CKB wallet) |
| Licence issuer key | Testnet key | A separate mainnet key |

The rules live in `packages/core/src/network.ts` (`RULES`), separate from the chain (`CHAINS`).
That lets the mainnet rules run end to end on testnet first.

## Guardrails

- **The API fails closed.**
  With `NETWORK=mainnet` it refuses to start if:
  - any test setting is present (other rules, short minutes, no market rate, an http play origin, rate limits off);
  - a treasury key file exists;
  - its CKB endpoint or its hub is on another chain.
- **No sponsor on mainnet.**
  The sponsor route refuses under mainnet rules, and the mainnet host has no treasury key at all.
- **Keys protected before money arrives.**
  The deposit address appears only after:
  - the passkey wraps the keys;
  - the server confirms it stored the encrypted backup, so a cleared browser can restore the wallet.

  A device without passkeys is told to use testnet.
- **The API decides whose channel the hub accepts.**
  The mainnet hub auto-accepts nothing.
  The API accepts only a registered wallet's channel of the pilot's exact size, while the deployment is admitting; any other request stays pending and costs the hub nothing.
  A mainnet API refuses to start if its hub still auto-accepts.
- **Admission gate.**
  Each player channel locks 100 CKB of the hub's own.
  `GET /api/network` reports `admitting: false` with a plain notice when the hub's free CKB is under its floor or the channel cap is reached.
  In that state the page shows no address, so nobody sends CKB the hub cannot serve.
- **Caps.**
  The channel holds 1,000 CKB.
  Prices are capped at 880 CKB.
  The daily budget still applies on top.
- **Watchtower.**
  The in-page node has no watchtower of its own, so it reports every channel update to Ownd's watchtower node through the API's relay (`/api/watchtower/<identity>/<signature>`, JSON-RPC over WebSocket).
  - **What it does:** if a channel is force-closed while the page is shut, the watchtower claims the player's share after the commitment delay.
  - **Where the money goes:** Fiber's watchtower pays what it claims to its own key (it was built to watch its operator's own node).
    The API's settlement forwarder finds each claim and sends the whole amount on to the player's registered address, with Ownd paying the fees; each forward is recorded before it is sent, so it is never sent twice.
    The API refuses to start on mainnet with a watchtower but without its key, so a claim can never be left unforwarded.
  - **Who may use it:** the relay accepts only registered wallets, by a signature from the wallet's own key, and binds each channel's watch to its owner.
  - **Always current:** the in-page node opens its watchtower link once and never redials it, so a watched wallet is given no new minute while its link is down (`watchtower_offline`); the page restarts its node, which reconnects it.
- **Lost channels.**
  A cleared browser restores the wallet with its passkey, but not the state of a channel that was open: the wallet page shows that channel, and on the wallet's own signature the hub force-closes it so the watchtower can return the player's share (see [SECURITY.md](../SECURITY.md)).
  It is on for both networks; `CHANNEL_RECOVERY=off` is an emergency switch that keeps a lost channel shown but refuses to close it.
  Rehearsed under mainnet rules before it was switched on (see the rehearsal results below).
  A restored mainnet wallet keeps the rest of its deposit on chain (about 500 CKB after a 1,000 CKB channel), which is not enough for a new channel until its share comes back or the player adds more.
- **Withdraw any time.**
  The wallet page sends the on-chain balance (never a licence) to an address the player owns on the same network, after a confirm step.
  Cash out closes the channel cooperatively.
- **Node safety.**
  - Mainnet nodes fsync every store write (`store_sync_writes`).
  - The mainnet hub auto-accepts no channels; the API accepts each player channel.
  - The watchtower node accepts no channels.

## Budget for the pilot

At 1 CKB = $0.00125 (15 Dec 2026), one full run (player channel, a $1 game to ownership, its licence) needs about 3,750 CKB, about $4.70:

| Key | CKB | For |
|---|---|---|
| `hub-main` | 1,800 | A 1,100 CKB channel to `dev-main`, plus 100 CKB per player channel above a 300 CKB floor |
| `dev-main` | 300 | Its 100 CKB channel reserve, cells and fees |
| `wt-main` | 150 | Fees for settlement transactions |
| A player wallet | 1,500 | The 1,000 CKB channel, the licence deposit (about 434 CKB, held in the licence cell the player's key controls) and fees |

Most of it comes back.
Closing a channel returns its balance.
The licence deposit stays in the player's licence cell.

## Runbook

1. Send CKB on mainnet to the treasury address printed by `pnpm ops src/keys.ts treasury-main`.
2. `pnpm ops src/mainnet-fund.ts` funds `hub-main`, `dev-main` and `wt-main` and splits the hub's balance into cells (`--dry-run` first).
3. On the host, open the hub's channel to the developer node: `pnpm ops src/open-dev-channel.ts hub-main dev-main 1100`.
4. Check `https://api.main.35-224-0-63.sslip.io/api/network` reports `admitting: true`.
5. Real-browser run: `E2E_MINUTE_MS=60000 pnpm ops src/harness/e2e-deposit.ts https://ownd-mainnet.vercel.app treasury-main 1500 <return address>` (about 50 minutes).
   The run plays to ownership, mints the licence, verifies it on chain, cashes out the channel and sends the wallet's remaining CKB to the return address; after any failure it does the same, and if that fails it keeps the browser open, the only way back into that wallet (a test passkey exported from Chrome's virtual authenticator loses its PRF secret, so it cannot reopen the wallet).
   The licence's deposit (about 434 CKB) stays in that test wallet's licence cell.
   A purchase on your own device instead keeps the licence in a wallet you control.
6. Verify any mainnet licence: `pnpm ops src/verify-chain.ts --mainnet <txHash>`.

Setting up the host's mainnet services is one command, `infra/gcp/mainnet-up.sh`.
It is idempotent, never touches existing node data and never restarts a testnet node.
Redeploys use `infra/gcp/deploy.sh [backend|web|web-main|all]`.

## Rehearsal: mainnet rules on testnet

`ops/src/svc.ts` starts a local stack with `RULES=mainnet` on the testnet chain: a fresh hub (`rhub`), developer node (`rdev`) and watchtower (`wt`), and web, API and game host on 43086-43088.
`pnpm ops src/harness/e2e-deposit.ts http://localhost:43086 treasury 1500` drives it in a real browser.

Results from 15 Dec 2026 (at the demo rate, before the market-rate run below):
- **Wallet setup:** no sponsor; the address appeared only after the passkey and backup; the deposit landed; the 1,000 CKB channel opened.
- **Paying to ownership:** 35 paid minutes to 100% owned at exactly $1.00.
- **Licence:** minted by the player's key and verified on chain (11 of 11 checks).
- **Watchtower:** the node's channel updates reached it through the relay (about 280 updates in one run, none refused); after a forced close it claimed the wallet's share and the API forwarded all 900 CKB to the wallet.
- **A cleared browser:** the restore drill under these rules (`E2E_DEPOSIT=treasury:1500 E2E_UNTIL=closed`): the restored wallet's lost 1,000 CKB channel was shown with its whole share (931.43 CKB) and closed on chain on the wallet's signature, before recovery was switched on for mainnet.
- **Live, with real CKB (16 Dec 2026):** the cleared-browser drill on the mainnet site (`E2E_DEPOSIT=treasury-main:1500 E2E_HUB_PORT=43016 E2E_RETURN_TO=treasury-main`): the lost channel's whole share, 954.29 CKB, was claimed by the mainnet watchtower and forwarded to the wallet 3 h 59 min after the tap, then sent home ([evidence](evidence.md#a-cleared-browser-on-mainnet-with-real-ckb-2026-12-16)).
- **At mainnet amounts:** with the market rate ($1 = 800 CKB) and the hub's auto-accept off, the API accepted the channel, the journey reached ownership, and the run cashed out and withdrew everything.
