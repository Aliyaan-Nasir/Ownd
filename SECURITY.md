# Security

Ownd moves money per minute from a wallet that lives inside a web page, runs games uploaded by strangers, and mints licences on chain.
This page describes how each of those is protected, how the protections are tested, and how to report a problem.

## Reporting a vulnerability

Please report security issues privately through the repository's GitHub Security Advisories ("Report a vulnerability"), not in a public issue.
Include the affected URL or file, the steps to reproduce, and what an attacker gains.
We credit reporters who want it.
The hosted testnet demo uses test funds only, so testing against it puts no real money at risk; please do not degrade the service for other players.
The mainnet deployment moves real CKB: please report issues there without attacking other players' funds.

## Player funds and keys

- **The wallet's keys never leave the player's browser.** The in-page Fiber node's key and the player's CKB key are generated in the page and kept in IndexedDB; the API stores business records only.
  With the watchtower on, the node also gives Ownd's watchtower each channel's settlement key (Fiber's watchtower protocol): it can only claim that channel's settled balance after a force close, never spend the wallet.
- **The backend holds no player balance.** Money stays in the player's own one-way channel until each minute is paid; there is no stored balance, minutes bank or prepaid credit.
  The only time Ownd holds player funds is a watchtower claim after a force close, which the API forwards in full to the player (below).
- **Passkey protection.** At minute 10 a passkey with the WebAuthn PRF extension wraps both keys with AES-256-GCM under a key derived by HKDF-SHA256, and the plaintext copy is deleted.
  A new page starts locked and needs the passkey to unlock.
- **One wallet, one tab.** Web Locks keep a second tab from running the same node, so two pages can never pay the same minute.
- **Exactly-once minutes.** One invoice per player, game and minute, enforced by database constraints; a payment whose outcome is unknown is looked up on the node before anything is paid again.
- **A hard cap.** Billing stops at the game's price: the API never hands out an invoice above what is left under the cap, and the meter stops at ownership.
- **Channel safety.** The wallet's stall watchdog detects a dead connection within 3 seconds and redials every second, so an in-flight payment completes when the network returns instead of letting the channel time out.
- **A watchtower for in-page wallets.** The in-page node has no watchtower of its own, so it reports every channel update to Ownd's watchtower node through the API's relay.
  If a channel is force-closed while the page is shut, the watchtower claims the player's share after the commitment delay.
  Fiber's watchtower pays what it claims to its own key, so for those minutes the share sits on Ownd's watchtower key; the API then forwards the whole amount to the player's registered address (Ownd pays the fees), recording each forward before it is sent so it is never sent twice.
  This is the one moment Ownd's server holds player funds, and only after a force close.
  The relay accepts only registered wallets, authenticated by a signature from the wallet's own key, and binds each channel's watch to the wallet that registered it.
- **The watchtower always holds the latest balances.** The in-page node opens its watchtower WebSocket once, never redials it, and drops (only logs) an update it cannot send (Fiber v0.10.1).
  So the API counts each wallet's live relay connections and gives a watched wallet no new minute's invoice while its link is down; the page then restarts its node (never under a payment in flight), which reconnects the link, and the next payment brings the watchtower up to date.
  Without this, a server restart mid-game would leave the watchtower one or more updates behind, and a force close could not be claimed for the player.
- **Closing the tab.** Nothing moves: keys and channel stay in the browser, and the next page unlocks them with the passkey.
- **A cleared browser.** "Restore with passkey" rebuilds the same wallet from the server-held encrypted backup (useless without the passkey's PRF output); the game page offers it before Play would create a new wallet.
  A channel's live state lives only in the browser that opened it, and each channel's keys come from a random per-channel seed, so the restored wallet cannot use or close a channel that was open.
  The hub still holds it, and so does the watchtower's copy of its settlement key and latest balances: on the wallet page the player asks, with a signature by the wallet's own key over the exact channel ids and a fresh nonce, for the hub to force-close it, and the watchtower's claim is forwarded to the player as above.
  The player gets their whole share: the balance plus the 100 CKB reserve they put up when they opened the channel; if the player's side settles last and so pays the commitment's fee, the forwarder makes that up (at most 0.01 CKB). On hosted testnet four recovered channels came back in full, about four hours after the tap, and on mainnet a real 954.29 CKB share came back to the shannon 3 h 59 min after the tap ([docs/evidence.md](docs/evidence.md)).
  The watchtower key has two spenders, Fiber's watchtower (claim fees) and the forwarder, so the forwarder only ever spends cells the chain reports live; a forward that meets a claim still in the mempool is refused and retried after 30 minutes, a delay and never a loss.
  The API closes a channel only if the hub holds it with that wallet's node, the wallet's node does not know it, the watchtower watches it for that wallet, no payment is in flight on it, and no session of that player is live elsewhere; each channel is closed at most once.
  It is on for testnet and mainnet; `CHANNEL_RECOVERY=off` is an emergency switch (the channel stays shown, closing is refused).

## Mainnet

The same code runs on mainnet as its own deployment, with stricter rules (see [docs/mainnet.md](docs/mainnet.md)):
- **The API fails closed.** It refuses to start on mainnet with any test setting, with a readable treasury key, or with a CKB endpoint or hub on another chain.
- **No sponsor.** Ownd never sends CKB to players on mainnet.
- **Keys protected before money arrives.** The deposit address is shown only after the passkey wraps the keys and the server confirms it stored the encrypted backup; a device without passkeys cannot take a deposit.
- **The API decides whose channel the hub accepts.** The mainnet hub auto-accepts nothing; the API accepts only a registered wallet's channel of the pilot's size, and refuses to start if the hub still auto-accepts.
- **Admission gate.** New wallets are admitted only while the hub has CKB to accept their channel, and up to a fixed number of player channels; otherwise the page shows no address.
- **Caps.** A 1,000 CKB channel and prices of at most 880 CKB, on top of the daily budget.
- **Withdraw at any time** to the player's own address on the same network; licences are never spent by a withdrawal.
- **Separate keys.** Mainnet nodes, the mainnet licence issuer and the mainnet treasury have their own keys; the treasury never lives on the server.
- **Separate origins.** Testnet and mainnet are different sites, so wallets, storage and passkeys never mix.

## Games from strangers

- **Every game on its own origin.** Each game is served from `<slug>.games.<domain>`, so games cannot read each other's storage or the player's wallet origin.
- **Sandboxed frame.** The play page embeds games with `sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-forms"`: no popups, no top-level navigation, no modal dialogs.
- **Strict headers.** The game host sends `frame-ancestors` limited to the play page's origins (`PLAY_ORIGIN`), `Cross-Origin-Embedder-Policy: require-corp`, never sets cookies, and refuses `Service-Worker` registration requests.
- **Safe uploads.** Zip processing rejects path traversal, absolute paths, symlinks, more than 10,000 entries, more than 200 MB unpacked, and large entries that compress more than 100 to 1 (zip bombs); the developer portal flags server-side code before upload.
- **Immutable builds.** Each build is served under `/b/<buildId>/` and a page load stays pinned to its build, so an update never mixes files mid-session.
- **Pause shim.** Ownd injects its own shim into every page of a build; games talk to the play page by `postMessage` only.
- **Play tokens for game servers.** A game with its own server gets short-lived Ed25519-signed play tokens from the play page; the server verifies them offline and can refuse anyone who is not in their free minutes, paying or an owner. Time under a token is billed on the server's clock, so a page that under-reports play cannot stay free (see [docs/multiplayer.md](docs/multiplayer.md)).

## The web app

- **Nonce-based Content Security Policy** on every page with `'strict-dynamic'`; only `/play/*` may frame games.
- **Cross-origin isolation** (`COOP: same-origin`, `COEP: require-corp`) on `/play/*` and `/wallet`, which the in-page Fiber node needs for `SharedArrayBuffer`.
- **No secrets in the client bundle.** The web app only knows public origins.

## The API

- **Sign-in by signature.** Players and developers sign a single-use, expiring server nonce with their CKB key (secp256k1, or JoyID passkeys for developers); the API derives the address from the key and refuses a signature that does not own the claimed address.
- **Tokens are stored hashed** (SHA-256), with separate player and developer token types and expiry.
- **Rate limits** per client IP before authentication and per account after it; stricter limits on sponsor, passkey-backup and device-check routes.
- **Signed play evidence.** Each minute carries the player's signature over session, minute, active seconds, last input, level and previous payment hash, hashed into the invoice and sent inside the payment as a custom record.
- **Logs drop query strings**, and the live stream uses a short session ticket instead of the bearer token.
- **A developer's own-node RPC token** is stored server-side so the backend can call that node; it is never returned or logged.

## On chain

- Ownd deploys no contracts of its own: it uses the standard secp256k1 lock, the official Spore protocol for licences and Fiber's channel scripts.
- `pnpm ops src/verify-chain.ts [--mainnet] <txHash>` proves a licence from public chain data alone: the Spore code hash matches the Spore project's published deployment, the deployed code hashes to it, the cell is held by the player's own key, and the licence signature recovers to Ownd's published licence key for that network.
- See [docs/evidence.md](docs/evidence.md) for the recorded results, including the Fiber funding lock matching Fiber v0.10.1's official testnet configuration.

## Operations

- **Secrets live in `keys/` and the server's `/etc/ownd`** with owner-only permissions; `pnpm verify` fails if a secret or private note is ever tracked by git.
- **Certificates only for real games.** Caddy's on-demand TLS asks the game host first, which allows only the games host and games with an active build.
- **Fiber nodes are never restarted with payments in flight**; deploys update the API and game host without touching node data.

## How it is tested

Ownd is tested at every layer: 850 automated tests (767 unit and integration, 83 in the browser), a one-command verification, live journeys on CKB testnet with real Fiber payments, and a real-browser rehearsal of the mainnet rules on testnet.
See [docs/testing.md](docs/testing.md) for the full inventory and how to run each suite.
